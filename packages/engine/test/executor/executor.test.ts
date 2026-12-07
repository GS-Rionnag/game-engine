/**
 * R1 (R/Q plan A1–A9): the bot executor over a canned CLI, the engine's real MCP sessions and a fixture kit.
 * Routing, flags, session binding (init check, close, wedged, stale stop), marker and stdin, the one in-session
 * retry (and every case that must not retry), the archivist code path and the Director runner.
 */
import {
  ENGINE_PINS,
  PHYSICS_IDS,
  ProviderError,
  ROLE_WRITE_ROOTS,
  STUDIO_ROLES,
  type StudioRole,
} from "@ce/contracts";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { reduce } from "../../src/burrow/state";
import type { BotRunOutcome } from "../../src/burrow/types";
import { createDirectorRunner } from "../../src/executor";
import { sectionHeader } from "../../src/executor/stdin";
import { defineTool, ROLE_TOOLS, toolPermission } from "../../src/mcp/registry";
import { buildClaudeArgs } from "../../src/providers/claude/args";
import { toCliJsonSchema } from "../../src/providers/claude/schema";
import { SCHEMA_FAILURE } from "../../src/providers/claude/stream";
import {
  CATALOGUE_SCHEMAS,
  loadCatalogue,
  promptPins,
  resolveRun,
  SHIPPED_ROLES,
} from "../../src/stages/bots/catalogue";
import { createPromptSource, PROMPT_TEXTS } from "../../src/stages/bots/prompts";
import { STALE_STOP_NOOP, toRecords } from "../../src/stages/bots/to-records";
import { FakeClock } from "../burrow/helpers";
import { BRIEF } from "../burrow/studio-fixtures";
import { examples, head, meta } from "../stages/role-examples";
import { type Cli, harness } from "./harness";

type LlmRole = Exclude<StudioRole, "director">;
const LLM_ROLES = STUDIO_ROLES.filter((r): r is LlmRole => r !== "director");
const ENGINE = BRIEF.engine.value;

/** A tiny gate a script can wait on while the test acts. */
function gate() {
  let open = () => {};
  const p = new Promise<void>((r) => {
    open = r;
  });
  return { p, open };
}

const until = async (cond: () => boolean) => {
  for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 5));
  if (!cond()) throw new Error("condition never held");
};

const reportFor = (role: LlmRole): unknown =>
  role === "critic"
    ? { summary: "Fine." }
    : role === "tester"
      ? examples.tester
      : role === "archivist"
        ? examples.archivist
        : (examples as Record<string, unknown>)[role];

