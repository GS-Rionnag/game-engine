/**
 * Fake CLI v2 (Phase R F38): `fixtures/fake-claude.mjs` in bot mode talks to the REAL MCP host (HTTP server, sessions,
 * fs and build tools) over the REAL `ClaudeProvider`, against a memory project (`memoryProject`'s `FsPort` over an
 * in-memory blob store: the store port's shape without a journal). The scripted bots in `fixtures/studio-bots/` write
 * real code through `fs_write`; the result builds clean on the real Canvas kit sources and wins its starter route.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  CriticReport,
  type DesignMeta,
  DirectorTurn,
  ProviderError,
  type ProviderInit,
  type Sha256,
  type StudioRole,
} from "@ce/contracts";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { type BuildTools, buildCheck, localBuildTools } from "../src/build/build-check";
import { esbuildLoader, esbuildPin } from "../src/build/esbuild-service";
import type { KitSource } from "../src/build/kit";
import { createTypechecker } from "../src/build/typecheck";
import type { FileRecord } from "../src/burrow/types";
import { checkMcpInit } from "../src/mcp/init-check";
import { defineTool, type McpTool } from "../src/mcp/registry";
import { type McpHost, startMcpHost } from "../src/mcp/sessions";
import { buildTools } from "../src/mcp/tools/build-tools";
import { FS_READ_TOOLS } from "../src/mcp/tools/fs-read";
import { FS_WRITE_TOOLS } from "../src/mcp/tools/fs-write";
import { ClaudeProvider } from "../src/providers/claude/adapter";
import { ROLE_REPORT_SCHEMAS } from "../src/stages/bots/role-schemas";
import {
  canvasKit,
  devEsbuildBinary,
  fixtureManifest,
  game,
  STARTER_CONTROLS,
  starterFiles,
} from "./build/helpers";
import { type MemoryProject, memoryProject } from "./fixtures/memory-fs-port";

const FIXTURES = fileURLToPath(new URL("./fixtures/", import.meta.url));
const FAKE = join(FIXTURES, "fake-claude.mjs");
const BOTS = join(FIXTURES, "studio-bots");

vi.setConfig({ testTimeout: 90_000, hookTimeout: 90_000 });

let host: McpHost;
let kit: KitSource;
let tools: BuildTools;
let scratch: string;
let logFile: string;
let seq = 0;

beforeAll(async () => {
  const svc = await esbuildLoader.start(esbuildPin(fixtureManifest(), devEsbuildBinary()));
  tools = localBuildTools(svc, createTypechecker());
  kit = await canvasKit();
  host = await startMcpHost({
    tools: [
      ...FS_READ_TOOLS,
      ...FS_WRITE_TOOLS,
      ...buildTools({
        advisoryBuild: async (view) =>
          (
            await buildCheck(
              { ...view, kit: async () => kit, mode: "test", purpose: "advisory" },
              tools,
            )
          ).result,
        strings: async () => ({
          ok: true,
          report: { key: "0".repeat(64) as Sha256, strings: [], truncated: false },
        }),
      }),
    ],
  });
  scratch = mkdtempSync(join(tmpdir(), "ce-fake-bots-"));
});

afterAll(async () => {
  await host.close();
  rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

afterEach(() => vi.unstubAllEnvs());

/** A fresh log file for this test; the fake appends one JSON line per bot run. */
function useFake(env: Record<string, string> = {}): void {
  logFile = join(scratch, `log-${++seq}.jsonl`);
  vi.stubEnv("CE_CLAUDE_PATH", FAKE);
  vi.stubEnv("FAKE_CLAUDE_BOT_LOG", logFile);
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
}

interface BotLog {
  bot: { type: string; variant?: string };
  run: number;
  argv: string[];
  systemPrompt?: string;
  stdin: string;
  sections: Record<string, string>;
  init: {
    tools: string[];
    mcp_servers: { name: string; status: string }[];
    plugins: { name: string; path: string }[];
    skills: string[];
    slash_commands: string[];
  };
  calls: { tool: string; arguments: Record<string, unknown>; isError: boolean; text: string }[];
}

