/**
 * Q2 (R/Q plan C28, C30, B13): the tester and critic runners over a canned CLI that plays through the engine's real
 * MCP sessions and `game_*` tools, on the REAL game-kit runtime headless; then the play checks prove what the session
 * recorded (`testerProof`, `replayProof`, `fuzz`), and a panel outcome becomes `critics.result`.
 */
import { type CriticReport, type Finding, type ProofResult, ProviderError } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import {
  type BotRunRequest,
  createChecksRunner,
  reduce,
  type TesterReport,
  type Workbench,
} from "../../src/burrow";
import { createRunBudget } from "../../src/burrow/budgets";
import { CriticsOutcome } from "../../src/burrow/checks-runner";
import { createBotExecutor, type PlayService } from "../../src/executor";
import { createKitTools } from "../../src/mcp/tools/kit-tools";
import { createPlayTools } from "../../src/mcp/tools/play-tools";
import { createPlaySessionLog } from "../../src/play/log";
import { createPlayChecks } from "../../src/studio/play-checks";
import { FakeClock, makeConfig } from "../burrow/helpers";
import { KEYS, PROOF, TEST } from "../burrow/studio-fixtures";
import { KIT_DIST, KIT_GAME, kitPort, memoryBlobs } from "../play/kit-port";
import { type Cli, harness, type Script } from "./harness";

const REF = { worldId: KIT_DIST.worldId, gameId: KIT_DIST.gameId };
const DIST = TEST.dist.key;

const tester = (verdict: TesterReport["verdict"], reason = "Played it."): TesterReport => ({
  verdict,
  reason,
  evidence: [{ kind: "frame", frame: 10 }],
  findings: [],
});

const walk = async (cli: Cli, frames = 70) =>
  (await cli.call("game_act", { actions: ["right"], frames })).text;

async function setup(o: {
  role: "tester" | "critic";
  scripts: Script[];
  wb?: Partial<Workbench>;
  seeds?: number[];
  canned?: { costUsd?: number };
}) {
  const port = kitPort();
  const blobs = memoryBlobs();
  const log = createPlaySessionLog();
  const seeds = [...(o.seeds ?? [11, 12, 13, 14])];
  const h = await harness({
    role: o.role,
    scripts: o.scripts,
    ...(o.canned !== undefined ? { canned: o.canned } : {}),
    tools: (contexts) => [...createKitTools(contexts), ...createPlayTools(contexts)],
    wb: {
      game: KIT_GAME,
      build: { test: TEST },
      config: makeConfig({ critics: "quick" }),
      ...o.wb,
    },
  });
  const play: PlayService = {
    port,
    ref: REF,
    store: blobs,
    log,
    seed: () => seeds.shift() ?? 99,
  };
  const executor = createBotExecutor({ ...h.deps, play });
  const checks = createPlayChecks({
    port,
    ref: REF,
    wb: h.wb,
    blobs,
    sessions: log,
    fuzz: { seeds: [1], frames: 120 },
  });
  return {
    h,
    port,
    blobs,
    log,
    play,
    checks,
    run: (over: Partial<Omit<BotRunRequest, "order">> = {}) => executor.run(h.request(over)),
  };
}