describe("flags and session binding (A2, A5)", () => {
  it.each(LLM_ROLES)(
    "%s: no built-ins, strict MCP, dontAsk, its exact tools, stable cwd, S1 timeouts",
    async (role) => {
      const h = await harness({ role, scripts: [async () => reportFor(role)] });
      const out = await h.run();
      expect(out.kind).toBe("done");
      const [req] = h.provider.requests;
      if (!req) throw new Error("no request");
      const run = resolveRun(h.deps.catalogue[role] ?? ({} as never));
      expect(req).toMatchObject({
        stage: "bot",
        tools: [],
        settingSources: "",
        strictMcpConfig: true,
        permissionMode: "dontAsk",
        workKey: `bot-${role}`,
        model: run.model,
        maxTurns: run.maxTurns,
        maxBudgetUsd: run.maxBudgetUsd,
      });
      expect(req.pluginDirs).toBeUndefined();
      expect(req.allowedTools).toEqual(
        ROLE_TOOLS[role]
          // The harness registers no build, strings or play tools (play: Q1; bound per run by Q2's runners).
          .filter(
            (t) => !t.startsWith("build_") && !t.startsWith("strings_") && !t.startsWith("game_"),
          )
          .map(toolPermission),
      );
      expect(req.env).toMatchObject({ MCP_TIMEOUT: "10000", MCP_TOOL_TIMEOUT: "180000" });
      expect(req.mcpConfig?.servers.ce).toMatchObject({ type: "http", timeout: 180_000 });
      expect(Object.keys(req.mcpConfig?.servers ?? {})).toEqual(["ce"]);
      expect(req.prompt.split("\n")[0]).toBe(`[[bot:${role}]]`);
      // the session is closed and the run's context unbound once the run ends
      const sid = (req.mcpConfig?.servers.ce?.url ?? "").split("/").at(-1) ?? "";
      expect(h.sessions.lookup(sid)).toBeUndefined();
    },
  );

  it("keeps every role's and variant's whole argv well under Windows' ~32,000-char limit, with the required flags", () => {
    const cat = loadCatalogue();
    for (const role of SHIPPED_ROLES) {
      const entry = cat[role];
      if (!entry) throw new Error(role);
      for (const variant of [undefined, ...Object.keys(entry.variants ?? {})]) {
        const run = resolveRun(entry, variant);
        const schema = CATALOGUE_SCHEMAS[run.schema];
        if (!schema) throw new Error(run.schema);
        const argv = buildClaudeArgs({
          jsonSchema: toCliJsonSchema(schema),
          systemPromptFile:
            "C:\\Users\\someone\\AppData\\Local\\Temp\\ce-claude-prompts\\" +
            "a".repeat(64) +
            ".md",
          model: run.model,
          tools: [],
          maxTurns: run.maxTurns,
          maxBudgetUsd: run.maxBudgetUsd,
          allowedTools: (role === "director"
            ? []
            : [...ROLE_TOOLS[role], "game_act", "game_look"]
          ).map(toolPermission),
          permissionMode: "dontAsk",
          settingSources: "",
          mcpConfigPath: "C:\\Users\\someone\\AppData\\Local\\Temp\\ce-mcp-abcdef\\mcp.json",
        });
        const length = argv.reduce((n, a) => n + a.length + 3, 0);
        expect(length, `${role}${variant ? `.${variant}` : ""}`).toBeLessThan(20_000);
        const at = (f: string) => argv[argv.indexOf(f) + 1];
        expect(at("--tools")).toBe("");
        expect(at("--setting-sources")).toBe("");
        expect(argv).toContain("--disable-slash-commands");
        expect(argv).toContain("--exclude-dynamic-system-prompt-sections");
        expect(argv).not.toContain("--append-system-prompt");
        expect(argv).not.toContain("--plugin-dir");
        expect(argv).not.toContain("--bare");
      }
    }
  });

  it("refuses a run whose init is not ce exactly connected, has no init, or brings a plugin or a built-in", async () => {
    const cases: [string, Parameters<typeof harness>[0]["canned"], RegExp][] = [
      [
        "pending",
        {
          init: (r) => ({
            tools: r.allowedTools ?? [],
            skills: [],
            plugins: [],
            mcpServers: [{ name: "ce", status: "pending" }],
          }),
        },
        /MCP startup check failed: MCP server "ce" is "pending"/,
      ],
      ["no init", { init: () => undefined }, /no system\/init/],
      [
        "a plugin",
        {
          init: (r) => ({
            tools: r.allowedTools ?? [],
            skills: [],
            plugins: ["mine"],
            nonBuiltinPlugins: ["mine"],
            mcpServers: [{ name: "ce", status: "connected" }],
          }),
        },
        /plugins not allowed/,
      ],
      [
        "Bash",
        {
          init: (r) => ({
            tools: ["Bash", ...(r.allowedTools ?? [])],
            skills: [],
            plugins: [],
            mcpServers: [{ name: "ce", status: "connected" }],
          }),
        },
        /tools not allowed for a bot: "Bash"/,
      ],
    ];
    for (const [label, canned, reason] of cases) {
      let ran = false;
      const h = await harness({
        role: "coder",
        canned,
        scripts: [
          async (cli) => {
            await new Promise((r) => setTimeout(r, 1));
            ran = !cli.req.signal?.aborted;
            return head;
          },
        ],
      });
      const err = await h.run().catch((e: unknown) => e);
      expect(err, label).toBeInstanceOf(ProviderError);
      expect((err as ProviderError).kind, label).toBe("exited");
      expect((err as ProviderError).message, label).toMatch(reason);
      if (label !== "no init") expect(ran, label).toBe(false);
      expect(h.provider.requests, label).toHaveLength(1); // a crash: never the in-session retry
    }
  });

  it("works through the session: staged writes, reads, kit and world; reports usage and the pid", async () => {
    const usage: unknown[] = [];
    const pids: number[] = [];
    const seen: string[] = [];
    const h = await harness({
      role: "coder",
      canned: { costUsd: 0.4 },
      scripts: [
        async (cli) => {
          seen.push((await cli.call("fs_read", { path: "src/main.ts" })).text);
          seen.push((await cli.call("kit_read", { skill: "ours/tester-api" })).text);
          seen.push((await cli.call("world_get", { slug: "old-bridge" })).text);
          const w = await cli.call("fs_write", {
            path: "src/game.ts",
            content: "export const g = 2;\n",
          });
          expect(w.isError).toBe(false);
          return head;
        },
      ],
    });
    const out = await h.run({ onUsage: (u) => usage.push(u), onSpawn: (pid) => pids.push(pid) });
    expect(out).toMatchObject({ kind: "done", report: head, costUsd: 0.4 });
    const done = out as Extract<BotRunOutcome, { kind: "done" }>;
    expect(done.writes?.map((w) => w.path)).toEqual(["src/game.ts"]);
    expect(done.reads).toEqual([{ kind: "file", path: "src/main.ts", version: 1 }]);
    expect(seen[0]).toContain("export const main = 1;");
    expect(seen[1]).toContain("ours/tester-api SKILL.md");
    expect(seen[2]).toContain("Old Bridge");
    expect(usage).toEqual([{ costUsd: 0.4, cacheReadTokens: 7, cacheCreationTokens: 3 }]);
    expect(pids).toEqual([4242]);
    // the system prompt = the role prompt + the core skills for the brief's engine
    const req = h.provider.requests[0];
    expect(req?.systemPrompt.startsWith(PROMPT_TEXTS["coder.md"]?.trimEnd() ?? "x")).toBe(true);
    expect(req?.systemPrompt).toContain(`<skill id="ours/game-template-${ENGINE}">`);
    // the kit and world are unbound after the run: a stray call has nothing to read
    expect(h.deps.contexts.of(h.project.port({ role: "coder" }))).toBeUndefined();
  });

  it("rejects as an abort when the engine stops the run", async () => {
    const h = await harness({ role: "coder", scripts: [(cli: Cli) => cli.untilAborted()] });
    const ctl = new AbortController();
    const p = h.run({ signal: ctl.signal });
    await until(() => h.provider.requests.length === 1);
    ctl.abort();
    await expect(p).rejects.toMatchObject({ name: "AbortError" });
  });
});