const readLog = (): BotLog[] =>
  readFileSync(logFile, "utf8")
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => JSON.parse(l) as BotLog);

/** R1's stdin sections: `=== NAME ===` headers, because the brief has `##` headings of its own. */
const TASK =
  "=== ORDER ===\nBuild the starter game.\n\n=== BRIEF ===\n# A brief\n\n## Its own headings\nKeep them.";

const OUTPUT_SCHEMAS: Record<string, z.ZodType> = {
  ...ROLE_REPORT_SCHEMAS,
  director: DirectorTurn,
  critic: CriticReport,
};

/** The roles whose sessions list MCP tools. */
const MCP_ROLES: StudioRole[] = [
  "designer",
  "coder",
  "builder",
  "scribe",
  "artist",
  "sound",
  "inspector",
];
const ALL_ROLES: StudioRole[] = [...MCP_ROLES, "director", "archivist", "tester", "critic"];

/** A new Canvas game as seeding leaves it, plus an approved design's `design.md`. */
async function seeded(): Promise<MemoryProject> {
  const files = await starterFiles();
  files["game.json"] = JSON.stringify(game({ controls: STARTER_CONTROLS }));
  files["design.md"] = "# Starter\n\nMove the box onto the goal.\n";
  return memoryProject(files as Record<string, string | Uint8Array>);
}

interface Ran<T = unknown> {
  output: T;
  init: ProviderInit[];
  port: ReturnType<MemoryProject["port"]>;
  session: ReturnType<McpHost["sessions"]["open"]> | undefined;
  requests: number;
}

/**
 * One bot run the way the executor makes it: a session over the order's port for an MCP role (its `runOptions` carry
 * the config, allowlist, `--tools ""` and the timeouts), the marker line first on stdin, the role's report schema.
 */
async function bot(
  p: MemoryProject,
  role: StudioRole,
  o: {
    variant?: string;
    leases?: string[];
    output?: z.ZodType;
    run?: Partial<Parameters<ClaudeProvider["run"]>[0]>;
    allowedTools?: (all: string[]) => string[];
  } = {},
): Promise<Ran> {
  const port = p.port({ role, orderId: `o-${++seq}`, ...(o.leases ? { leases: o.leases } : {}) });
  const hasTools = MCP_ROLES.includes(role);
  const session = hasTools ? host.sessions.open({ runId: `run-${seq}`, role, port }) : undefined;
  const init: ProviderInit[] = [];
  try {
    const options = session?.runOptions();
    const output = await new ClaudeProvider().run({
      stage: "bot",
      systemPrompt: "You are a scripted studio bot.",
      prompt: `[[bot:${role}${o.variant ? `:${o.variant}` : ""}]]\n${TASK}`,
      output: o.output ?? OUTPUT_SCHEMAS[role] ?? ROLE_REPORT_SCHEMAS.coder,
      workKey: `bot-${role}`,
      tools: [],
      ...(options ?? {}),
      ...(options && o.allowedTools
        ? { allowedTools: o.allowedTools(options.allowedTools ?? []) }
        : {}),
      onInit: (i) => init.push(i),
      ...(o.run ?? {}),
    } as Parameters<ClaudeProvider["run"]>[0]);
    return { output: output.output, init, port, session, requests: session?.requests() ?? 0 };
  } finally {
    session?.close();
  }
}

/** The order's staged writes land in the project (what `order.complete` does). */
async function commit(p: MemoryProject, port: Ran["port"]): Promise<string[]> {
  const changes: Record<string, string | null> = {};
  for (const w of port.outcome().writes) {
    changes[w.path] = "deleted" in w ? null : new TextDecoder().decode(await p.blobs.get(w.hash));
  }
  p.commit(changes);
  return Object.keys(changes);
}

const records = (p: MemoryProject): FileRecord[] =>
  Object.values(p.files()).filter((f) => !f.deleted) as FileRecord[];

async function gateBuild(p: MemoryProject, mode: "test" | "play" = "test") {
  return buildCheck(
    { files: records(p), read: (h) => p.blobs.get(h), kit: async () => kit, mode, purpose: "gate" },
    tools,
  );
}

