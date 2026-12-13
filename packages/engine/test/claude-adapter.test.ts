import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ProviderError, type ProviderEvent } from "@ce/contracts";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { ClaudeProvider } from "../src/providers/claude/adapter";
import { SCHEMA_FAILURE } from "../src/providers/claude/stream";

const fixtures = fileURLToPath(new URL("./fixtures/", import.meta.url));
const Mystery = z.object({ title: z.string(), suspects: z.array(z.string()) });

let root: string;
let fake: string;

beforeAll(() => {
  // A directory whose path contains a space, like C:\Users\Some One\AppData\...
  root = mkdtempSync(join(tmpdir(), "ce adapter "));
  mkdirSync(join(root, "fake bin"));
  fake = join(root, "fake bin", "fake-claude.mjs");
  copyFileSync(join(fixtures, "fake-claude.mjs"), fake);
});

// Every case spawns the fake CLI (and sometimes taskkill). Under machine load one spawn can take seconds, so
// these are ceilings for a stuck test, never sleeps: a passing test returns as soon as it is done.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

// Retry while Windows releases handles of a just-killed child.
afterAll(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

afterEach(() => {
  vi.unstubAllEnvs();
});

function useFake(env: Record<string, string> = {}): void {
  vi.stubEnv("CE_CLAUDE_PATH", fake);
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
}

async function failure(p: Promise<unknown>): Promise<ProviderError> {
  try {
    await p;
  } catch (e) {
    if (e instanceof ProviderError) return e;
    throw e;
  }
  throw new Error("expected rejection");
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitGone(pid: number, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (!alive(pid)) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return !alive(pid);
}

const texts = (events: ProviderEvent[]) =>
  events.flatMap((e) => (e.type === "text-delta" ? [e.text] : []));

const base = { stage: "bot" as const, systemPrompt: "Be brief." };

const RESULT_LINE = {
  type: "result",
  subtype: "success",
  is_error: false,
  duration_ms: 5,
  structured_output: { title: "T", suspects: [] },
};

/** A tiny inline fake CLI (temp dir, path with a space like the real fake). */
function writeScript(name: string, source: string): string {
  const file = join(root, "fake bin", name);
  writeFileSync(file, `#!/usr/bin/env node\n${source}\n`);
  return file;
}

describe("ClaudeProvider.run", () => {
  it("returns validated output from a fake CLI in a path with spaces", async () => {
    useFake({ FAKE_CLAUDE_FIXTURE: join(fixtures, "success.jsonl") });
    const events: ProviderEvent[] = [];
    const r = await new ClaudeProvider().run({
      ...base,
      prompt: "Make a mystery.",
      output: Mystery,
      onEvent: (e) => events.push(e),
    });
    expect(r.output).toEqual({
      title: "The Case of the Bottled Storm",
      suspects: ["Wick Pollard", "Silas Thorne", "Widow Fenn"],
    });
    expect(r.costUsd).toBeCloseTo(0.0161774);
    expect(r.durationMs).toBe(1672);
    expect(events.some((e) => e.type === "rate-limit")).toBe(true);
  });

  it("delivers the prompt byte-identical over stdin", async () => {
    useFake({ FAKE_CLAUDE_FIXTURE: join(fixtures, "success.jsonl") });
    const prompt = 'He said "hi" & 100% ^ \n ünïcode';
    const events: ProviderEvent[] = [];
    await new ClaudeProvider().run({
      ...base,
      prompt,
      output: Mystery,
      onEvent: (e) => events.push(e),
    });
    const echoed = texts(events).find((t) => t.startsWith("He said"));
    expect(echoed).toBeDefined();
    expect(Buffer.from(echoed ?? "", "utf8").equals(Buffer.from(prompt, "utf8"))).toBe(true);
  });

  it("runs in a fresh temp dir holding req.files and removes it afterwards", async () => {
    useFake({ FAKE_CLAUDE_FIXTURE: join(fixtures, "success.jsonl"), FAKE_CLAUDE_REPORT_CWD: "1" });
    const events: ProviderEvent[] = [];
    await new ClaudeProvider().run({
      ...base,
      prompt: "x",
      files: { "world.json": '{"a":1}', "notes/brief.md": "# Brief" },
      output: Mystery,
      onEvent: (e) => events.push(e),
    });
    const report = texts(events).find((t) => t.startsWith("cwd:"));
    const { cwd, files } = JSON.parse((report ?? "").slice(4)) as {
      cwd: string;
      files: Record<string, string>;
    };
    expect(files).toEqual({ "world.json": '{"a":1}', "notes/brief.md": "# Brief" });
    expect(existsSync(cwd)).toBe(false);
  });

  const cwdOf = async (extra: Record<string, unknown>): Promise<string> => {
    const events: ProviderEvent[] = [];
    await new ClaudeProvider().run({
      ...base,
      prompt: "x",
      output: Mystery,
      onEvent: (e) => events.push(e),
      ...extra,
    });
    const report = texts(events).find((t) => t.startsWith("cwd:"));
    return (JSON.parse((report ?? "").slice(4)) as { cwd: string }).cwd;
  };
  const cacheEnv = () =>
    useFake({ FAKE_CLAUDE_FIXTURE: join(fixtures, "success.jsonl"), FAKE_CLAUDE_REPORT_CWD: "1" });

  it("runs every call with the same workKey in the same surviving directory", async () => {
    cacheEnv();
    const key = `wk-same-${process.pid}`;
    const a = await cwdOf({ workKey: key });
    const b = await cwdOf({ workKey: key });
    try {
      expect(b).toBe(a);
      expect(realpathSync(a)).toBe(realpathSync(join(tmpdir(), "ce-claude", key)));
      expect(existsSync(a)).toBe(true);
    } finally {
      rmSync(a, { recursive: true, force: true });
    }
  });

  it("gives different workKeys different directories", async () => {
    cacheEnv();
    const a = await cwdOf({ workKey: `wk-a-${process.pid}` });
    const b = await cwdOf({ workKey: `wk-b-${process.pid}` });
    try {
      expect(a).not.toBe(b);
    } finally {
      rmSync(a, { recursive: true, force: true });
      rmSync(b, { recursive: true, force: true });
    }
  });

  it("keeps a fresh removable temp dir when there is no workKey", async () => {
    cacheEnv();
    const a = await cwdOf({});
    const b = await cwdOf({});
    expect(a).not.toBe(b);
    expect(basename(dirname(a))).not.toBe("ce-claude");
    expect(existsSync(a)).toBe(false);
  });

  it("rejects a workKey that is not a plain slug", async () => {
    cacheEnv();
    for (const workKey of ["../evil", "a/b", "a\\b", "", "Upper", "x y"]) {
      await expect(
        new ClaudeProvider().run({ ...base, prompt: "x", output: Mystery, workKey }),
      ).rejects.toThrow(/workKey/);
    }
  });

  it("keeps runs that carry files out of the shared workKey directory", async () => {
    cacheEnv();
    const key = `wk-files-${process.pid}`;
    const cwd = await cwdOf({ workKey: key, files: { "a.txt": "1" } });
    expect(cwd).not.toContain(join("ce-claude", key));
    expect(existsSync(cwd)).toBe(false);
  });

  it("passes cache token usage through to the result", async () => {
    useFake({ FAKE_CLAUDE_FIXTURE: join(fixtures, "b0", "result-cache-miss-then-hit.jsonl") });
    const r = await new ClaudeProvider().run({
      ...base,
      prompt: "x",
      output: z.object({ n: z.number() }),
    });
    expect(r.usage).toEqual({
      inputTokens: 2,
      outputTokens: 51,
      cacheReadTokens: 4473,
      cacheCreationTokens: 0,
    });
  });

  it("streams the structured output's string fields to onProgress (B0 fixture), batched per field", async () => {
    useFake({ FAKE_CLAUDE_FIXTURE: join(fixtures, "b0", "structured-output-stream.jsonl") });
    const progress: Array<[string, string]> = [];
    const r = await new ClaudeProvider().run({
      ...base,
      prompt: "x",
      output: z.object({ title: z.string(), paragraphs: z.array(z.string()) }),
      onProgress: (path, text) => progress.push([path, text]),
    });
    const byField: Record<string, string> = {};
    for (const [path, text] of progress) byField[path] = (byField[path] ?? "") + text;
    expect(byField).toEqual({
      title: r.output.title,
      ...Object.fromEntries(r.output.paragraphs.map((p, i) => [`paragraphs[${i}]`, p])),
    });
    expect(progress.some(([path]) => path === "")).toBe(false); // no retry, no reset signal
  });

  it("rejects files that escape the temp dir", async () => {
    useFake({ FAKE_CLAUDE_FIXTURE: join(fixtures, "success.jsonl") });
    await expect(
      new ClaudeProvider().run({
        ...base,
        prompt: "x",
        files: { "../evil.txt": "x" },
        output: Mystery,
      }),
    ).rejects.toThrow(/outside/);
    expect(existsSync(join(tmpdir(), "evil.txt"))).toBe(false);
  });

  describe("liveness hooks and limits", () => {
    const stdoutLines = (file: string) =>
      readFileSync(file, "utf8")
        .split("\n")
        .filter((l) => l.trim() !== "").length;

    it("calls onActivity once per stdout line", async () => {
      const fixture = join(fixtures, "success.jsonl");
      useFake({ FAKE_CLAUDE_FIXTURE: fixture });
      let activity = 0;
      await new ClaudeProvider().run({
        ...base,
        prompt: "x",
        output: Mystery,
        onActivity: () => {
          activity++;
        },
      });
      // the fake CLI echoes the prompt as one extra stream_event line before the fixture
      expect(activity).toBe(stdoutLines(fixture) + 1);
    });

    it("counts non-JSON stdout lines as activity too", async () => {
      useFake();
      const script = writeScript(
        "noisy.mjs",
        `process.stdin.resume(); process.stdin.on("end", () => {
  process.stdout.write("not json\\n\\n");
  process.stdout.write(${JSON.stringify(JSON.stringify(RESULT_LINE))} + "\\n");
});`,
      );
      vi.stubEnv("CE_CLAUDE_PATH", script);
      let activity = 0;
      await new ClaudeProvider().run({
        ...base,
        prompt: "x",
        output: Mystery,
        onActivity: () => {
          activity++;
        },
      });
      expect(activity).toBe(2); // the blank line is not activity
    });

    it("calls onSpawn with the child's real pid before the first activity", async () => {
      useFake({ FAKE_CLAUDE_FIXTURE: join(fixtures, "success.jsonl") });
      const order: string[] = [];
      let spawned: { pid: number; startedAt: number } | undefined;
      const before = Date.now();
      await new ClaudeProvider().run({
        ...base,
        prompt: "x",
        output: Mystery,
        onSpawn: (pid, startedAt) => {
          spawned = { pid, startedAt };
          order.push("spawn");
        },
        onActivity: () => {
          if (order[order.length - 1] !== "activity") order.push("activity");
        },
      });
      expect(order).toEqual(["spawn", "activity"]);
      expect(spawned?.pid).toBeGreaterThan(0);
      expect(spawned?.startedAt).toBeGreaterThanOrEqual(before);
      expect(spawned?.startedAt).toBeLessThanOrEqual(Date.now());
    });

    it("reports the same pid the child sees as its own", async () => {
      const pidFile = join(root, "pids.txt");
      useFake({
        FAKE_CLAUDE_FIXTURE: join(fixtures, "success.jsonl"),
        FAKE_CLAUDE_PID_FILE: pidFile,
      });
      rmSync(pidFile, { force: true });
      let pid: number | undefined;
      await new ClaudeProvider().run({
        ...base,
        prompt: "x",
        output: Mystery,
        onSpawn: (p) => {
          pid = p;
        },
      });
      expect(readFileSync(pidFile, "utf8").trim().split("\n")).toContain(String(pid));
    });

    it("a throwing onActivity or onSpawn does not break the run", async () => {
      useFake({ FAKE_CLAUDE_FIXTURE: join(fixtures, "success.jsonl") });
      const r = await new ClaudeProvider().run({
        ...base,
        prompt: "x",
        output: Mystery,
        onSpawn: () => {
          throw new Error("boom");
        },
        onActivity: () => {
          throw new Error("boom");
        },
      });
      expect(r.output.title).toBe("The Case of the Bottled Storm");
    });

    it("passes --max-turns and --max-budget-usd to the CLI only when set", async () => {
      const argvFile = join(root, "argv.json");
      const script = writeScript(
        "argv.mjs",
        `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(argvFile)}, JSON.stringify(process.argv.slice(2)));
process.stdin.resume(); process.stdin.on("end", () => {
  process.stdout.write(${JSON.stringify(JSON.stringify(RESULT_LINE))} + "\\n");
});`,
      );
      vi.stubEnv("CE_CLAUDE_PATH", script);
      const argvOf = async (limits: { maxTurns?: number; maxBudgetUsd?: number }) => {
        rmSync(argvFile, { force: true });
        await new ClaudeProvider().run({ ...base, prompt: "x", output: Mystery, ...limits });
        return JSON.parse(readFileSync(argvFile, "utf8")) as string[];
      };
      const none = await argvOf({});
      expect(none).not.toContain("--max-turns");
      expect(none).not.toContain("--max-budget-usd");
      const both = await argvOf({ maxTurns: 6, maxBudgetUsd: 0.4 });
      expect(both[both.indexOf("--max-turns") + 1]).toBe("6");
      expect(both[both.indexOf("--max-budget-usd") + 1]).toBe("0.4");
    });

    const errorResult = (fields: Record<string, unknown>) =>
      `${JSON.stringify({ type: "result", subtype: "success", is_error: true, duration_ms: 40, ...fields })}\n`;
    const kindOf = async (resultLine: string) => {
      const file = join(root, "overloaded-case.jsonl");
      writeFileSync(file, resultLine);
      useFake({ FAKE_CLAUDE_FIXTURE: file });
      return (await failure(new ClaudeProvider().run({ ...base, prompt: "x", output: Mystery })))
        .kind;
    };

    it("maps an HTTP 529 overloaded result to kind overloaded", async () => {
      const line = errorResult({
        api_error_status: 529,
        api_error_type: "overloaded_error",
        terminal_reason: "api_error",
        result: "API Error: 529 Overloaded. This is a server-side issue, usually temporary.",
      });
      expect(await kindOf(line)).toBe("overloaded");
    });

    it("maps other 5xx api errors and the overloaded_error type to overloaded", async () => {
      expect(await kindOf(errorResult({ api_error_status: 503, result: "unavailable" }))).toBe(
        "overloaded",
      );
      expect(
        await kindOf(errorResult({ api_error_type: "overloaded_error", result: "busy" })),
      ).toBe("overloaded");
    });

    it("maps unstructured overloaded text to overloaded, but not a 4xx", async () => {
      expect(
        await kindOf(errorResult({ result: 'API Error: 529 {"type":"overloaded_error"}' })),
      ).toBe("overloaded");
      expect(await kindOf(errorResult({ api_error_status: 404, result: "no such model" }))).toBe(
        "exited",
      );
    });
  });

  it("does not leak secrets or loader options into the child environment", async () => {
    useFake({
      FAKE_CLAUDE_FIXTURE: join(fixtures, "success.jsonl"),
      FAKE_CLAUDE_DUMP_ENV: "1",
      ANTHROPIC_API_KEY: "sk-secret",
      ANTHROPIC_AUTH_TOKEN: "tok",
      ANTHROPIC_BASE_URL: "http://evil.example",
      CLAUDE_CODE_USE_BEDROCK: "1",
      NODE_OPTIONS: "--no-warnings",
      ELECTRON_RUN_AS_NODE: "1",
      UNRELATED_SECRET: "s3",
    });
    const events: ProviderEvent[] = [];
    await new ClaudeProvider().run({
      ...base,
      prompt: "x",
      output: Mystery,
      onEvent: (e) => events.push(e),
    });
    const dump = texts(events).find((t) => t.startsWith("env:"));
    const childEnv = JSON.parse((dump ?? "env:{}").slice(4)) as Record<string, string>;
    const names = Object.keys(childEnv).map((k) => k.toUpperCase());
    for (const banned of [
      "ANTHROPIC_API_KEY",
      "ANTHROPIC_AUTH_TOKEN",
      "ANTHROPIC_BASE_URL",
      "CLAUDE_CODE_USE_BEDROCK",
      "NODE_OPTIONS",
      "ELECTRON_RUN_AS_NODE",
      "UNRELATED_SECRET",
    ]) {
      expect(names).not.toContain(banned);
    }
    expect(names).toContain("PATH");
    expect(childEnv.FAKE_CLAUDE_DUMP_ENV).toBe("1");
  });

  it("passes proxy and CA settings through to the child environment", async () => {
    useFake({
      FAKE_CLAUDE_FIXTURE: join(fixtures, "success.jsonl"),
      FAKE_CLAUDE_DUMP_ENV: "1",
      HTTPS_PROXY: "http://proxy.example:8080",
    });
    const events: ProviderEvent[] = [];
    await new ClaudeProvider().run({
      ...base,
      prompt: "x",
      output: Mystery,
      onEvent: (e) => events.push(e),
    });
    const dump = texts(events).find((t) => t.startsWith("env:"));
    const childEnv = JSON.parse((dump ?? "env:{}").slice(4)) as Record<string, string>;
    expect(childEnv.HTTPS_PROXY).toBe("http://proxy.example:8080");
  });

  it("keeps draining stdout when onEvent throws", async () => {
    useFake({ FAKE_CLAUDE_FIXTURE: join(fixtures, "success.jsonl") });
    let calls = 0;
    const r = await new ClaudeProvider().run({
      ...base,
      prompt: "x",
      output: Mystery,
      onEvent: () => {
        calls++;
        throw new Error("ui exploded");
      },
    });
    expect(calls).toBeGreaterThan(1);
    expect(r.output.title).toBe("The Case of the Bottled Storm");
  });

  it("attaches the stderr tail to an exited error reported by the result line", async () => {
    useFake({
      FAKE_CLAUDE_FIXTURE: join(fixtures, "error.jsonl"),
      FAKE_CLAUDE_EXIT_CODE: "1",
      FAKE_CLAUDE_STDERR: "stack: deep failure",
    });
    const err = await failure(new ClaudeProvider().run({ ...base, prompt: "x", output: Mystery }));
    expect(err.kind).toBe("exited");
    expect(err.detail).toContain("stack: deep failure");
  });

  it("rejects Windows reserved file names", async () => {
    useFake({ FAKE_CLAUDE_FIXTURE: join(fixtures, "success.jsonl") });
    for (const name of ["CON", "nul.txt", "notes/COM1.md", "lpt9"]) {
      await expect(
        new ClaudeProvider().run({ ...base, prompt: "x", files: { [name]: "x" }, output: Mystery }),
      ).rejects.toThrow(/reserved/i);
    }
  });

  it("rejects with bad-output when structured output fails the schema", async () => {
    useFake({ FAKE_CLAUDE_FIXTURE: join(fixtures, "success.jsonl") });
    const err = await failure(
      new ClaudeProvider().run({
        ...base,
        prompt: "x",
        output: z.object({ names: z.array(z.string()) }),
      }),
    );
    expect(err.kind).toBe("bad-output");
  });

  it("rejects with not-installed when CE_CLAUDE_PATH points at a missing file", async () => {
    vi.stubEnv("CE_CLAUDE_PATH", join(root, "nope", "claude.exe"));
    const err = await failure(new ClaudeProvider().run({ ...base, prompt: "x", output: Mystery }));
    expect(err.kind).toBe("not-installed");
    expect(err.message).toContain(join(root, "nope", "claude.exe"));
  });

  it("rejects with not-signed-in on an auth error result", async () => {
    useFake({ FAKE_CLAUDE_FIXTURE: join(fixtures, "not-signed-in.jsonl") });
    const err = await failure(new ClaudeProvider().run({ ...base, prompt: "x", output: Mystery }));
    expect(err.kind).toBe("not-signed-in");
  });

  it("rejects with exited and the stderr tail on non-zero exit without a result", async () => {
    useFake({
      FAKE_CLAUDE_FIXTURE: join(fixtures, "malformed.jsonl"),
      FAKE_CLAUDE_EXIT_CODE: "3",
      FAKE_CLAUDE_STDERR: "fatal: something broke",
    });
    const err = await failure(new ClaudeProvider().run({ ...base, prompt: "x", output: Mystery }));
    expect(err.kind).toBe("exited");
    expect(err.detail).toContain("fatal: something broke");
  });

  it("kills the process tree and rejects cancelled on abort, long before the child would exit by itself", async () => {
    // The child sleeps far longer than the test ceiling, so only the abort can end the run. The bound is
    // deliberately not a tight wall-clock one: spawning taskkill under machine load can take seconds.
    useFake({
      FAKE_CLAUDE_FIXTURE: join(fixtures, "success.jsonl"),
      FAKE_CLAUDE_SLEEP_MS: "120000",
      FAKE_CLAUDE_SPAWN_CHILD: "1",
    });
    const ac = new AbortController();
    const pids: number[] = [];
    let abortedAt = 0;
    const p = new ClaudeProvider().run({
      ...base,
      prompt: "x",
      output: Mystery,
      signal: ac.signal,
      onEvent: (e) => {
        if (e.type === "text-delta" && e.text.startsWith("pids:")) {
          pids.push(...e.text.slice(5).split(",").map(Number));
          abortedAt = Date.now();
          ac.abort();
        }
      },
    });
    try {
      const err = await failure(p);
      expect(err.kind).toBe("cancelled");
      expect(Date.now() - abortedAt).toBeLessThan(60_000);
      expect(pids).toHaveLength(2);
      for (const pid of pids) expect(await waitGone(pid, 20_000)).toBe(true);
    } finally {
      for (const pid of pids) if (alive(pid)) process.kill(pid);
    }
  });

  it("rejects cancelled without spawning when the signal is already aborted", async () => {
    useFake({ FAKE_CLAUDE_FIXTURE: join(fixtures, "success.jsonl") });
    const err = await failure(
      new ClaudeProvider().run({
        ...base,
        prompt: "x",
        output: Mystery,
        signal: AbortSignal.abort(),
      }),
    );
    expect(err.kind).toBe("cancelled");
  });

  it("rejects with timeout when timeoutMs elapses", async () => {
    // The child sleeps far longer than the test ceiling, so passing at all proves the 300 ms limit cut it off.
    useFake({
      FAKE_CLAUDE_FIXTURE: join(fixtures, "success.jsonl"),
      FAKE_CLAUDE_SLEEP_MS: "120000",
    });
    const started = Date.now();
    const err = await failure(
      new ClaudeProvider().run({ ...base, prompt: "x", output: Mystery, timeoutMs: 300 }),
    );
    expect(err.kind).toBe("timeout");
    expect(Date.now() - started).toBeLessThan(60_000);
  });

  it("charges a run cut off before its result its whole --max-budget-usd; a run never spawned costs nothing (Z-fix2)", async () => {
    useFake({
      FAKE_CLAUDE_FIXTURE: join(fixtures, "success.jsonl"),
      FAKE_CLAUDE_SLEEP_MS: "120000",
    });
    const cut = await failure(
      new ClaudeProvider().run({
        ...base,
        prompt: "x",
        output: Mystery,
        timeoutMs: 300,
        maxBudgetUsd: 0.4,
      }),
    );
    expect(cut.kind).toBe("timeout");
    expect(cut.costUsd).toBe(0.4);
    // Without a limit there is nothing to charge; an aborted-before-spawn run spent nothing.
    const plain = await failure(
      new ClaudeProvider().run({ ...base, prompt: "x", output: Mystery, timeoutMs: 300 }),
    );
    expect(plain.costUsd).toBeUndefined();
    const never = await failure(
      new ClaudeProvider().run({
        ...base,
        prompt: "x",
        output: Mystery,
        maxBudgetUsd: 0.4,
        signal: AbortSignal.abort(),
      }),
    );
    expect(never.kind).toBe("cancelled");
    expect(never.costUsd).toBeUndefined();
  });

  it("charges a crash without a result its whole limit, and a rate limit nothing (Z-fix3, one rule)", async () => {
    useFake({
      FAKE_CLAUDE_FIXTURE: join(fixtures, "malformed.jsonl"),
      FAKE_CLAUDE_EXIT_CODE: "3",
      FAKE_CLAUDE_STDERR: "fatal: something broke",
    });
    const crash = await failure(
      new ClaudeProvider().run({ ...base, prompt: "x", output: Mystery, maxBudgetUsd: 0.4 }),
    );
    expect(crash.kind).toBe("exited");
    expect(crash.costUsd).toBe(0.4);
    vi.unstubAllEnvs();
    useFake({ FAKE_CLAUDE_FIXTURE: join(fixtures, "rate-limited.jsonl") });
    const limited = await failure(
      new ClaudeProvider().run({ ...base, prompt: "x", output: Mystery, maxBudgetUsd: 0.4 }),
    );
    expect(limited.kind).toBe("rate-limited");
    expect(limited.costUsd ?? 0).toBe(0);
  });
});

describe("ClaudeProvider per account", () => {
  const SECRET = "sk-test-not-a-real-key-7f3a";

  /** Runs the fake CLI with FAKE_CLAUDE_DUMP_ENV and returns the env the child received. */
  async function childEnvOf(provider: ClaudeProvider): Promise<Record<string, string>> {
    const events: ProviderEvent[] = [];
    await provider.run({ ...base, prompt: "x", output: Mystery, onEvent: (e) => events.push(e) });
    const dump = texts(events).find((t) => t.startsWith("env:"));
    return JSON.parse((dump ?? "env:{}").slice(4)) as Record<string, string>;
  }
  const dumpEnv = (extra: Record<string, string> = {}) =>
    useFake({
      FAKE_CLAUDE_FIXTURE: join(fixtures, "success.jsonl"),
      FAKE_CLAUDE_DUMP_ENV: "1",
      ...extra,
    });

  it("gives the child the account env and CLAUDE_CONFIG_DIR", async () => {
    dumpEnv();
    const env = await childEnvOf(
      new ClaudeProvider({
        env: { ANTHROPIC_API_KEY: SECRET, MY_ACCOUNT_FLAG: "on" },
        configDir: join(root, "cfg dir"),
      }),
    );
    expect(env.MY_ACCOUNT_FLAG).toBe("on");
    expect(env.ANTHROPIC_API_KEY).toBe(SECRET);
    expect(env.CLAUDE_CONFIG_DIR).toBe(join(root, "cfg dir"));
    expect(env.PATH ?? env.Path).toBeDefined();
  });

  it("drops denied account names and keeps the process env's secrets out", async () => {
    dumpEnv({ ANTHROPIC_AUTH_TOKEN: "from-process", CLAUDE_CONFIG_DIR: join(root, "process-cfg") });
    const env = await childEnvOf(
      new ClaudeProvider({
        env: { NODE_OPTIONS: "--no-warnings", electron_run_as_node: "1", KEPT: "1" },
        configDir: "",
      }),
    );
    const names = Object.keys(env).map((k) => k.toUpperCase());
    expect(names).not.toContain("ANTHROPIC_AUTH_TOKEN");
    expect(names).not.toContain("NODE_OPTIONS");
    expect(names).not.toContain("ELECTRON_RUN_AS_NODE");
    expect(names).not.toContain("CLAUDE_CONFIG_DIR");
    expect(env.KEPT).toBe("1");
  });

  it("without options behaves as before: process CLAUDE_CONFIG_DIR passes, no account vars", async () => {
    dumpEnv({ CLAUDE_CONFIG_DIR: join(root, "process-cfg"), ANTHROPIC_API_KEY: "from-process" });
    const env = await childEnvOf(new ClaudeProvider());
    expect(env.CLAUDE_CONFIG_DIR).toBe(join(root, "process-cfg"));
    expect(Object.keys(env).map((k) => k.toUpperCase())).not.toContain("ANTHROPIC_API_KEY");
  });

  it("uses the executable option when CE_CLAUDE_PATH is not set", async () => {
    useFake({ FAKE_CLAUDE_FIXTURE: join(fixtures, "success.jsonl") });
    vi.stubEnv("CE_CLAUDE_PATH", "");
    const provider = new ClaudeProvider({ executable: fake });
    expect(await provider.detect()).toMatchObject({ installed: true, path: fake });
    const r = await provider.run({ ...base, prompt: "x", output: Mystery });
    expect(r.output.title).toBe("The Case of the Bottled Storm");
  });

  it("lets CE_CLAUDE_PATH win over the executable option (dev and e2e)", async () => {
    useFake({ FAKE_CLAUDE_FIXTURE: join(fixtures, "success.jsonl") });
    const provider = new ClaudeProvider({ executable: join(root, "nope", "claude.exe") });
    expect(await provider.detect()).toMatchObject({ installed: true, path: fake });
    const r = await provider.run({ ...base, prompt: "x", output: Mystery });
    expect(r.output.title).toBe("The Case of the Bottled Storm");
  });

  it("names the executable option in not-installed when nothing overrides it", async () => {
    vi.stubEnv("CE_CLAUDE_PATH", "");
    const missing = join(root, "nope", "claude.exe");
    const err = await failure(
      new ClaudeProvider({ executable: missing }).run({ ...base, prompt: "x", output: Mystery }),
    );
    expect(err.kind).toBe("not-installed");
    expect(err.message).toContain(missing);
  });

  it("never puts a sensitive value in a not-installed error", async () => {
    vi.stubEnv("CE_CLAUDE_PATH", "");
    const err = await failure(
      new ClaudeProvider({
        executable: join(root, "nope", "claude.exe"),
        env: { ANTHROPIC_API_KEY: SECRET },
      }).run({ ...base, prompt: "x", output: Mystery }),
    );
    expect(JSON.stringify({ m: err.message, d: err.detail })).not.toContain(SECRET);
  });

  it("never puts a sensitive value in the error when spawn itself throws", async () => {
    useFake({ FAKE_CLAUDE_FIXTURE: join(fixtures, "success.jsonl") });
    // Node rejects a NUL byte in an env value and may quote the value in its own message.
    const err = await failure(
      new ClaudeProvider({ env: { ANTHROPIC_API_KEY: `${SECRET}\0tail` } }).run({
        ...base,
        prompt: "x",
        output: Mystery,
      }),
    );
    expect(JSON.stringify({ m: err.message, d: err.detail, s: String(err.stack) })).not.toContain(
      SECRET,
    );
  });

  it("never puts a sensitive value in an exited error", async () => {
    useFake({
      FAKE_CLAUDE_FIXTURE: join(fixtures, "malformed.jsonl"),
      FAKE_CLAUDE_EXIT_CODE: "3",
      FAKE_CLAUDE_STDERR: "fatal: something broke",
    });
    const err = await failure(
      new ClaudeProvider({ env: { ANTHROPIC_API_KEY: SECRET } }).run({
        ...base,
        prompt: "x",
        output: Mystery,
      }),
    );
    expect(err.kind).toBe("exited");
    expect(JSON.stringify({ m: err.message, d: err.detail })).not.toContain(SECRET);
  });
});

describe("ClaudeProvider bot-run options", () => {
  const TOKEN = "tok-3f9c1d7a-secret-bearer";
  const mcpConfig = {
    servers: {
      consult: {
        type: "http" as const,
        url: "http://127.0.0.1:43111/mcp",
        headers: { Authorization: `Bearer ${TOKEN}` },
      },
      plain: { type: "http" as const, url: "http://127.0.0.1:43112/mcp" },
    },
  };

  /** A fake CLI that records its argv and, at run time, the MCP config file it was pointed at. */
  function recorder(opts: { exitWithConfigOnStderr?: boolean; stderr?: string } = {}): {
    script: string;
    out: string;
  } {
    const out = join(root, `rec-${Math.random().toString(36).slice(2)}.json`);
    const script = writeScript(
      `rec-${Math.random().toString(36).slice(2)}.mjs`,
      `import { readFileSync, writeFileSync, existsSync } from "node:fs";
const argv = process.argv.slice(2);
const i = argv.indexOf("--mcp-config");
const file = i === -1 ? undefined : argv[i + 1];
const content = file !== undefined && existsSync(file) ? readFileSync(file, "utf8") : undefined;
writeFileSync(${JSON.stringify(out)}, JSON.stringify({ argv, file, content }));
${opts.exitWithConfigOnStderr ? `process.stderr.write("bad config: " + content); process.exit(3);` : ""}
${opts.stderr !== undefined ? `process.stderr.write(${JSON.stringify(opts.stderr)}); process.exit(3);` : ""}
process.stdin.resume(); process.stdin.on("end", () => {
  process.stdout.write(${JSON.stringify(JSON.stringify(RESULT_LINE))} + "\\n");
});`,
    );
    return { script, out };
  }
  const recorded = (out: string) =>
    JSON.parse(readFileSync(out, "utf8")) as { argv: string[]; file?: string; content?: string };

  it("passes plugin dirs, allowed tools, permission mode and an empty --setting-sources to the child", async () => {
    const { script, out } = recorder();
    vi.stubEnv("CE_CLAUDE_PATH", script);
    await new ClaudeProvider().run({
      ...base,
      stage: "bot",
      prompt: "x",
      output: Mystery,
      tools: ["Skill", "Read"],
      pluginDirs: ["studio-kit/plugins/planner"],
      allowedTools: ["Skill(planner:*)"],
      permissionMode: "dontAsk",
      settingSources: "",
      strictMcpConfig: true,
    });
    const { argv } = recorded(out);
    const at = (flag: string) => argv[argv.indexOf(flag) + 1];
    expect(at("--plugin-dir")).toBe("studio-kit/plugins/planner");
    expect(at("--allowedTools")).toBe("Skill(planner:*)");
    expect(at("--permission-mode")).toBe("dontAsk");
    expect(at("--tools")).toBe("Skill,Read");
    expect(argv.filter((a) => a === "--strict-mcp-config")).toHaveLength(1);
    // The empty value reaches a real spawn (shell: false) as its own argument.
    expect(argv.indexOf("--setting-sources")).toBeGreaterThan(-1);
    expect(at("--setting-sources")).toBe("");
    expect(argv).not.toContain("--bare");
  });

  it("passes the system prompt as a content-addressed file, with the required isolation flags (S1 rows 2b, 6, 11)", async () => {
    const { script, out } = recorder();
    vi.stubEnv("CE_CLAUDE_PATH", script);
    const big = `Role prompt.
${"skill text ".repeat(4000)}`; // ~44 KB: too long for a Windows command line
    await new ClaudeProvider().run({ ...base, systemPrompt: big, prompt: "x", output: Mystery });
    const { argv } = recorded(out);
    expect(argv).not.toContain("--append-system-prompt");
    const file = argv[argv.indexOf("--append-system-prompt-file") + 1] ?? "";
    expect(readFileSync(file, "utf8")).toBe(big);
    expect(file).toContain(createHash("sha256").update(big, "utf8").digest("hex"));
    for (const flag of ["--disable-slash-commands", "--exclude-dynamic-system-prompt-sections"]) {
      expect(argv.filter((a) => a === flag)).toHaveLength(1);
    }
    expect(argv[argv.indexOf("--setting-sources") + 1]).toBe("");
    expect(argv.join(" ").length).toBeLessThan(8_000);
    // the same text reuses the same file
    await new ClaudeProvider().run({ ...base, systemPrompt: big, prompt: "y", output: Mystery });
    expect(recorded(out).argv[argv.indexOf("--append-system-prompt-file") + 1]).toBe(file);
  });

  it("keeps prompt files in a private per-process mkdtemp folder, never a fixed shared path", async () => {
    const text = `Secret world summary ${Math.random()}`;
    const hash = createHash("sha256").update(text, "utf8").digest("hex");
    // Another local user pre-creates the fixed path a naive adapter would use, with a swapped file.
    const shared = join(tmpdir(), "ce-claude-prompts");
    mkdirSync(shared, { recursive: true });
    const planted = join(shared, `${hash}.md`);
    writeFileSync(planted, "planted");
    try {
      const { script, out } = recorder();
      vi.stubEnv("CE_CLAUDE_PATH", script);
      await new ClaudeProvider().run({ ...base, systemPrompt: text, prompt: "x", output: Mystery });
      const { argv } = recorded(out);
      const file = argv[argv.indexOf("--append-system-prompt-file") + 1] ?? "";
      expect(file).not.toBe(planted);
      expect(dirname(file)).not.toBe(shared);
      expect(basename(dirname(file))).toMatch(/^ce-prompts-.{6}$/);
      expect(dirname(dirname(file))).toBe(tmpdir());
      expect(readFileSync(file, "utf8")).toBe(text);
      if (process.platform !== "win32") {
        expect(statSync(dirname(file)).mode & 0o777).toBe(0o700);
        expect(statSync(file).mode & 0o777).toBe(0o600);
      }
    } finally {
      rmSync(planted, { force: true });
      if (readdirSync(shared).length === 0) rmSync(shared, { recursive: true, force: true });
    }
  });

  it("reads the result event, not the exit code: structured-output retries exhausted vs max turns (S1 rows 5b, 5c)", async () => {
    const result = (o: object, code: number) =>
      writeScript(
        `res-${Math.random().toString(36).slice(2)}.mjs`,
        `process.stdin.resume(); process.stdin.on("end", () => {
  process.stdout.write(${JSON.stringify(JSON.stringify({ type: "result", ...o }))} + "\\n");
  process.exitCode = ${code};
});`,
      );
    vi.stubEnv(
      "CE_CLAUDE_PATH",
      result({ subtype: "error_max_structured_output_retries", is_error: true }, 1),
    );
    await expect(
      new ClaudeProvider().run({ ...base, prompt: "x", output: Mystery }),
    ).rejects.toMatchObject({ kind: "bad-output", message: SCHEMA_FAILURE.retriesExhausted });
    vi.stubEnv(
      "CE_CLAUDE_PATH",
      result(
        {
          subtype: "error_max_turns",
          is_error: true,
          terminal_reason: "max_turns",
          errors: ["Reached maximum number of turns (5)"],
        },
        1,
      ),
    );
    await expect(
      new ClaudeProvider().run({ ...base, prompt: "x", output: Mystery }),
    ).rejects.toMatchObject({ kind: "exited" });
    vi.stubEnv(
      "CE_CLAUDE_PATH",
      result(
        { subtype: "success", is_error: false, result: "prose", terminal_reason: "completed" },
        0,
      ),
    );
    await expect(
      new ClaudeProvider().run({ ...base, prompt: "x", output: Mystery }),
    ).rejects.toMatchObject({ kind: "bad-output", message: SCHEMA_FAILURE.noStructuredOutput });
  });

  it("emits none of the bot flags when no bot option is set", async () => {
    const { script, out } = recorder();
    vi.stubEnv("CE_CLAUDE_PATH", script);
    await new ClaudeProvider().run({ ...base, prompt: "x", output: Mystery });
    const { argv } = recorded(out);
    for (const flag of ["--plugin-dir", "--allowedTools", "--permission-mode", "--mcp-config"]) {
      expect(argv).not.toContain(flag);
    }
  });

  it("writes the MCP config to a temp file for the run, then deletes it", async () => {
    const { script, out } = recorder();
    vi.stubEnv("CE_CLAUDE_PATH", script);
    await new ClaudeProvider().run({ ...base, prompt: "x", output: Mystery, mcpConfig });
    const { argv, file, content } = recorded(out);
    expect(file).toBeDefined();
    expect(JSON.parse(content ?? "null")).toEqual({
      mcpServers: {
        consult: {
          type: "http",
          url: "http://127.0.0.1:43111/mcp",
          headers: { Authorization: `Bearer ${TOKEN}` },
        },
        plain: { type: "http", url: "http://127.0.0.1:43112/mcp" },
      },
    });
    expect(argv.join(" ")).not.toContain(TOKEN); // the token is in the file only, never in argv
    expect(existsSync(file ?? "")).toBe(false);
    expect(existsSync(dirname(file ?? ""))).toBe(false);
  });

  it("deletes the MCP config file when the run fails, and keeps the token out of the error", async () => {
    const { script, out } = recorder({ exitWithConfigOnStderr: true });
    vi.stubEnv("CE_CLAUDE_PATH", script);
    const err = await failure(
      new ClaudeProvider().run({ ...base, prompt: "x", output: Mystery, mcpConfig }),
    );
    expect(err.kind).toBe("exited");
    const { file, content } = recorded(out);
    expect(content).toContain(TOKEN); // the fake CLI really did echo it to stderr
    expect(existsSync(file ?? "")).toBe(false);
    expect(
      JSON.stringify({ m: err.message, d: err.detail, s: String(err.stack), j: err.toShape() }),
    ).not.toContain(TOKEN);
    expect(err.detail).toContain("bad config");
  });

  /** Point os.tmpdir() at a fresh empty directory so a test can see whether the adapter created anything. */
  function emptyTmp(): string {
    const dir = mkdtempSync(join(root, "tmp-"));
    for (const key of ["TMPDIR", "TEMP", "TMP"]) vi.stubEnv(key, dir);
    return dir;
  }

  it("creates no temp dir and spawns nothing when the signal is already aborted", async () => {
    const { script, out } = recorder();
    vi.stubEnv("CE_CLAUDE_PATH", script);
    const tmp = emptyTmp();
    const err = await failure(
      new ClaudeProvider().run({
        ...base,
        prompt: "x",
        output: Mystery,
        mcpConfig,
        signal: AbortSignal.abort(),
      }),
    );
    expect(err.kind).toBe("cancelled");
    expect(existsSync(out)).toBe(false); // never spawned
    expect(readdirSync(tmp)).toEqual([]); // and no config dir was ever created
  });

  describe("redacts header credentials echoed on their own", () => {
    // The CLI may log just the token (not the "Bearer <token>" string). One token has an "s", one does not.
    for (const token of ["tok-secret-9f3a", "tok-3f9c1d7a-9fb2"]) {
      it(`bare token ${token}`, async () => {
        const { script } = recorder({ stderr: `auth rejected for ${token} (401)` });
        vi.stubEnv("CE_CLAUDE_PATH", script);
        const err = await failure(
          new ClaudeProvider().run({
            ...base,
            prompt: "x",
            output: Mystery,
            mcpConfig: {
              servers: {
                consult: {
                  type: "http",
                  url: "http://127.0.0.1:43111/mcp",
                  headers: { Authorization: `Bearer ${token}` },
                },
              },
            },
          }),
        );
        expect(err.kind).toBe("exited");
        const all = JSON.stringify({ m: err.message, d: err.detail, j: err.toShape() });
        expect(all).not.toContain(token);
        expect(all).not.toContain(token.slice(0, 8)); // no partly-redacted remainder either
        expect(err.detail).toContain("auth rejected for [redacted]");
      });
    }

    it("redacts every credential part of a multi-part value, but not the scheme word", async () => {
      const { script } = recorder({ stderr: "saw Bearer part-one-xyz and part-two-abc" });
      vi.stubEnv("CE_CLAUDE_PATH", script);
      const err = await failure(
        new ClaudeProvider().run({
          ...base,
          prompt: "x",
          output: Mystery,
          mcpConfig: {
            servers: {
              consult: {
                type: "http",
                url: "http://localhost:43111/mcp",
                headers: { Authorization: "Bearer   part-one-xyz  part-two-abc" },
              },
            },
          },
        }),
      );
      expect(err.detail).toBe("saw Bearer [redacted] and [redacted]");
    });
  });

  describe("MCP server URLs must be loopback http", () => {
    for (const url of [
      "http://example.com:43111/mcp",
      "https://127.0.0.1:43111/mcp",
      "http://user:pw@127.0.0.1:43111/mcp",
      "http://127.0.0.1.evil.test/mcp",
      "not a url",
    ]) {
      it(`rejects ${url} before writing anything`, async () => {
        const { script, out } = recorder();
        vi.stubEnv("CE_CLAUDE_PATH", script);
        const tmp = emptyTmp();
        const err = await failure(
          new ClaudeProvider().run({
            ...base,
            prompt: "x",
            output: Mystery,
            mcpConfig: {
              servers: {
                consult: { type: "http", url, headers: { Authorization: `Bearer ${TOKEN}` } },
              },
            },
          }),
        );
        expect(err).toBeInstanceOf(ProviderError);
        expect(
          JSON.stringify({ m: err.message, d: err.detail, s: String(err.stack) }),
        ).not.toContain(TOKEN);
        expect(readdirSync(tmp)).toEqual([]); // no temp dir, so no file
        expect(existsSync(out)).toBe(false); // never spawned
      });
    }

    for (const url of ["http://127.0.0.1:1/mcp", "http://localhost:2/mcp", "http://[::1]:3/mcp"]) {
      it(`accepts ${url}`, async () => {
        const { script } = recorder();
        vi.stubEnv("CE_CLAUDE_PATH", script);
        await expect(
          new ClaudeProvider().run({
            ...base,
            prompt: "x",
            output: Mystery,
            mcpConfig: { servers: { s: { type: "http", url } } },
          }),
        ).resolves.toBeDefined();
      });
    }
  });

  describe("per-run env", () => {
    const dump = (extra: Record<string, string> = {}) =>
      useFake({
        FAKE_CLAUDE_FIXTURE: join(fixtures, "success.jsonl"),
        FAKE_CLAUDE_DUMP_ENV: "1",
        ...extra,
      });
    async function envOf(
      provider: ClaudeProvider,
      env: Record<string, string>,
    ): Promise<Record<string, string>> {
      const events: ProviderEvent[] = [];
      await provider.run({
        ...base,
        prompt: "x",
        output: Mystery,
        env,
        onEvent: (e) => events.push(e),
      });
      const line = texts(events).find((t) => t.startsWith("env:"));
      return JSON.parse((line ?? "env:{}").slice(4)) as Record<string, string>;
    }

    it("merges over the child env and drops names the deny rules refuse", async () => {
      dump({ CLAUDE_CONFIG_DIR: join(root, "process-cfg") });
      const env = await envOf(new ClaudeProvider(), {
        CE_BOT_TYPE: "planner",
        NODE_OPTIONS: "--require evil",
        electron_run_as_node: "1",
      });
      expect(env.CE_BOT_TYPE).toBe("planner");
      const names = Object.keys(env).map((k) => k.toUpperCase());
      expect(names).not.toContain("NODE_OPTIONS");
      expect(names).not.toContain("ELECTRON_RUN_AS_NODE");
      // a plain provider keeps its process CLAUDE_CONFIG_DIR when a run adds env
      expect(env.CLAUDE_CONFIG_DIR).toBe(join(root, "process-cfg"));
      expect(env.PATH ?? env.Path).toBeDefined();
    });

    it("lets the run override the account's env and keeps the account's config dir", async () => {
      dump();
      const env = await envOf(
        new ClaudeProvider({
          env: { SHARED: "account", ACCOUNT_ONLY: "a" },
          configDir: join(root, "cfg dir"),
        }),
        { SHARED: "run" },
      );
      expect(env.SHARED).toBe("run");
      expect(env.ACCOUNT_ONLY).toBe("a");
      expect(env.CLAUDE_CONFIG_DIR).toBe(join(root, "cfg dir"));
    });

    it("does not let the process env's secrets in just because a run sets env", async () => {
      dump({ ANTHROPIC_API_KEY: "from-process" });
      const env = await envOf(new ClaudeProvider(), { CE_BOT_TYPE: "scribe" });
      expect(Object.keys(env).map((k) => k.toUpperCase())).not.toContain("ANTHROPIC_API_KEY");
    });
  });

  describe("onInit", () => {
    /** The b0 init line followed by a successful result, as one fixture the fake CLI replays. */
    function initFixture(name: string): string {
      const initLine = readFileSync(join(fixtures, "b0", name), "utf8").trim();
      const file = join(root, `init-${name}`);
      writeFileSync(file, `${initLine}\n${JSON.stringify(RESULT_LINE)}\n`);
      return file;
    }

    it("reports tools, skills, plugin names, MCP servers and model from system/init", async () => {
      useFake({ FAKE_CLAUDE_FIXTURE: initFixture("system-init-plugin.jsonl") });
      const inits: unknown[] = [];
      await new ClaudeProvider().run({
        ...base,
        prompt: "x",
        output: Mystery,
        onInit: (i) => inits.push(i),
      });
      expect(inits).toHaveLength(1);
      expect(inits[0]).toMatchObject({
        tools: ["Read", "Skill", "StructuredOutput"],
        mcpServers: [],
        model: "claude-haiku-5-5",
      });
      const init = inits[0] as { skills: string[]; plugins: string[] };
      expect(init.skills).toContain("b0-kit:code-word");
      expect(init.plugins).toContain("b0-kit");
      expect(init.plugins).toContain("cc-plugin-privacy"); // built-ins are reported too: the caller filters
      expect(init.plugins.every((p) => typeof p === "string")).toBe(true);
      // R1 / S1 row 2c: only the plugins whose path is not "builtin"
      expect((inits[0] as { nonBuiltinPlugins: string[] }).nonBuiltinPlugins).toEqual(["b0-kit"]);
      // R1 fix: skills and slash commands are reported, so the init check can refuse them
      expect((inits[0] as { slashCommands: string[] }).slashCommands).toContain("deep-research");
    });

    it("surfaces a failed MCP server with its status", async () => {
      useFake({ FAKE_CLAUDE_FIXTURE: initFixture("system-init-mcp-failed.jsonl") });
      const inits: Array<{ tools: string[]; mcpServers: { name: string; status: string }[] }> = [];
      await new ClaudeProvider().run({
        ...base,
        prompt: "x",
        output: Mystery,
        onInit: (i) => inits.push(i),
      });
      expect(inits).toHaveLength(1);
      expect(inits[0]?.mcpServers).toEqual([{ name: "b0", status: "failed" }]);
      expect(inits[0]?.tools).toEqual(["StructuredOutput"]);
    });

    it("a throwing onInit does not break the run", async () => {
      useFake({ FAKE_CLAUDE_FIXTURE: initFixture("system-init-plugin.jsonl") });
      const r = await new ClaudeProvider().run({
        ...base,
        prompt: "x",
        output: Mystery,
        onInit: () => {
          throw new Error("boom");
        },
      });
      expect(r.output.title).toBe("T");
    });

    it("is not called when the stream has no system/init", async () => {
      useFake({ FAKE_CLAUDE_FIXTURE: join(fixtures, "b0", "result-cache-miss-then-hit.jsonl") });
      let calls = 0;
      await new ClaudeProvider().run({
        ...base,
        prompt: "x",
        output: z.object({ n: z.number() }),
        onInit: () => {
          calls++;
        },
      });
      expect(calls).toBe(0);
    });
  });
});

describe("ClaudeProvider.detect", () => {
  it("reports the installed version from --version", async () => {
    useFake();
    const status = await new ClaudeProvider().detect();
    expect(status).toMatchObject({ installed: true, version: "2.1.330", path: fake });
    expect(status.signedIn).toBeUndefined();
  });

  it("reports not installed when the executable is missing", async () => {
    vi.stubEnv("CE_CLAUDE_PATH", join(root, "nope", "claude.exe"));
    expect(await new ClaudeProvider().detect()).toEqual({ installed: false });
  });

  it("has id claude", () => {
    expect(new ClaudeProvider().id).toBe("claude");
  });
});
