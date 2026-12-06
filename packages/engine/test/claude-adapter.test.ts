import { copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type AgentProvider,
  type AgentRunRequest,
  type AgentRunResult,
  ProviderError,
  type ProviderEvent,
} from "@ce/contracts";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { ClaudeProvider } from "../src/providers/claude/adapter";
import { runStage, type StageUsage } from "../src/stages/run-stage";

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

afterAll(() => rmSync(root, { recursive: true, force: true }));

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

const base = { stage: "director" as const, systemPrompt: "Be brief." };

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

  it("kills the process tree and rejects cancelled within 2 s on abort", async () => {
    useFake({
      FAKE_CLAUDE_FIXTURE: join(fixtures, "success.jsonl"),
      FAKE_CLAUDE_SLEEP_MS: "5000",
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
      expect(Date.now() - abortedAt).toBeLessThan(2000);
      expect(pids).toHaveLength(2);
      for (const pid of pids) expect(await waitGone(pid, 1000)).toBe(true);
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
    useFake({ FAKE_CLAUDE_FIXTURE: join(fixtures, "success.jsonl"), FAKE_CLAUDE_SLEEP_MS: "5000" });
    const started = Date.now();
    const err = await failure(
      new ClaudeProvider().run({ ...base, prompt: "x", output: Mystery, timeoutMs: 300 }),
    );
    expect(err.kind).toBe("timeout");
    expect(Date.now() - started).toBeLessThan(2500);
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

  });

  it("lets CE_CLAUDE_PATH win over the executable option (dev and e2e)", async () => {
    useFake({ FAKE_CLAUDE_FIXTURE: join(fixtures, "success.jsonl") });
    const provider = new ClaudeProvider({ executable: join(root, "nope", "claude.exe") });
    expect(await provider.detect()).toMatchObject({ installed: true, path: fake });
    const r = await provider.run({ ...base, prompt: "x", output: Mystery });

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

describe("runStage", () => {
  const spec = {
    id: "lorekeeper" as const,
    instructions: "Be brief.",
    output: Mystery,
    model: "haiku",
    timeoutMs: 1000,
  };
  const stubProvider = (seen: AgentRunRequest<unknown>[]): AgentProvider => ({
    id: "claude",
    detect: async () => ({ installed: true }),
    run: async <T>(req: AgentRunRequest<T>): Promise<AgentRunResult<T>> => {
      seen.push(req as AgentRunRequest<unknown>);
      return {
        output: { title: "t", suspects: [] } as T,
        costUsd: 0.5,
        usage: { cacheReadTokens: 4473, cacheCreationTokens: 0 },
        durationMs: 7,
      };
    },
  });

  it("uses the stage id as the work key", async () => {
    const seen: AgentRunRequest<unknown>[] = [];
    await runStage(stubProvider(seen), spec, "go");
    expect(seen[0]?.workKey).toBe("lorekeeper");
  });

  it("reports cache tokens, cost and duration for each call", async () => {
    const reports: StageUsage[] = [];
    await runStage(stubProvider([]), spec, "go", { onUsage: (u) => reports.push(u) });
    expect(reports).toEqual([
      {
        stage: "lorekeeper",
        costUsd: 0.5,
        durationMs: 7,
        usage: { cacheReadTokens: 4473, cacheCreationTokens: 0 },
      },
    ]);
  });
});