describe("every role's script ends in a valid report", () => {
  it.each(ALL_ROLES)("%s", async (role) => {
    useFake();
    const p = await seeded();
    const r = await bot(p, role, role === "coder" ? { leases: ["src/game/**"] } : {});
    expect(OUTPUT_SCHEMAS[role]?.safeParse(r.output).success).toBe(true);
    const [log] = readLog();
    expect(log?.bot).toEqual({ type: role });
    expect(log?.sections.ORDER).toBe("Build the starter game.");
    expect(log?.sections.BRIEF).toContain("## Its own headings");
    // Every scripted MCP call was answered by the real host; none was refused (the build_check of the coder passes).
    expect(log?.calls.filter((c) => c.isError)).toEqual([]);
    expect((log?.calls.length ?? 0) > 0).toBe(MCP_ROLES.includes(role));
  });
});

describe("the handshake and the init report", () => {
  it("replays W0's handshake against the real host and reports a connected `ce` server", async () => {
    useFake();
    const p = await seeded();
    const r = await bot(p, "designer");
    const [log] = readLog();
    // server/discover (-32601) + initialize + initialized + tools/list + one request per tools/call.
    expect(r.requests).toBe(4 + (log?.calls.length ?? 0));
    expect(log?.calls.map((c) => c.tool)).toEqual(["mcp__ce__fs_list", "mcp__ce__fs_write"]);
    expect(log?.init.mcp_servers).toEqual([{ name: "ce", status: "connected", source: "dynamic" }]);
    // Shaped like the real 2.1.337 init (S1): StructuredOutput + only the listed mcp__ce__ tools, no skills or commands.
    const [first, ...rest] = log?.init.tools ?? [];
    expect(first).toBe("StructuredOutput");
    expect(rest.every((t) => t.startsWith("mcp__ce__"))).toBe(true);
    expect(log?.init.skills).toEqual([]);
    expect(log?.init.slash_commands).toEqual([]);
    expect(log?.init.plugins.length).toBe(5);
    expect(log?.init.plugins.every((x) => x.path === "builtin")).toBe(true);
    // The executor's own startup check accepts it (StructuredOutput is the one built-in a bot run shows).
    const session = { toolPermissions: () => rest };
    expect(r.init).toHaveLength(1);
    expect(checkMcpInit(r.init[0] as ProviderInit, session, ["StructuredOutput"])).toEqual({
      ok: true,
    });
  });

  it("reads the system prompt from --append-system-prompt-file and accepts the new flags", async () => {
    useFake();
    const file = join(scratch, "prompt.txt");
    writeFileSync(file, "# Role prompt\nBe the coder.\n");
    const p = await seeded();
    const port = p.port({ role: "builder", orderId: "o-flags" });
    const session = host.sessions.open({ runId: "run-flags", role: "builder", port });
    try {
      const o = session.runOptions();
      // The adapter always passes --append-system-prompt; drive the CLI directly for the file flavour.
      const config = join(scratch, "mcp-flags.json");
      writeFileSync(config, JSON.stringify({ mcpServers: o.mcpConfig?.servers }));
      const r = spawnSync(
        process.execPath,
        [
          FAKE,
          "-p",
          "--output-format",
          "stream-json",
          "--verbose",
          "--json-schema",
          "{}",
          "--tools",
          "",
          "--setting-sources",
          "",
          "--no-session-persistence",
          "--append-system-prompt-file",
          file,
          "--strict-mcp-config",
          "--disable-slash-commands",
          "--exclude-dynamic-system-prompt-sections",
          "--permission-mode",
          "dontAsk",
          "--allowedTools",
          o.allowedTools?.join(",") ?? "",
          "--mcp-config",
          config,
        ],
        {
          input: "[[bot:builder]]\nORDER\nfix",
          encoding: "utf8",
          env: { ...process.env, FAKE_CLAUDE_BOT_LOG: logFile },
        },
      );
      expect(r.status).toBe(0);
      const [log] = readLog();
      expect(log?.systemPrompt).toBe("# Role prompt\nBe the coder.\n");
      const result = r.stdout
        .split("\n")
        .filter((l) => l.startsWith("{"))
        .map(
          (l) => JSON.parse(l) as { type: string; subtype?: string; structured_output?: unknown },
        )
        .find((m) => m.type === "result");
      expect(result?.subtype).toBe("success");
      expect(result?.structured_output).toEqual({
        noop: "The build is clean: there are no error files to fix.",
        summary: "Nothing to change: the test build is clean.",
      });
    } finally {
      session.close();
    }
  });

  it("a missing prompt file is the real CLI's error", () => {
    const r = spawnSync(
      process.execPath,
      [FAKE, "-p", "--tools", "", "--append-system-prompt-file", join(scratch, "nope.txt")],
      { input: "[[bot:critic]]\nx", encoding: "utf8" },
    );
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("Append system prompt file not found");
  });
});