describe("tester runner (C28)", () => {
  it("plays in a session the engine opened; the frozen route is proven by testerProof, never the report", async () => {
    const s = await setup({
      role: "tester",
      scripts: [
        async (cli) => {
          expect(await walk(cli)).toContain("WIN recorded as route r-1");
          return tester("won");
        },
      ],
    });
    const out = await s.run();
    expect(out).toMatchObject({ kind: "done", report: { verdict: "won" } });
    const rec = s.log.tester("o-1");
    expect(rec).toMatchObject({ orderId: "o-1", dist: DIST, seed: 11, route: { id: "r-1" } });
    // The run listed the play tools and was bound to its session.
    expect(s.h.provider.requests[0]?.allowedTools).toEqual(
      expect.arrayContaining(["mcp__ce__game_act", "mcp__ce__game_rewind"]),
    );
    expect(s.port.windows.map((w) => [w.purpose, w.closed])).toEqual([["tester", true]]);
    const proof = await s.checks.testerProof(s.h.order, tester("won"));
    expect(proof).toMatchObject({
      key: DIST,
      testerOrder: "o-1",
      verdict: "won",
      passed: true,
      guards: { engineSeed: true, foreignActions: 0, wonAtFrame0: false },
      route: { id: "r-1", seed: 11 },
    });
    expect(proof.capturedText?.entries).toBeGreaterThan(0);
    // The re-check replays the route from the blob store.
    await s.blobs.put(new TextEncoder().encode(JSON.stringify(rec?.route?.route)));
    const route = proof.route as NonNullable<ProofResult["route"]>;
    const again = await s.checks.replayProof(route, "r-1");
    expect(again).toMatchObject({ recheckOf: "r-1", passed: true });
    // A damaged route blob fails the re-check (a tester is ordered), never a throw.
    const bad = await s.checks.replayProof({ ...route, hash: "c".repeat(64) }, "r-1");
    expect(bad).toMatchObject({ recheckOf: "r-1", passed: false });
  });

  it("a claimed win without a route is stuck and unproven", async () => {
    const s = await setup({ role: "tester", scripts: [async () => tester("won")] });
    expect((await s.run()).kind).toBe("done");
    const proof = await s.checks.testerProof(s.h.order, tester("won"));
    expect(proof).toMatchObject({ verdict: "stuck", eligible: false, passed: false, key: DIST });
    expect(proof.route).toBeUndefined();
  });

  it("unwinnable needs a second, independent tester: it agrees", async () => {
    const s = await setup({
      role: "tester",
      scripts: [async () => tester("unwinnable", "The gate is walled off.")],
    });
    const out = await s.run();
    expect(s.h.provider.requests).toHaveLength(2);
    expect(out).toMatchObject({
      kind: "done",
      report: {
        verdict: "unwinnable",
        reason: "The gate is walled off. (A second, independent tester agreed.)",
      },
    });
    // Two sessions, two seeds; the second run's stdin is the same neutral one (no word of the first).
    expect(s.port.windows).toHaveLength(2);
    const [a, b] = s.h.provider.requests;
    expect(a?.prompt).toBe(b?.prompt);
  });

  it("unwinnable that the second tester wins: the second's report and route stand", async () => {
    const s = await setup({
      role: "tester",
      scripts: [
        async () => tester("unwinnable"),
        async (cli) => {
          await walk(cli);
          return tester("won", "Walked right.");
        },
      ],
    });
    const out = await s.run();
    expect(out).toMatchObject({ report: { verdict: "won", reason: "Walked right." } });
    expect(s.log.tester("o-1")).toMatchObject({ seed: 12, route: { id: "r-1" } });
    expect((await s.checks.testerProof(s.h.order, undefined)).passed).toBe(true);
  });

  it("unwinnable that the second tester doesn't confirm: stuck", async () => {
    const s = await setup({
      role: "tester",
      scripts: [async () => tester("unwinnable", "No way."), async () => tester("stuck")],
    });
    const out = await s.run();
    expect(out).toMatchObject({ report: { verdict: "stuck" } });
    expect((out as unknown as { report: { reason: string } }).report.reason).toMatch(
      /^Two testers disagreed/,
    );
  });

  it("declines without a clean test build", async () => {
    const s = await setup({
      role: "tester",
      scripts: [async () => tester("won")],
      wb: { build: undefined },
    });
    expect(await s.run()).toEqual({
      kind: "declined",
      reason: "there is no clean test build to play",
    });
  });

  it("fuzz on the current dist through the play checks", async () => {
    const s = await setup({ role: "tester", scripts: [async () => tester("won")] });
    const f = await s.checks.fuzz();
    expect(f).toMatchObject({ key: DIST, runs: 1, frames: 120, passed: true });
  });
});

const finding = (over: Partial<Finding>): Finding => ({
  severity: "major",
  category: "controls",
  claim: "Right moves the player.",
  evidence: [{ kind: "state-diff", fromFrame: 0, toFrame: 20, paths: ["sim.x"] }],
  fixHint: "None.",
  quip: "Moves.",
  ...over,
});

const PASSED = { proof: { ...PROOF, key: DIST } };

