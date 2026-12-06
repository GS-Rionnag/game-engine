/**
 * WO12.B0: the studio types exist, fit the workbench, and change nothing yet — the reducer ignores every new action
 * (B1b/B2 wire them), and old journals replay as before.
 */
import { readFileSync } from "node:fs";
import {
  Brief,
  BriefRecord,
  BuildResult,
  DesignMeta,
  FuzzResult,
  GameJson,
  ProofResult,
  QuestionRound,
  StringsReport,
} from "@ce/contracts";
import { describe, expect, it } from "vitest";
import {
  type BotRunOutcome,
  type BurrowAction,
  type BurrowConfig,
  emptyWorkbench,
  type FileWrite,
  fold,
  type JournalOrigin,
  type JournalRecord,
  type PathLeases,
  type ReadEntry,
  reduce,
  type TesterReport,
  type Workbench,
} from "../../src/burrow";
import { makeBot, makeConfig, makeOrder, makeWb } from "./helpers";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../../../contracts/fixtures/${name}`, import.meta.url), "utf8"));

const KEY = "a".repeat(64);
const game = GameJson.parse(fixture("game.phaser.json"));
const design = DesignMeta.parse(fixture("design-meta.json"));
const build = BuildResult.parse(fixture("build-result.json"));
const proof = ProofResult.parse(fixture("proof-passed.json"));
const brief = Brief.parse(fixture("brief.json"));
const round = QuestionRound.parse((fixture("rounds.json") as { rounds: unknown[] }).rounds[0]);
const { answers: roundAnswers = [], ...askedRound } = round;
const record = BriefRecord.parse({
  version: 1,
  brief,
  status: "proposed",
  by: "director",
  at: "2026-12-06T12:00:00.000Z",
});
const strings = StringsReport.parse({ key: KEY, strings: [], truncated: false });
const fuzz = FuzzResult.parse({
  key: KEY,
  runs: 4,
  frames: 600,
  crashes: [],
  stuck: [],
  wins: [],
  passed: true,
});
const testerReport: TesterReport = {
  verdict: "won",
  reason: "Reached the goal tile with time to spare.",
  evidence: [{ kind: "route", routeId: "r-1" }],
  findings: [],
};
const writes: FileWrite[] = [
  { path: "src/game/main.ts", hash: KEY, bytes: 120 },
  { path: "src/game/old.ts", deleted: true },
];
const reads: ReadEntry[] = [
  { kind: "file", path: "design.md", version: 3 },
  { kind: "file", path: "src/game/missing.ts", version: 0 },
  { kind: "tree", glob: "src/game/**", maxVersion: 4, count: 2 },
];

/** Every action B0 adds (and the studio `answers` variant). */
const STUDIO_ACTIONS: BurrowAction[] = [
  { t: "answers", round: round.n, answers: roundAnswers },
  { t: "order.rerun", orderId: "o-1", stalePaths: ["design.md"] },
  { t: "questions.ask", round: askedRound },
  { t: "brief.propose", brief, by: "director" },
  { t: "brief.approve", version: 1 },
  {
    t: "brief.approve",
    version: 1,
    edits: { tone: { value: "Bright and brisk.", decided: "user" } },
  },
  { t: "design.set", design, orderId: "o-design" },
  { t: "game.write", game },
  { t: "build.result", result: build },
  { t: "strings.result", report: strings, capturedHash: KEY },
  { t: "proof.result", result: proof },
  { t: "fuzz.result", result: fuzz },
  { t: "tester.report", orderId: "o-1", report: testerReport },
  {
    t: "project.import",
    from: { worldId: "sample-world", gameId: "sample-runner" },
    files: [{ path: "src/game/main.ts", hash: KEY, bytes: 120 }],
    brief: { ...record, status: "approved" },
    design,
    game,
  },
  {
    t: "files.engine",
    files: [
      { path: "src/ce/index.ts", hash: KEY, bytes: 900 },
      { path: "lore/old-card.md", deleted: true },
    ],
    reason: "template",
  },
  { t: "budget.raise", hardCapUsd: 40 },
  { t: "budget.raise", maxOrders: 300, maxDirectorTurns: 200 },
];

/** A mid-build workbench: a legacy answer, an open legacy card, one running order holding its lease. */
const base = (): Workbench =>
  makeWb({
    seq: 7,
    request: { prompt: "p", answers: [{ questionId: "q1", answer: "yes" }] },
    questionCards: { used: 1, open: true },
    orders: { "o-1": makeOrder({ id: "o-1", state: "running", readVersions: { lore: 0 } }) },
    leases: { writers: { lore: "o-1" } },
  });

describe("studio actions (WO12.B0)", () => {
  it.each(STUDIO_ACTIONS.map((a, i) => [`${i}: ${a.t}`, a] as const))(
    "the reducer ignores %s until B1b/B2 wire it",
    (_name, a) => {
      const wb = base();
      const r = reduce(wb, a);
      expect(r.events).toEqual([]);
      expect(r.wb).toEqual({ ...base(), seq: 8 });
    },
  );

  it("still applies the legacy answers variant", () => {
    const r = reduce(base(), { t: "answers", answers: [{ questionId: "q1", answer: "no" }] });
    expect(r.wb.request.answers).toEqual([{ questionId: "q1", answer: "no" }]);
    expect(r.wb.questionCards.open).toBe(false);
  });

  it("order.complete ignores writes, reads and report until B1b commits them", () => {
    const plain: BurrowAction = {
      t: "order.complete",
      orderId: "o-1",
      noop: "nothing to add",
      costUsd: 0.1,
    };
    const studio: BurrowAction = {
      ...plain,
      writes,
      reads,
      report: { summary: "Wrote the main loop.", asks: ["Should the timer pause?"] },
    };
    expect(reduce(base(), studio)).toEqual(reduce(base(), plain));
  });

  it("crew.pause takes the budget reason", () => {
    const r = reduce(makeWb(), { t: "crew.pause", reason: "budget" });
    expect(r.wb.crew).toEqual({ paused: { reason: "budget", waits: 1 } });
    expect(r.events).toEqual([{ type: "crew.paused", reason: "budget" }]);
  });

  it("gate.result takes a studio gate and an input key", () => {
    const r = reduce(makeWb(), {
      t: "gate.result",
      gate: "build",
      atVersion: 1,
      passed: true,
      key: KEY,
    });
    expect(r.wb.gates.build?.passed).toBe(true);
  });
});

describe("studio records and config (WO12.B0)", () => {
  it("a new workbench leaves every studio record absent", () => {
    const wb = emptyWorkbench("b-1", "p", makeConfig());
    const studio = [
      "files",
      "questions",
      "brief",
      "design",
      "game",
      "build",
      "strings",
      "proof",
      "fuzz",
      "testerReports",
      "failuresByWork",
      "importedFrom",
    ] as const satisfies readonly (keyof Workbench)[];
    for (const k of studio) expect(Object.hasOwn(wb, k)).toBe(false);
    expect(wb.leases).toEqual({ writers: {} });
    expect(Object.hasOwn(wb.config, "studio")).toBe(false);
  });

  it("the studio records fit the workbench and survive a legacy action", () => {
    const leases: PathLeases = { held: [{ glob: "src/game/**", order: "o-2" }] };
    const wb = makeWb({
      orders: {
        "o-2": makeOrder({
          id: "o-2",
          botType: "coder",
          slot: null,
          writes: ["src/game/**"],
          module: "main-loop",
          readSet: reads,
          report: { summary: "Wrote the main loop." },
          reruns: 1,
        }),
      },
      leases: { writers: {}, ...leases },
      files: {
        "src/game/main.ts": {
          path: "src/game/main.ts",
          hash: KEY,
          bytes: 120,
          version: 1,
          by: "o-2",
        },
        "src/game/old.ts": {
          path: "src/game/old.ts",
          hash: KEY,
          bytes: 0,
          version: 2,
          by: "o-2",
          deleted: true,
        },
      },
      questions: { rounds: [round] },
      brief: { records: [{ ...record, status: "approved" }], approved: 1, nextVersion: 2 },
      design,
      game,
      build: { test: build },
      strings: { key: KEY, extracted: strings, capturedHash: KEY },
      proof,
      fuzz,
      testerReports: { "o-3": testerReport },
      failuresByWork: { "main-loop": 1 },
      importedFrom: { worldId: "sample-world", gameId: "sample-runner" },
      gates: {
        brief: { gate: "brief", atVersion: 0, passed: true },
        build: { gate: "build", atVersion: 1, passed: true, key: KEY },
        proof: { gate: "proof", atVersion: 1, passed: true, key: KEY },
        fuzz: { gate: "fuzz", atVersion: 1, passed: true, key: KEY },
      },
    });
    const next = reduce(wb, { t: "customer.message", text: "looks good" }).wb;
    const { seq: _a, pendingCustomer: _b, ...kept } = next;
    const { seq: _c, pendingCustomer: _d, ...before } = wb;
    expect(kept).toEqual(before);
    expect(next.files).toBe(wb.files);
  });

  it("config.studio and pins.cliVersions are optional and kept by build.start", () => {
    const config: BurrowConfig = {
      ...makeConfig(),
      studio: true,
      pins: {
        promptHashes: {},
        cliVersion: "2.1.0",
        cliVersions: { claude: "2.1.0", codex: "0.9.0" },
      },
    };
    const r = reduce(makeWb(), { t: "build.start", buildId: "b-s", prompt: "p", config });
    expect(r.wb.config).toEqual(config);
  });

  it("a done outcome may carry writes, reads and a report", () => {
    const outcome: BotRunOutcome = {
      kind: "done",
      writes,
      reads,
      report: { summary: "Drew the player sprite.", assets: [{ path: "assets/player.svg" }] },
      costUsd: 0.2,
    };
    expect(outcome.kind).toBe("done");
  });
});

describe("journal origin (WO12.B0)", () => {
  it("records may carry an origin tag; replay ignores it", () => {
    const plain: JournalRecord[] = [
      {
        seq: 1,
        at: 10,
        a: { t: "build.start", buildId: "b-1", prompt: "p", config: makeConfig() },
      },
      { seq: 2, at: 11, ephemeral: { type: "crew.resumed" } },
      { seq: 3, at: 12, a: { t: "customer.message", text: "hi" } },
      { seq: 4, at: 13, a: { t: "bot.spawn", bot: makeBot() } },
    ];
    const tagged: JournalRecord[] = plain.map((r) => {
      if (!("a" in r)) return r;
      const origin: JournalOrigin = r.a.t === "customer.message" ? "host" : "engine";
      return { ...r, origin };
    });
    expect(fold(tagged)).toEqual(fold(plain));
  });
});