describe("a tool with a top-level union in its input schema (Z-L1c)", () => {
  it("like the real CLI, the server's tools are not listed at all, and the startup check fails the run", async () => {
    useFake();
    const p = await seeded();
    // fs_read with a union at the top, built by hand: `defineTool` refuses such a schema now (the game_investigate
    // bug); the coder's other tools are fine, and they go missing too.
    const [fsRead, ...others] = FS_READ_TOOLS;
    const union = {
      ...fsRead,
      inputSchema: { oneOf: [{ type: "object", properties: {} }] },
    } as McpTool;
    const bad = await startMcpHost({ tools: [union, ...others] });
    const port = p.port({ role: "coder", orderId: `o-${++seq}` });
    const session = bad.sessions.open({ runId: `run-${seq}`, role: "coder", port });
    const init: ProviderInit[] = [];
    try {
      await new ClaudeProvider().run({
        stage: "bot",
        systemPrompt: "You are a scripted studio bot.",
        prompt: `[[bot:coder]]
${TASK}`,
        output: ROLE_REPORT_SCHEMAS.coder,
        workKey: "bot-coder",
        tools: [],
        ...session.runOptions(),
        onInit: (i) => init.push(i),
      } as Parameters<ClaudeProvider["run"]>[0]);
    } finally {
      session.close();
      await bad.close();
    }
    expect(init[0]?.tools).toEqual(["StructuredOutput"]);
    const check = checkMcpInit(init[0] as ProviderInit, session, ["StructuredOutput"]);
    expect(check).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/^MCP tools not loaded/),
    });
  });

  it("defineTool refuses a tool whose input is a union at the top", () => {
    expect(() =>
      defineTool({
        name: "bad_union",
        description: "x",
        input: z.discriminatedUnion("kind", [
          z.strictObject({ kind: z.literal("a") }),
          z.strictObject({ kind: z.literal("b") }),
        ]),
        timeoutMs: 1000,
        run: async () => ({ text: "" }),
      }),
    ).toThrow(/one plain object at the top/);
  });
});

describe("studio mode", () => {
  it("an unmarked stdin exits 64 instead of falling through to the legacy echo", () => {
    for (const env of [{ FAKE_CLAUDE_STUDIO: "1" }, { FAKE_CLAUDE_BOT_DIR: BOTS }]) {
      const r = spawnSync(process.execPath, [FAKE, "-p", "--tools", ""], {
        input: "no marker here",
        encoding: "utf8",
        env: { ...process.env, ...env },
      });
      expect(r.status).toBe(64);
      expect(r.stderr).toContain("does not start with a [[bot:<type>]] marker");
    }
  });

  it("a prompt file alone does not make a run studio mode (the adapter always passes one)", () => {
    const r = spawnSync(
      process.execPath,
      [FAKE, "-p", "--tools", "", "--append-system-prompt-file", join(scratch, "prompt.txt")],
      { input: "legacy prompt", encoding: "utf8" },
    );
    expect(r.status).toBe(0);
  });
});