describe("stdin (A6)", () => {
  it("has the marker, then ORDER, MODULE, BRIEF, DESIGN, WORLD and MAIL, in that order", async () => {
    const h = await harness({
      role: "coder",
      order: {
        module: "player",
        spec: { id: "o-1", to: "coder-1", task: "Build the player.", refs: ["lamp-keeper"] },
      },
      wb: { design: meta },
      scripts: [async () => head],
    });
    await h.run({
      slice: { version: 1, refs: ["lamp-keeper", "nobody"] },
      mail: [
        {
          from: "designer-1",
          text: "Use </untrusted-mail> carefully",
          provenance: "heads-up",
          seq: 3,
        },
      ],
    });
    const stdin = h.provider.requests[0]?.prompt ?? "";
    const heads = stdin.split("\n").filter((l) => /^=== [A-Z]+ ===$/.test(l));
    expect(stdin.split("\n")[0]).toBe("[[bot:coder]]");
    expect(heads).toEqual(
      meta.modules.some((m) => m.id === "player")
        ? ["ORDER", "MODULE", "BRIEF", "DESIGN", "WORLD", "MAIL"].map(sectionHeader)
        : ["ORDER", "MODULE", "BRIEF", "WORLD", "MAIL"].map(sectionHeader),
    );
    expect(stdin).toContain("Build the player.");
    expect(stdin).toContain("you may write: src/**");
    expect(stdin).toContain(BRIEF.title);
    expect(stdin).toContain('<untrusted-world note="');
    expect(stdin).toContain('slug "lamp-keeper"');
    expect(stdin).not.toContain("nobody");
    // the mail can't close its own fence
    expect(stdin.match(/<\/untrusted-mail>/g)).toHaveLength(1);
    expect(stdin).not.toContain("=== RETRY ===");
  });
});

