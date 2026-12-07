/**
 * WO12.B-bundle fix: only the customer waives a fuzz win; an Inspector's ruling on an older canon report is no
 * pass; the studio fallback stops re-ordering a step that makes no progress; only the host continues past a budget
 * pause (when an origin is given); a brief `canPropose` refuses has its failing topics asked again.
 */
import { readFileSync } from "node:fs";
import {
  Brief,
  type BriefRecord,
  BuildResult,
  CardContext,
  DesignMeta,
  type DirectorTurn,
  type FindingRecord,
  QuestionRound as QuestionRoundSchema,
  type Sha256,
} from "@ce/contracts";
import { describe, expect, it, vi } from "vitest";
import {
  type BuildChecks,
  type BurrowAction,
  createChecksRunner,
  type DatasetIndex,
  FALLBACK_NO_PROGRESS,
  type FileRecord,
  FUZZ_PERSONA,
  fallbackTurn,
  type GateKeys,
  IllegalAction,
  type OrderRecord,
  reduce,
  validateTurn,
  type Workbench,
} from "../../src/burrow";
import { FakeClock, makeBot, makeConfig, makeOrder, makeWb } from "./helpers";

const canPropose = vi.hoisted(() => ({ override: undefined as undefined | (() => unknown[]) }));
vi.mock("../../src/burrow/brief-gate", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/burrow/brief-gate")>();
  return {
    ...real,
    canPropose: (wb: Workbench, b: unknown) => canPropose.override?.() ?? real.canPropose(wb, b),
  };
});

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../../../contracts/fixtures/${name}`, import.meta.url), "utf8"));
const k = (c: string): Sha256 => c.repeat(64);
const ROUNDS_FIXTURE = fixture("rounds.json") as { context: unknown; rounds: unknown[] };
const ROUNDS = ROUNDS_FIXTURE.rounds.map((r) => QuestionRoundSchema.parse(r));
CardContext.parse(ROUNDS_FIXTURE.context);
const BRIEF = Brief.parse(fixture("brief.json"));
const DESIGN = DesignMeta.parse(fixture("design-meta.json"));
const approved: BriefRecord = {
  version: 1,
  brief: BRIEF,
  status: "approved",
  by: "director",
  at: "2026-12-06T00:00:00.000Z",
};
const APPROVED_AT = Date.parse(approved.at);
const APPROVED = {
  records: [approved],
  approved: 1,
  nextVersion: 2,
  roundsAt: { 1: 2 },
  roundsAtApproval: 2,
};
const studio = (over: Partial<Workbench> = {}): Workbench =>
  makeWb({
    config: makeConfig({ studio: true, critics: "off" }),
    bots: { "director-1": makeBot({ id: "director-1", type: "director", name: "Dee" }) },
    questions: { rounds: ROUNDS },
    brief: APPROVED,
    ...over,
  });
const idx: DatasetIndex = { bySlug: new Map() };
const turnOf = (over: Partial<DirectorTurn>): DirectorTurn => ({
  assessment: { satisfied: false, progressing: true, looping: false, note: "n" },
  ...over,
});
const done = (id: string, over: Partial<OrderRecord>): OrderRecord =>
  makeOrder({ id, slot: null, state: "completed", endedAt: APPROVED_AT + 1, ...over });

describe("only the customer waives a fuzz win", () => {
  const fuzz: FindingRecord = {
    id: "f-1",
    persona: FUZZ_PERSONA,
    status: "verified",
    confirmations: 1,
    severity: "blocker",
    category: "bug",
    claim: "Random play won.",
    evidence: [{ kind: "frame", frame: 3 }],
    fixHint: "Fix the win check.",
    quip: "",
  };
  const other: FindingRecord = { ...fuzz, id: "f-2", persona: "speedrunner" };
  const wb = studio({ findings: [fuzz, other] });
  const waive = [{ findingId: "f-1", reason: "fine" }];

  it("validate rejects a Director's waiver of a fuzz finding (other findings still waivable)", () => {
    const v = validateTurn(
      turnOf({ waive: [...waive, { findingId: "f-2", reason: "ok" }] }),
      wb,
      idx,
      0,
    );
    expect(v.rejections).toEqual([
      { path: "waive[0]", reason: expect.stringMatching(/only the customer/) },
    ]);
    expect(v.accepted.waive).toEqual([{ findingId: "f-2", reason: "ok" }]);
  });

  it("the reducer refuses it unless the record's origin is host", () => {
    const a: BurrowAction = {
      t: "director.turn",
      turn: turnOf({ waive }),
      rejections: [],
      forced: false,
    };
    expect(() => reduce(wb, a)).toThrow(/only the customer waives fuzz finding f-1/);
    expect(() => reduce(wb, a, { origin: "engine" })).toThrow(IllegalAction);
    expect(reduce(wb, a, { origin: "host" }).wb.waivers).toEqual(waive);
  });
});

describe("an Inspector ruling on an older canon report is no pass", () => {
  const I = k("4");
  const build: BuildChecks = {
    buildCheck: vi.fn(),
    extractStrings: vi.fn(),
    canon: vi.fn(),
    keys: async () => ({ project: k("1"), inspector: I }),
  };
  const runner = createChecksRunner({
    dataset: { kind: "canon-v2-index" } as never,
    clock: new FakeClock(0),
    build,
  });
  const report = { errors: [], warnings: [] };
  const insp = makeOrder({
    id: "o-insp",
    botType: "inspector",
    slot: null,
    state: "completed",
    createdSeq: 5,
    report: { verdict: "pass" },
  });

  it("canon re-ran after the order was created → passed: false", async () => {
    const wb = studio({
      orders: { "o-insp": insp },
      canon: { atVersion: 0, key: k("3"), seq: 7, report },
    });
    const [gate] = await runner.afterOrder(wb, "o-insp", []);
    expect(gate).toMatchObject({
      gate: "inspector",
      passed: false,
      detail: { stale: expect.any(String) },
    });
  });

  it("canon from before the order → the pass stands", async () => {
    const wb = studio({
      orders: { "o-insp": insp },
      canon: { atVersion: 0, key: k("3"), seq: 3, report },
    });
    const [gate] = await runner.afterOrder(wb, "o-insp", []);
    expect(gate).toMatchObject({ gate: "inspector", passed: true, key: I });
  });

  it("the reducer stamps a studio canon record with its seq (an order created earlier has a lower seq)", () => {
    let wb = studio({ bots: { "inspector-1": makeBot({ id: "inspector-1", type: "inspector" }) } });
    wb = reduce(wb, {
      t: "order.create",
      order: makeOrder({
        id: "o-i",
        botId: "inspector-1",
        botType: "inspector",
        slot: null,
        reads: [],
      }),
    }).wb;
    wb = reduce(wb, { t: "canon.result", atVersion: 0, key: k("3"), report }).wb;
    expect(wb.canon?.seq).toBeGreaterThan(wb.orders["o-i"]?.createdSeq ?? Number.POSITIVE_INFINITY);
  });
});

describe("the studio fallback stops re-ordering a step without progress", () => {
  const KEYS: GateKeys = { project: k("1"), dist: k("2") };
  const file = (path: string): FileRecord => ({
    path,
    hash: k("a"),
    bytes: 1,
    version: 1,
    by: "o-x",
  });
  const allFiles = Object.fromEntries(
    [
      "src/game/main.ts",
      "src/hud/bar.ts",
      "assets/sprites/a.png",
      "src/audio/s.ts",
      "src/text/t.ts",
    ].map((p) => [p, file(p)]),
  );
  const failing = BuildResult.parse({
    mode: "test",
    key: k("1"),
    ok: false,
    diagnostics: [{ source: "tsc", severity: "error", file: "src/game/main.ts", message: "bad" }],
    counts: { errors: 1, warnings: 0 },
    truncated: false,
    durationMs: 1,
  });
  const stuckNote = (t: DirectorTurn) => {
    expect(t.orders).toBeUndefined();
    expect(t.assessment).toMatchObject({
      looping: true,
      note: expect.stringMatching(/escalating/),
    });
    expect(t.say).toMatch(/stuck/);
  };

  it(`designer: ${FALLBACK_NO_PROGRESS} completed designer orders and still no fitting design → escalate`, () => {
    const one = { "o-d1": done("o-d1", { botType: "designer" }) };
    expect(fallbackTurn(studio({ orders: one }), KEYS).orders?.[0]?.id).toMatch(/design/);
    const two = { ...one, "o-d2": done("o-d2", { botType: "designer", createdSeq: 2 }) };
    stuckNote(fallbackTurn(studio({ orders: two }), KEYS));
    // Designer orders from before the approval don't count.
    const old = {
      "o-d1": done("o-d1", { botType: "designer", endedAt: APPROVED_AT - 5 }),
      "o-d2": two["o-d2"],
    };
    expect(fallbackTurn(studio({ orders: old }), KEYS).orders).toHaveLength(1);
  });

  it("modules: a module whose orders keep completing (noop) without files is escalated, not re-ordered", () => {
    const files = Object.fromEntries(
      Object.entries(allFiles).filter(([p]) => p !== "src/hud/bar.ts"),
    );
    const noop = (id: string, seq: number) =>
      done(id, { botType: "coder", module: "hud", noop: "nothing to do", createdSeq: seq });
    const once = studio({ design: DESIGN, files, orders: { a: noop("a", 1) } });
    expect(fallbackTurn(once, KEYS).orders?.map((o) => o.module)).toEqual(["hud"]);
    const twice = studio({ design: DESIGN, files, orders: { a: noop("a", 1), b: noop("b", 2) } });
    const t = fallbackTurn(twice, KEYS);
    stuckNote(t);
    expect(t.say).toMatch(/module hud/);
  });

  it("builder: Builder orders in a row that leave the build failing → escalate; a maker's commit resets", () => {
    const b = (id: string, at: number) =>
      done(id, { botType: "builder", endedAt: APPROVED_AT + at, createdSeq: at });
    const base = { design: DESIGN, files: allFiles, build: { test: failing } };
    expect(
      fallbackTurn(studio({ ...base, orders: { b1: b("b1", 1) } }), KEYS).orders?.[0]?.id,
    ).toMatch(/fix/);
    stuckNote(fallbackTurn(studio({ ...base, orders: { b1: b("b1", 1), b2: b("b2", 2) } }), KEYS));
    const coder = done("c3", {
      botType: "coder",
      module: "game-core",
      endedAt: APPROVED_AT + 3,
      createdSeq: 3,
    });
    const reset = studio({ ...base, orders: { b1: b("b1", 1), b2: b("b2", 2), c3: coder } });
    expect(fallbackTurn(reset, KEYS).orders?.[0]?.id).toMatch(/fix/);
  });
});

describe("only the customer continues past a budget pause", () => {
  const paused = makeWb({ costUsd: 20, crew: { paused: { reason: "budget", waits: 1 } } });

  it("a studio build needs host origin (B10): engine and absent origins are refused", () => {
    const studioPaused = makeWb({
      config: makeConfig({ studio: true }),
      costUsd: 20,
      crew: { paused: { reason: "budget", waits: 1 } },
    });
    expect(() => reduce(studioPaused, { t: "crew.resume" })).toThrow(/only the customer/);
    expect(() => reduce(studioPaused, { t: "crew.resume" }, { origin: "engine" })).toThrow(
      /only the customer/,
    );
    expect(reduce(studioPaused, { t: "crew.resume" }, { origin: "host" }).wb.crew).toEqual({});
  });

  it("mystery: engine origin is refused; host and an absent origin (pre-B10 journals) continue", () => {
    expect(() => reduce(paused, { t: "crew.resume" }, { origin: "engine" })).toThrow(
      /only the customer/,
    );
    expect(reduce(paused, { t: "crew.resume" }, { origin: "host" }).wb.crew).toEqual({});
    expect(reduce(paused, { t: "crew.resume" }).wb.crew).toEqual({});
    const quota = makeWb({ crew: { paused: { reason: "quota", waits: 1 } } });
    expect(reduce(quota, { t: "crew.resume" }, { origin: "engine" }).wb.crew).toEqual({});
  });
});

describe("a brief canPropose refuses has its failing topics asked again", () => {
  it("asks a card for the topic the refusal names, instead of going quiet", () => {
    const fresh = studio({ brief: undefined });
    canPropose.override = () => [
      { code: "source-unavailable", message: "art: ai-image was not available" },
      {
        code: "mismatch",
        message: 'tone: tone is marked "user" but the answer makes it "director"',
      },
    ];
    try {
      const t = fallbackTurn(fresh);
      expect(t.brief).toBeUndefined();
      expect(t.ask?.studio).toEqual({
        questions: [expect.objectContaining({ topic: "tone" })],
        cards: ["art-source"],
      });
      canPropose.override = () => [
        { code: "unknown-slug", message: "Featured ghost were never offered" },
      ];
      expect(fallbackTurn(fresh).ask?.studio?.cards).toEqual(["featured"]);
      canPropose.override = () => [
        { code: "topic-unanswered", message: "Not answered yet: goal, length" },
      ];
      const again = fallbackTurn(fresh).ask?.studio;
      expect(again?.questions.map((q) => q.topic)).toEqual(["goal"]);
      expect(again?.cards).toEqual(["length"]);
    } finally {
      canPropose.override = undefined;
    }
  });
});