describe("argv rules (exit 64)", () => {
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [FAKE, "-p", ...args], {
      input: "[[bot:critic]]\nx",
      encoding: "utf8",
    });

  it("--tools must be the empty string", () => {
    expect(run("--tools", "Read").status).toBe(64);
    expect(run("--tools", "Read").stderr).toContain('--tools must be ""');
    expect(run().status).toBe(64);
    expect(run("--tools", "", "--json-schema", "{}").status).toBe(0);
  });

  it("--bare and --plugin-dir are refused", () => {
    expect(run("--tools", "", "--bare").status).toBe(64);
    expect(run("--tools", "", "--plugin-dir", "x").status).toBe(64);
  });

  it("a malformed marker is refused, an unknown role has no script, a plain prompt is no bot run", () => {
    const bad = spawnSync(process.execPath, [FAKE, "-p", "--tools", ""], {
      input: "[[bot:Critic]]\nx",
      encoding: "utf8",
    });
    expect(bad.status).toBe(64);
    const plain = spawnSync(process.execPath, [FAKE, "-p", "--tools", "Read"], {
      input: "just a prompt",
      encoding: "utf8",
    });
    expect(plain.status).toBe(0); // the plain fake echoes the prompt, whatever the flags
    const unknown = spawnSync(process.execPath, [FAKE, "-p", "--tools", ""], {
      input: "[[bot:zebra]]\nx",
      encoding: "utf8",
    });
    expect(unknown.status).toBe(2);
    expect(unknown.stderr).toContain("no script for zebra");
  });
});

describe("Lantern Run: the scripted crew writes real code", () => {
  it("builds clean on the real Canvas kit (test and play) and wins its starter route", async () => {
    useFake();
    const p = await seeded();

    // designer: design.md and the design meta
    const designed = await bot(p, "designer");
    await commit(p, designed.port);
    const meta = (designed.output as { meta: DesignMeta }).meta;
    expect(p.files()["design.md"]?.bytes).toBeGreaterThan(300);

    // the game.json the engine derives from the design (controls, win and lose checks)
    p.commit({
      "game.json": JSON.stringify(
        game({
          controls: meta.controls,
          winCheck: meta.winCheck,
          ...(meta.loseCheck ? { loseCheck: meta.loseCheck } : {}),
        }),
      ),
    });

    // coder: the game-core module, leased src/game/**; its own build_check passes on its staged view
    const coded = await bot(p, "coder", { leases: ["src/game/**"] });
    expect(readLog().at(-1)?.calls.at(-1)?.text).toContain("Build check passed");
    expect((await commit(p, coded.port)).sort()).toEqual([
      "src/game/level.ts",
      "src/game/rules.ts",
      "src/game/sim.ts",
    ]);

    // scribe, sound and artist each write inside their own roots
    for (const role of ["scribe", "sound", "artist"] as const) {
      const r = await bot(p, role);
      expect((await commit(p, r.port)).length).toBe(1);
    }
    expect(Object.keys(p.files())).toEqual(
      expect.arrayContaining([
        "src/text/strings.ts",
        "src/audio/sfx.ts",
        "assets/props/lantern.svg",
      ]),
    );

    // the engine's gate builds
    const test = await gateBuild(p, "test");
    expect(test.result.diagnostics).toEqual([]);
    expect(test.result.ok).toBe(true);
    expect(new TextDecoder().decode(test.dist?.files.get("game.js"))).toContain("Lantern Run");
    const play = await gateBuild(p, "play");
    expect(play.result.diagnostics).toEqual([]);

    // the starter route: hold Right
    const route = await runStarterRoute(p);
    expect(route.won).toBe(true);
    expect(route.frames).toBeGreaterThan(100);
    expect(route.frames).toBeLessThan(200);
    expect(route.idle).toEqual({ won: false, lost: true });
  });

  it("the coder's staged view is what build_check reads: a refusal-free run stages exactly its three files", async () => {
    useFake();
    const p = await seeded();
    const r = await bot(p, "coder", { leases: ["src/game/**"] });
    const staged = r.port.outcome().writes.map((w) => w.path);
    expect([...staged].sort()).toEqual([
      "src/game/level.ts",
      "src/game/rules.ts",
      "src/game/sim.ts",
    ]);
    // Nothing reaches the committed files until the engine commits the order.
    expect(p.files()["src/game/level.ts"]).toBeUndefined();
    const [log] = readLog();
    expect(log?.calls.map((c) => c.tool)).toEqual([
      "mcp__ce__fs_read",
      "mcp__ce__fs_list",
      "mcp__ce__fs_read",
      "mcp__ce__fs_read",
      "mcp__ce__fs_write",
      "mcp__ce__fs_write",
      "mcp__ce__fs_write",
      "mcp__ce__build_check",
    ]);
    expect((r.output as { summary: string }).summary).toContain(
      "src/game/level.ts, src/game/sim.ts, src/game/rules.ts",
    );
  });

  it("a path outside the order's lease is refused by the real host, and the script goes on", async () => {
    useFake();
    const p = await seeded();
    const r = await bot(p, "coder", { leases: ["src/other/**"] });
    const [log] = readLog();
    const writes = log?.calls.filter((c) => c.tool.endsWith("fs_write")) ?? [];
    expect(writes.length).toBe(3);
    expect(writes.every((c) => c.isError)).toBe(true);
    expect(r.port.outcome().writes).toEqual([]);
    expect((r.output as { summary: string }).summary).toContain("Wrote ");
  });
});