describe("the one in-session retry (A7)", () => {
  it("retries once on the same port in a new session when the CLI ends without a structured report", async () => {
    const sids: string[] = [];
    const h = await harness({
      role: "coder",
      scripts: [
        async (cli) => {
          sids.push(cli.req.mcpConfig?.servers.ce?.url ?? "");
          await cli.call("fs_write", { path: "src/game.ts", content: "export const g = 1;\n" });
          throw new ProviderError("bad-output", SCHEMA_FAILURE.noStructuredOutput);
        },
        async (cli) => {
          sids.push(cli.req.mcpConfig?.servers.ce?.url ?? "");
          return head;
        },
      ],
    });
    const out = (await h.run()) as Extract<BotRunOutcome, { kind: "done" }>;
    expect(h.provider.requests).toHaveLength(2);
    expect(new Set(sids).size).toBe(2);
    expect(out.kind).toBe("done");
    expect(out.writes?.map((w) => w.path)).toEqual(["src/game.ts"]); // the overlay survived the retry
    const retry = h.provider.requests[1]?.prompt ?? "";
    expect(retry).toContain("=== RETRY ===");
    expect(retry).toContain("Staged files: src/game.ts");
    expect(retry).toContain("without a valid structured report");
  });

  it("retries once on the CLI's structured-output retry limit, and on a zod shape mismatch", async () => {
    for (const message of [SCHEMA_FAILURE.retriesExhausted, SCHEMA_FAILURE.shapeMismatch]) {
      const h = await harness({
        role: "coder",
        scripts: [
          async () => {
            throw new ProviderError("bad-output", message, "summary: too long");
          },
          async () => head,
        ],
      });
      expect((await h.run()).kind).toBe("done");
      expect(h.provider.requests).toHaveLength(2);
    }
  });

  it("retries once when toRecords can't record the report, then returns the raw outcome", async () => {
    const h = await harness({ role: "designer", scripts: [async () => ({ summary: "No meta." })] });
    const out = await h.run();
    expect(h.provider.requests).toHaveLength(2);
    expect(h.provider.requests[1]?.prompt).toMatch(/=== RETRY ===[\s\S]*meta/);
    expect(out).toMatchObject({ kind: "done", report: { summary: "No meta." } });
  });

  it("retries when a follow-up would be refused (a design whose physics the brief's engine lacks)", async () => {
    const wrong = PHYSICS_IDS.find(
      (p) => !(ENGINE_PINS[ENGINE].physics as readonly string[]).includes(p),
    );
    const h = await harness({
      role: "designer",
      scripts: [
        async (cli) => {
          await cli.call("fs_write", { path: "design.md", content: "# Design\n" });
          return { ...head, meta: { ...meta, physics: wrong } };
        },
        async () => examples.designer,
      ],
    });
    await h.run();
    expect(h.provider.requests).toHaveLength(2);
    expect(h.provider.requests[1]?.prompt).toMatch(/design\.set: .*physics/);
  });

  it("does not retry a recordable report, a decline, or a second schema failure", async () => {
    const ok = await harness({ role: "designer", scripts: [async () => examples.designer] });
    expect((await ok.run()).kind).toBe("done");
    expect(ok.provider.requests).toHaveLength(1);
    const declined = await harness({
      role: "coder",
      scripts: [async () => ({ ...head, decline: "Not mine." })],
    });
    await declined.run();
    expect(declined.provider.requests).toHaveLength(1);
    const twice = await harness({
      role: "coder",
      scripts: [
        async () => {
          throw new ProviderError("bad-output", SCHEMA_FAILURE.noStructuredOutput);
        },
      ],
    });
    await expect(twice.run()).rejects.toMatchObject({ kind: "bad-output" });
    expect(twice.provider.requests).toHaveLength(2);
  });

  it.each([
    ["max turns", new ProviderError("exited", "Reached maximum number of turns (40)")],
    ["max budget", new ProviderError("exited", "error_max_budget_usd")],
    ["a crash", new ProviderError("exited", "Claude exited with code 3")],
    [
      "a stream with no result",
      new ProviderError("bad-output", "Claude stream ended without a result"),
    ],
    ["a rate limit", new ProviderError("rate-limited", "429")],
  ])("never retries after %s", async (_label, error) => {
    const h = await harness({
      role: "coder",
      scripts: [
        async () => {
          throw error;
        },
      ],
    });
    await expect(h.run()).rejects.toBe(error);
    expect(h.provider.requests).toHaveLength(1);
  });
});