describe("critic panel (C30)", () => {
  it("declines unless the proof passed on this dist", async () => {
    const s = await setup({ role: "critic", scripts: [async () => ({ findings: [] })] });
    expect(await s.run()).toMatchObject({ kind: "declined" });
    expect(s.h.provider.requests).toHaveLength(0);
  });

  it("quick: one newcomer plays; its evidence is verified, dropped or downgraded; the outcome becomes critics.result", async () => {
    const report: CriticReport = {
      findings: [
        finding({ severity: "blocker" }),
        finding({
          claim: "The left key does nothing.",
          evidence: [{ kind: "state-diff", fromFrame: 0, toFrame: 20, paths: ["hud.coins.nope"] }],
        }),
        finding({
          claim: "A shot I never took.",
          evidence: [{ kind: "shot", shotId: "f".repeat(64) }],
        }),
      ],
    };
    const s = await setup({
      role: "critic",
      wb: PASSED,
      scripts: [
        async (cli) => {
          await walk(cli, 30);
          return report;
        },
      ],
    });
    const out = await s.run();
    if (out.kind !== "done") throw new Error(out.kind);
    const outcome = CriticsOutcome.parse(out.report);
    expect(outcome).toMatchObject({ panel: "quick", key: DIST, personas: ["newcomer"] });
    expect(outcome.findings.map((f) => [f.id, f.persona, f.status, f.severity])).toEqual([
      ["f-1", "newcomer", "verified", "blocker"],
      ["f-2", "newcomer", "unconfirmed", "minor"],
      ["f-3", "newcomer", "dropped", "major"],
    ]);
    const [req] = s.h.provider.requests;
    expect(s.h.provider.requests).toHaveLength(1);
    expect(req?.prompt).toContain("Your persona: newcomer");
    expect(req?.systemPrompt).toContain("Our persona-newcomer skill.");
    // The persona session plus one fresh window per finding; every one closed.
    expect(s.port.windows.map((w) => w.purpose)).toEqual(["critic", "critic", "critic"]);
    expect(s.port.windows.every((w) => w.closed)).toBe(true);
    // The checks runner journals it; the verified blocker holds the gate.
    const wb = reduce(s.h.wb(), {
      t: "order.complete",
      orderId: "o-1",
      report: out.report as Record<string, unknown>,
      costUsd: 0,
    }).wb;
    const acts = await createChecksRunner({
      clock: new FakeClock(),
      build: {
        buildCheck: async () => TEST,
        extractStrings: async () => ({
          key: KEYS.project as string,
          strings: [],
          truncated: false,
        }),
        canon: () => ({ errors: [], warnings: [] }),
        keys: async () => ({ ...KEYS, dist: DIST }),
      },
    }).afterOrder(wb, "o-1", []);
    expect(acts.map((a) => a.t)).toEqual(["critics.result"]);
    const after = reduce(wb, acts[0] as never).wb;
    expect(after.gates.critics).toMatchObject({ key: DIST, passed: false });
  });

  it("full: 3 personas blind in parallel → verification → vote (median) → cross on blockers → judge groups duplicates", async () => {
    const byPersona: Record<string, Finding[]> = {
      newcomer: [finding({ severity: "blocker", claim: "Jump is dead." })],
      speedrunner: [finding({ severity: "major", claim: "Jump never fires." })],
      accessibility: [
        finding({
          severity: "minor",
          category: "readability",
          claim: "The goal text is small.",
          evidence: [{ kind: "text", frame: 5, text: "Reach the gate" }],
        }),
      ],
    };
    const s = await setup({
      role: "critic",
      wb: { ...PASSED, config: makeConfig({ critics: "full" }) },
      scripts: [
        async (cli) => {
          const p = cli.req.prompt;
          if (p.startsWith("[[bot:critic:vote]]")) {
            return {
              votes: [
                { findingId: "f-1", severity: "blocker", reason: "dead control" },
                { findingId: "f-2", severity: "major", reason: "same" },
                { findingId: "f-3", severity: "nit", reason: "readable" },
              ],
            };
          }
          if (p.startsWith("[[bot:critic:cross]]")) {
            return { positions: [{ findingId: "f-1", stance: "agree", note: "Saw it too." }] };
          }
          if (p.startsWith("[[bot:critic:judge]]")) {
            return { clusters: [{ findingIds: ["f-1", "f-2"], summary: "Jump is broken." }] };
          }
          const persona = /Your persona: ([a-z-]+)/.exec(p)?.[1] ?? "";
          await walk(cli, 30);
          return { findings: byPersona[persona] ?? [] };
        },
      ],
    });
    const out = await s.run();
    if (out.kind !== "done") throw new Error(out.kind);
    const outcome = CriticsOutcome.parse(out.report);
    expect(outcome.personas).toEqual(["newcomer", "speedrunner", "accessibility"]);
    const markers = s.h.provider.requests.map((r) => r.prompt.split("\n")[0]);
    expect(markers.filter((m) => m === "[[bot:critic]]")).toHaveLength(3);
    expect(markers.filter((m) => m === "[[bot:critic:vote]]")).toHaveLength(3);
    expect(markers.filter((m) => m === "[[bot:critic:cross]]")).toHaveLength(3);
    expect(markers.filter((m) => m === "[[bot:critic:judge]]")).toHaveLength(1);
    // Vote/cross/judge run with no tools and no MCP.
    for (const r of s.h.provider.requests.filter((r) => r.prompt.startsWith("[[bot:critic:"))) {
      expect(r.tools).toEqual([]);
      expect(r.mcpConfig).toBeUndefined();
    }
    expect(
      outcome.findings.map((f) => [f.id, f.persona, f.status, f.severity, f.confirmations]),
    ).toEqual([
      ["f-1", "newcomer", "verified", "blocker", 3],
      ["f-2", "speedrunner", "dropped", "major", 1],
      ["f-3", "accessibility", "verified", "nit", 1],
    ]);
    expect(outcome.findings[1]?.droppedReason).toBe("the same problem as f-1 (judge)");
  });

  it("an aborted critic vote is charged its whole limit before the abort is rethrown (Z-fix4)", async () => {
    const ctl = new AbortController();
    const s = await setup({
      role: "critic",
      wb: { ...PASSED, config: makeConfig({ critics: "full" }) },
      canned: { costUsd: 0 },
      scripts: [
        async (cli) => {
          if (cli.req.prompt.startsWith("[[bot:critic:vote]]")) {
            ctl.abort();
            throw new ProviderError("cancelled", "Run cancelled");
          }
          await walk(cli, 30);
          return { findings: [finding({ severity: "blocker", claim: "Jump is dead." })] };
        },
      ],
    });
    const budget = createRunBudget(5);
    await expect(s.run({ budget, signal: ctl.signal })).rejects.toMatchObject({
      name: "AbortError",
    });
    // The personas reported $0; every vote that started was cut off: charged its $0.10 limit.
    const votes = s.h.provider.requests.filter((r) => r.prompt.startsWith("[[bot:critic:vote]]"));
    expect(votes.length).toBeGreaterThanOrEqual(1);
    expect(budget.spentUsd).toBeCloseTo(0.1 * votes.length, 9);
  });

  it("a quick panel whose persona never gives a valid report is retried once, then fails: never a clean review", async () => {
    const s = await setup({
      role: "critic",
      wb: PASSED,
      scripts: [async () => ({ summary: "stopped early" })],
    });
    const out = await s.run();
    expect(out).toMatchObject({ kind: "declined" });
    expect((out as { reason: string }).reason).toMatch(
      /no valid report from newcomer after a retry/,
    );
    expect(s.h.provider.requests).toHaveLength(2);
    // Nothing for the checks runner to journal: the critic gate stays open.
    expect(CriticsOutcome.safeParse((out as { report?: unknown }).report).success).toBe(false);
  });

  it("a persona that fails once and then reports: the retry's findings stand", async () => {
    const s = await setup({
      role: "critic",
      wb: PASSED,
      scripts: [
        async () => ({ summary: "stopped early" }),
        async (cli) => {
          await walk(cli, 30);
          return { findings: [finding({})] };
        },
      ],
    });
    const out = await s.run();
    if (out.kind !== "done") throw new Error(out.kind);
    const outcome = CriticsOutcome.parse(out.report);
    expect(outcome.personas).toEqual(["newcomer"]);
    expect(outcome.findings.map((f) => f.status)).toEqual(["verified"]);
    expect(s.h.provider.requests).toHaveLength(2);
  });

  it("a re-check that fails leaves the open blocker open (it is never dropped as fixed)", async () => {
    const open = {
      id: "f-3",
      persona: "newcomer",
      status: "verified" as const,
      confirmations: 1,
      severity: "blocker" as const,
      category: "controls" as const,
      claim: "Jump is dead.",
      evidence: [{ kind: "frame" as const, frame: 40 }],
      fixHint: "Read jump.",
      quip: "Dead.",
    };
    const s = await setup({
      role: "critic",
      wb: {
        ...PASSED,
        findings: [open],
        gates: { critics: { gate: "critics", atVersion: 0, passed: false, key: "9".repeat(64) } },
      },
      scripts: [async () => ({ summary: "stopped early" })],
    });
    const out = await s.run();
    expect(out.kind).toBe("declined");
    // The re-check named the finding; nothing reached a critics.result, so f-3 stays verified.
    expect(s.h.provider.requests[0]?.prompt).toContain("- f-3 (controls): Jump is dead.");
    expect(s.h.wb().findings).toEqual([open]);
  });

  it("evidence the engine could not replay (no window, twice) keeps its severity as an unverified-infra candidate", async () => {
    const { PlayWindowError } = await import("../../src/play/port");
    let fail = () => {};
    const s = await setup({
      role: "critic",
      wb: PASSED,
      scripts: [
        async (cli) => {
          await walk(cli, 30);
          fail();
          return { findings: [finding({ severity: "blocker" })] };
        },
      ],
    });
    fail = () => s.port.failOpen(new PlayWindowError("crashed", "pool gone"), 2);
    const out = await s.run();
    if (out.kind !== "done") throw new Error(out.kind);
    const [f] = CriticsOutcome.parse(out.report).findings;
    expect(f).toMatchObject({ status: "candidate", severity: "blocker", confirmations: 0 });
    expect(f?.droppedReason).toMatch(/^unverified-infra/);
    // It holds the gate (not a pass) and is re-checked.
    const wb = reduce(s.h.wb(), {
      t: "critics.result",
      key: DIST,
      panel: "quick",
      findings: CriticsOutcome.parse(out.report).findings,
      personas: ["newcomer"],
    }).wb;
    expect(wb.gates.critics?.passed).toBe(false);
  });
});