/**
 * The starter route, "hold Right", replayed on the committed game sources (esbuild-bundled, run in node): the frame it
 * wins on, and what happens with no input at all (the fog should win).
 */
async function runStarterRoute(p: MemoryProject) {
  const esbuild = await import("esbuild");
  const dir = mkdtempSync(join(scratch, "route-"));
  mkdirSync(join(dir, "src", "game"), { recursive: true });
  for (const f of ["level", "sim", "rules"]) {
    const text = new TextDecoder().decode(
      await p.blobs.get(p.files()[`src/game/${f}.ts`]?.hash as Sha256),
    );
    writeFileSync(join(dir, "src", "game", `${f}.ts`), text);
  }
  writeFileSync(
    join(dir, "entry.ts"),
    'export * as sim from "./src/game/sim";\nexport * as rules from "./src/game/rules";\n',
  );
  const outfile = join(dir, "out.mjs");
  await esbuild.build({
    entryPoints: [join(dir, "entry.ts")],
    bundle: true,
    format: "esm",
    platform: "node",
    outfile,
    logLevel: "silent",
  });
  const mod = (await import(pathToFileURL(outfile).href)) as {
    sim: {
      init(rng: { int(lo: number, hi: number): number }): { reached: boolean; lost: boolean };
      update(
        s: unknown,
        input: { isDown(a: string): boolean },
        ctx: { emit(): void; frame: number },
      ): void;
    };
    rules: { won(s: unknown): boolean; lost(s: unknown): boolean };
  };
  const play = (down: (a: string) => boolean) => {
    const s = mod.sim.init({ int: (lo) => lo });
    for (let f = 0; f < 600; f++) {
      mod.sim.update(s, { isDown: down }, { emit() {}, frame: f });
      if (mod.rules.won(s) || mod.rules.lost(s)) {
        return { won: mod.rules.won(s), lost: mod.rules.lost(s), frames: f + 1 };
      }
    }
    return { won: false, lost: false, frames: 600 };
  };
  const hold = play((a) => a === "right");
  const idle = play(() => false);
  return { won: hold.won, frames: hold.frames, idle: { won: idle.won, lost: idle.lost } };
}

describe("the session binds the run: allowlist and permissions", () => {
  it("a tool outside --allowedTools is denied by the CLI and never reaches the host", async () => {
    useFake();
    const p = await seeded();
    const r = await bot(p, "scribe", {
      allowedTools: (all) => all.filter((t) => !t.endsWith("fs_write")),
    });
    const [log] = readLog();
    const write = log?.calls.find((c) => c.tool.endsWith("fs_write"));
    expect(write?.isError).toBe(true);
    expect(write?.text).toContain("has been denied");
    expect(r.port.outcome().writes).toEqual([]);
    // initialize + discover + initialized + tools/list + the one fs_read; the denied write made no request.
    expect(r.requests).toBe(5);
  });
});