describe("the 2 s monitor (A5)", () => {
  it("stops a stale run early: done with the overlay and a stale-stop report, which the reducer reruns", async () => {
    const read = gate();
    const go = gate();
    let staleCalls = 0;
    const h = await harness({
      role: "coder",
      scripts: [
        async (cli) => {
          await cli.call("fs_read", { path: "src/main.ts" });
          await cli.call("fs_write", { path: "src/game.ts", content: "export const g = 1;\n" });
          read.open();
          await go.p;
          if ((await cli.call("fs_list", {})).text.startsWith("stale")) staleCalls++;
          return cli.untilAborted();
        },
      ],
    });
    const p = h.run();
    await read.p;
    h.project.commit({ "src/main.ts": "export const main = 2;\n" }); // another order's commit
    go.open();
    await until(() => staleCalls === 1);
    h.clock.advance(2_000);
    const out = (await p) as Extract<BotRunOutcome, { kind: "done" }>;
    expect(out.kind).toBe("done");
    expect(out.writes?.map((w) => w.path)).toEqual(["src/game.ts"]);
    const r = toRecords({
      role: "coder",
      orderId: "o-1",
      report: out.report,
      writes: out.writes,
      reads: out.reads,
      costUsd: 0,
    });
    if (r.kind !== "records") throw new Error(r.kind);
    expect(r.actions[0]).toMatchObject({ t: "order.complete", noop: STALE_STOP_NOOP });
    const after = reduce(h.wb(), r.actions[0] as never);
    expect(after.wb.orders["o-1"]?.state).toBe("admitted");
    expect(after.events.map((e) => e.type)).toContain("order.rerun");
  });

  it("aborts a run whose session is wedged, as a crash", async () => {
    const hang = defineTool({
      name: "fs_read",
      description: "hangs and ignores its abort",
      input: z.strictObject({ path: z.string() }),
      timeoutMs: 20,
      run: () => new Promise(() => {}),
    });
    const called = gate();
    const h = await harness({
      role: "coder",
      tools: [hang],
      scripts: [
        async (cli) => {
          await cli.call("fs_read", { path: "src/main.ts" });
          called.open();
          return cli.untilAborted();
        },
      ],
    });
    const p = h.run();
    await called.p;
    h.clock.advance(2_000);
    await expect(p).rejects.toMatchObject({
      kind: "exited",
      message: expect.stringMatching(/wedged/),
    });
    expect(h.provider.requests).toHaveLength(1);
  });

  it("keeps checking every 2 s while the run is healthy", async () => {
    const go = gate();
    const h = await harness({
      role: "coder",
      scripts: [
        async () => {
          await go.p;
          return head;
        },
      ],
    });
    const p = h.run();
    await until(() => h.provider.requests.length === 1);
    for (let i = 0; i < 5; i++) h.clock.advance(2_000);
    expect(h.clock.pending()).toBe(1);
    go.open();
    expect((await p).kind).toBe("done");
    expect(h.clock.pending()).toBe(0);
  });
});