describe("faults", () => {
  const first = <T>(xs: T[]): T => xs[0] as T;

  async function failure(p: Promise<unknown>): Promise<ProviderError> {
    try {
      await p;
    } catch (e) {
      if (e instanceof ProviderError) return e;
      throw e;
    }
    throw new Error("expected a rejection");
  }

  it("rate-limit: a rejected event with the reset time, an error result, exit 1", async () => {
    const resetsAt = 1_796_507_400;
    useFake({ FAKE_CLAUDE_BOT_FAULTS: JSON.stringify([{ kind: "rate-limit", resetsAt }]) });
    const e = await failure(bot(await seeded(), "critic"));
    expect(e.kind).toBe("rate-limited");
    expect(e.resetsAt).toBe(resetsAt);
  });

  it("crash: half of the StructuredOutput JSON, then the process dies without a result", async () => {
    useFake({ FAKE_CLAUDE_BOT_FAULTS: JSON.stringify([{ kind: "crash", bot: "director" }]) });
    const e = await failure(bot(await seeded(), "director"));
    expect(["bad-output", "exited"]).toContain(e.kind);
  });

  it("stall: nothing streams after init until the run is stopped", async () => {
    useFake({ FAKE_CLAUDE_BOT_FAULTS: JSON.stringify([{ kind: "stall" }]) });
    const e = await failure(bot(await seeded(), "tester", { run: { timeoutMs: 1_500 } }));
    expect(e.kind).toBe("timeout");
  });

  it("schema-invalid ends like the real CLI: a success result with no structured output", async () => {
    useFake({ FAKE_CLAUDE_BOT_FAULTS: JSON.stringify([{ kind: "schema-invalid", times: 3 }]) });
    const e = await failure(bot(await seeded(), "critic"));
    expect(e.kind).toBe("bad-output");
    expect(e.message).toContain("no structured_output");
  });

  it("schema-invalid with recover: the invalid attempts are refused, then the valid report lands", async () => {
    useFake({
      FAKE_CLAUDE_BOT_FAULTS: JSON.stringify([{ kind: "schema-invalid", times: 2, recover: true }]),
    });
    const r = await bot(await seeded(), "critic");
    expect(CriticReport.safeParse(r.output).success).toBe(true);
  });

  it("schema-invalid with end: retries is the CLI's retry limit: an error result, exit 1", async () => {
    useFake({
      FAKE_CLAUDE_BOT_FAULTS: JSON.stringify([
        { kind: "schema-invalid", times: 3, end: "retries" },
      ]),
    });
    const e = await failure(bot(await seeded(), "critic"));
    // R1's adapter reads it like the no-structured-output case (S1 row 5c); either way it is a failed run.
    expect(["exited", "bad-output"]).toContain(e.kind);
  });

  it("--max-turns: the turn past the limit ends the run as error_max_turns, exit 1", async () => {
    useFake();
    const e = await failure(
      bot(await seeded(), "coder", { leases: ["src/game/**"], run: { maxTurns: 3 } }),
    );
    expect(e.kind).toBe("exited");
    expect(e.message).toContain("Reached maximum number of turns (3)");
  });

  it("slow-mcp: past MCP_TIMEOUT the init says `pending`, and the executor's check refuses it", async () => {
    useFake({ FAKE_CLAUDE_BOT_FAULTS: JSON.stringify([{ kind: "slow-mcp", ms: 4_000 }]) });
    const p = await seeded();
    const port = p.port({ role: "designer", orderId: "o-slow" });
    const session = host.sessions.open({ runId: "run-slow", role: "designer", port });
    const init: ProviderInit[] = [];
    try {
      const o = session.runOptions();
      await new ClaudeProvider()
        .run({
          stage: "bot",
          systemPrompt: "x",
          prompt: `[[bot:designer]]\n${TASK}`,
          output: ROLE_REPORT_SCHEMAS.designer,
          ...o,
          env: { ...o.env, MCP_TIMEOUT: "300" },
          onInit: (i) => init.push(i),
        })
        .catch(() => undefined);
      expect(first(init).mcpServers).toEqual([{ name: "ce", status: "pending" }]);
      const verdict = checkMcpInit(first(init), session, ["StructuredOutput"]);
      expect(verdict).toMatchObject({ ok: false });
      expect((verdict as { reason: string }).reason).toContain("pending");
    } finally {
      session.close();
    }
  });

  it("slow-mcp below MCP_TIMEOUT only delays: the run still connects and finishes", async () => {
    useFake({ FAKE_CLAUDE_BOT_FAULTS: JSON.stringify([{ kind: "slow-mcp", ms: 400 }]) });
    const r = await bot(await seeded(), "designer");
    expect(r.init[0]?.mcpServers).toEqual([{ name: "ce", status: "connected" }]);
  });

  it("tool-error: the first call is refused by the host (invalid input) and the run goes on", async () => {
    useFake({ FAKE_CLAUDE_BOT_FAULTS: JSON.stringify([{ kind: "tool-error", bot: "scribe" }]) });
    const r = await bot(await seeded(), "scribe");
    const [log] = readLog();
    expect(log?.calls[0]?.isError).toBe(true);
    expect(log?.calls[0]?.text).toContain("invalid-input");
    expect(log?.calls.slice(1).every((c) => !c.isError)).toBe(true);
    expect(r.port.outcome().writes.map((w) => w.path)).toEqual(["src/text/strings.ts"]);
  });

  it("a refused token ends the connection after the probe and initialize: the server is `failed`", async () => {
    useFake();
    const p = await seeded();
    const port = p.port({ role: "designer", orderId: "o-401" });
    const session = host.sessions.open({ runId: "run-401", role: "designer", port });
    const init: ProviderInit[] = [];
    try {
      const o = session.runOptions();
      const bad = {
        servers: Object.fromEntries(
          Object.entries(o.mcpConfig?.servers ?? {}).map(([k, v]) => [
            k,
            { ...v, headers: { Authorization: "Bearer not-the-token" } },
          ]),
        ),
      };
      await new ClaudeProvider()
        .run({
          stage: "bot",
          systemPrompt: "x",
          prompt: `[[bot:designer]]\n${TASK}`,
          output: ROLE_REPORT_SCHEMAS.designer,
          ...o,
          mcpConfig: bad,
          onInit: (i) => init.push(i),
        })
        .catch(() => undefined);
      expect(first(init).mcpServers).toEqual([{ name: "ce", status: "failed" }]);
      expect(first(init).tools).toEqual(["StructuredOutput"]);
      expect(session.requests()).toBe(0);
    } finally {
      session.close();
    }
  });
});