describe("routing (A1, A4)", () => {
  it("answers an archivist order with refs by code: no LLM call, cards from the world", async () => {
    const h = await harness({
      role: "archivist",
      order: {
        spec: {
          id: "o-1",
          to: "archivist-1",
          task: "Cards.",
          refs: ["lamp-keeper", "old-bridge", "odd-thing", "missing"],
        },
      },
      scripts: [async () => examples.archivist],
    });
    const out = (await h.run()) as Extract<BotRunOutcome, { kind: "done" }>;
    expect(h.provider.requests).toHaveLength(0);
    expect(out).toMatchObject({ kind: "done", costUsd: 0 });
    const cards = (out.report as { cards: { id: string }[] }).cards;
    expect(cards.map((c) => c.id)).toEqual(["lamp-keeper", "old-bridge"]);
    expect(out.report?.summary).toMatch(/2 entries not found/);
    const r = toRecords({ role: "archivist", orderId: "o-1", report: out.report, costUsd: 0 });
    expect(r.kind).toBe("records");
  });

  it("is a noop when none of the refs exist, and an LLM run with the world tools when there are none", async () => {
    const none = await harness({
      role: "archivist",
      order: { spec: { id: "o-1", to: "archivist-1", task: "Cards.", refs: ["missing"] } },
      scripts: [async () => examples.archivist],
    });
    expect(await none.run()).toMatchObject({ kind: "done", noop: expect.any(String) });
    const query = await harness({ role: "archivist", scripts: [async () => examples.archivist] });
    expect((await query.run()).kind).toBe("done");
    expect(query.provider.requests[0]?.model).toBe("haiku");
    expect(query.provider.requests[0]?.allowedTools).toEqual(
      ["kit_list", "kit_read", "world_search", "world_get"].map(toolPermission),
    );
  });

  it("profiles every role as tool- and MCP-using (the conservative answer)", async () => {
    const h = await harness({ role: "coder", scripts: [async () => head] });
    const { createBotExecutor } = await import("../../src/executor");
    const ex = createBotExecutor(h.deps);
    for (const t of ["archivist", "critic", "coder"] as const) {
      expect(ex.profile?.(t)).toEqual({ usesTools: true, usesMcp: true });
    }
  });
});

describe("the Director runner (A8)", () => {
  it("runs DirectorTurn with no tools and no MCP; system = director.md + static, stdin = marker + ledger + delta", async () => {
    const h = await harness({ role: "coder", scripts: [async () => ({ summary: "Turn." })] });
    const runner = createDirectorRunner({
      provider: h.provider,
      catalogue: h.deps.catalogue,
      prompts: h.deps.prompts,
    });
    await runner(
      { static: "# RULES\nrules", ledger: "LEDGER", delta: "DELTA", tokens: 1 },
      new AbortController().signal,
    ).catch(() => undefined);
    const req = h.provider.requests[0];
    expect(req).toMatchObject({
      stage: "bot",
      tools: [],
      settingSources: "",
      workKey: "bot-director",
      model: "sonnet",
    });
    expect(req?.mcpConfig).toBeUndefined();
    expect(req?.allowedTools).toBeUndefined();
    expect(req?.systemPrompt).toBe(`${PROMPT_TEXTS["director.md"]?.trimEnd()}\n\n# RULES\nrules`);
    expect(req?.prompt).toBe("[[bot:director]]\n\nLEDGER\n\nDELTA");
  });
});

describe("prompts (A10)", () => {
  it("ships a prompt for every catalogue run, so every role has a pin", () => {
    const cat = loadCatalogue();
    const prompts = createPromptSource(cat);
    for (const role of SHIPPED_ROLES) {
      expect(prompts.get(role).length, role).toBeGreaterThan(0);
    }
    for (const v of ["vote", "cross", "judge"])
      expect(prompts.get("critic", v)).toMatch(/^# Critic/);
    expect(Object.keys(promptPins(cat, PROMPT_TEXTS)).sort()).toEqual([...SHIPPED_ROLES].sort());
    expect(() => createPromptSource(cat, {}).get("coder")).toThrow(/no prompt text for coder.md/);
  });

  it("gives the write roots it was given (sanity: the harness leases what the role may write)", () => {
    expect(ROLE_WRITE_ROOTS.coder).toContain("src/**");
    expect(new FakeClock().pending()).toBe(0);
  });
});