describe("scripts, runs and the state directory", () => {
  it("FAKE_CLAUDE_BOT_DIR + FAKE_CLAUDE_BOT_STATE: the Nth run of a role gets the Nth entry of `runs`", async () => {
    const dir = join(scratch, "custom-bots");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "coder.json"),
      JSON.stringify({
        runs: [
          { output: { bogus: true } },
          { steps: [{ tool: "fs_list", arguments: {} }], output: { summary: "second {{seed}}" } },
        ],
      }),
    );
    writeFileSync(join(dir, "critic.vote.json"), JSON.stringify({ output: { votes: [] } }));
    useFake({ FAKE_CLAUDE_BOT_DIR: dir, FAKE_CLAUDE_BOT_STATE: join(scratch, `state-${seq}`) });
    const p = await seeded();
    // The first run's report breaks the schema (the executor's A7 retry case); the second is fine.
    await expect(bot(p, "coder", { leases: ["src/game/**"] })).rejects.toBeInstanceOf(
      ProviderError,
    );
    const second = await bot(p, "coder", { leases: ["src/game/**"] });
    expect(second.output).toEqual({ summary: "second 1" });
    expect(readLog().map((l) => l.run)).toEqual([0, 1]);
    // A variant without its own script falls back to the type's; with one, it wins.
    const vote = await bot(p, "critic", {
      variant: "vote",
      output: z.strictObject({ votes: z.array(z.unknown()) }),
    });
    expect(vote.output).toEqual({ votes: [] });
  });
});
