import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  BoundedJson,
  boundedJson,
  CE_TEST_GLOBAL,
  type CeTestV1,
  CHECKPOINT_EVERY,
  Checkpoint,
  EntityBox,
  FuzzResult,
  fuzzPasses,
  GameEvent,
  HASH_COVERS,
  InputEvent,
  ProofResult,
  proofPasses,
  RESERVED_GAME_EVENTS,
  Route,
  Snapshot,
  StateHash,
  StepResult,
  TESTER_LIMITS,
  TesterVerdict,
  TextBox,
  TextEntry,
} from "../src/tester-api";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), "utf8"));

const H16 = "0123456789abcdef";
const SHA = "a".repeat(64);
const KIB = 1024;

const passedProof = {
  key: SHA,
  testerOrder: "tester-1",
  verdict: "won",
  eligible: true,
  route: { id: "r-1", hash: "b".repeat(64), seed: 42, endFrame: 300, events: 4 },
  replay: {
    won: true,
    endFrame: 300,
    finalHash: H16,
    checkpointsMatched: 6,
    checkpointsTotal: 6,
  },
  control: { won: false },
  guards: { wonAtFrame0: false, inputEvents: 4, foreignActions: 0, engineSeed: true },
  capturedText: { hash: "c".repeat(64), entries: 3 },
  passed: true,
};
type ProofInput = typeof passedProof;

/** A proof edited by `edit`, with `passed` recomputed so the refine accepts it. */
function proofWith(edit: (p: ProofInput) => void): ProofResult {
  const p = structuredClone(passedProof) as ProofInput;
  edit(p);
  const parsed = ProofResult.safeParse({ ...p, passed: false });
  const parsedTrue = ProofResult.safeParse({ ...p, passed: true });
  const ok = parsed.success ? parsed : parsedTrue;
  if (!ok.success) throw new Error(`edited proof is invalid: ${ok.error.message}`);
  return ok.data;
}

const route = {
  v: 1,
  seed: 7,
  endFrame: 130,
  won: true,
  events: [
    { f: 0, a: "right", d: true },
    { f: 10, a: "jump", d: true },
    { f: 10, a: "right", d: false },
    { f: 11, a: "jump", d: false },
  ],
  checkpoints: [
    { f: 0, h: H16 },
    { f: 60, h: H16 },
    { f: 120, h: H16 },
  ],
};

/** `depth` nested arrays around `leaf`. */
function nested(depth: number, leaf: unknown = 0): unknown {
  let v: unknown = leaf;
  for (let i = 0; i < depth; i++) v = [v];
  return v;
}

describe("tester api constants", () => {
  it("exports the checkpoint interval, global name and hash coverage", () => {
    expect(CHECKPOINT_EVERY).toBe(60);
    expect(CE_TEST_GLOBAL).toBe("__CE_TEST__");
    expect(HASH_COVERS.length).toBeGreaterThanOrEqual(6);
    expect(HASH_COVERS.join(" ")).toMatch(/RNG/);
    expect(HASH_COVERS.join(" ")).toMatch(/input queue/);
    expect(RESERVED_GAME_EVENTS).toContain("win");
    expect(TESTER_LIMITS.stepMax).toBe(600);
    expect(TESTER_LIMITS.holdFramesMax).toBe(240);
    expect(TESTER_LIMITS.holdActionsMax).toBe(8);
  });

  it("types the interface templates implement", () => {
    const shape: Pick<CeTestV1, "version"> = { version: 1 };
    expect(shape.version).toBe(1);
  });
});

describe("fixtures", () => {
  it("parses the route fixture", () => {
    expect(Route.safeParse(fixture("route.json")).success).toBe(true);
  });
  it("parses the passed proof fixture", () => {
    const r = ProofResult.safeParse(fixture("proof-passed.json"));
    expect(r.success).toBe(true);
    expect(r.data?.passed).toBe(true);
  });
  it("parses the failed-control proof fixture", () => {
    const r = ProofResult.safeParse(fixture("proof-failed-control.json"));
    expect(r.success).toBe(true);
    expect(r.data?.passed).toBe(false);
    expect(r.data?.control?.won).toBe(true);
  });
});

describe("ProofResult.passed", () => {
  it("passes the baseline", () => {
    expect(ProofResult.safeParse(passedProof).success).toBe(true);
    expect(proofPasses(ProofResult.parse(passedProof))).toBe(true);
  });

  const guards: [string, (p: ProofInput) => void][] = [
    ["control won", (p) => (p.control.won = true)],
    ["no control replay", (p) => Reflect.deleteProperty(p, "control")],
    ["won at frame 0", (p) => (p.guards.wonAtFrame0 = true)],
    ["zero input events", (p) => (p.guards.inputEvents = 0)],
    ["foreign actions", (p) => (p.guards.foreignActions = 1)],
    ["seed not the engine's", (p) => (p.guards.engineSeed = false)],
    [
      "checkpoint mismatch",
      (p) => Object.assign(p.replay, { checkpointsMatched: 3, mismatchAt: 180 }),
    ],
    ["replay did not win", (p) => (p.replay.won = false)],
    ["no replay", (p) => Reflect.deleteProperty(p, "replay")],
    ["not eligible", (p) => (p.eligible = false)],
    ["verdict unwinnable", (p) => (p.verdict = "unwinnable")],
    ["verdict stuck", (p) => (p.verdict = "stuck")],
  ];
  for (const [name, edit] of guards) {
    it(`fails when ${name}`, () => {
      const p = proofWith(edit);
      expect(p.passed).toBe(false);
      expect(proofPasses(p)).toBe(false);
      // Claiming a pass anyway is refused.
      expect(ProofResult.safeParse({ ...p, passed: true }).success).toBe(false);
    });
  }

  it("rejects a failed claim on a passing proof", () => {
    expect(ProofResult.safeParse({ ...passedProof, passed: false }).success).toBe(false);
  });

  it("keeps the replay's checkpoint counts consistent", () => {
    const replay = (r: Record<string, unknown>) =>
      ProofResult.safeParse({
        ...passedProof,
        passed: false,
        replay: { ...passedProof.replay, ...r },
      }).success;
    expect(replay({ checkpointsMatched: 7 })).toBe(false); // matched > total
    expect(replay({ checkpointsMatched: 3 })).toBe(false); // mismatch without mismatchAt
    expect(replay({ checkpointsMatched: 3, mismatchAt: 181 })).toBe(false); // not a checkpoint frame
    expect(replay({ mismatchAt: 180 })).toBe(false); // all matched, yet a mismatch frame
    expect(replay({ checkpointsMatched: 3, mismatchAt: 180 })).toBe(true);
  });

  it("bounds ids and hashes", () => {
    const bad = (p: Record<string, unknown>) =>
      ProofResult.safeParse({ ...passedProof, ...p }).success;
    expect(bad({ key: "A".repeat(64) })).toBe(false);
    expect(bad({ testerOrder: "Bad Order" })).toBe(false);
    expect(bad({ recheckOf: "r-x" })).toBe(false);
    expect(bad({ recheckOf: "r-12" })).toBe(true);
    expect(bad({ extra: 1 })).toBe(false);
    expect(bad({ guards: { ...passedProof.guards, inputEvents: -1 } })).toBe(false);
  });
});

describe("FuzzResult", () => {
  const fuzz = { key: SHA, runs: 8, frames: 3600, crashes: [], stuck: [], wins: [], passed: true };

  it("passes with no crashes and no stuck runs", () => {
    expect(FuzzResult.safeParse(fuzz).success).toBe(true);
  });
  it("does not fail on a win (a win is a finding)", () => {
    const r = FuzzResult.safeParse({ ...fuzz, wins: [{ seed: 3, frame: 900 }] });
    expect(r.success).toBe(true);
    expect(r.data && fuzzPasses(r.data)).toBe(true);
  });
  it("fails on a crash or a stuck run", () => {
    const crash = { ...fuzz, crashes: [{ seed: 1, frame: 5, message: "TypeError: x" }] };
    expect(FuzzResult.safeParse(crash).success).toBe(false);
    expect(FuzzResult.safeParse({ ...crash, passed: false }).success).toBe(true);
    const stuck = { ...fuzz, passed: false, stuck: [{ seed: 1, frame: 5, reason: "no progress" }] };
    expect(FuzzResult.safeParse(stuck).success).toBe(true);
    expect(FuzzResult.safeParse({ ...fuzz, passed: false }).success).toBe(false);
  });
  it("bounds lists and frames", () => {
    const many = Array.from({ length: 21 }, (_, i) => ({ seed: i, frame: 1 }));
    expect(FuzzResult.safeParse({ ...fuzz, wins: many }).success).toBe(false);
    expect(
      FuzzResult.safeParse({
        ...fuzz,
        passed: false,
        crashes: [{ seed: 1, frame: 1, message: "x".repeat(301) }],
      }).success,
    ).toBe(false);
    expect(FuzzResult.safeParse({ ...fuzz, wins: [{ seed: 1, frame: 3601 }] }).success).toBe(false);
    expect(FuzzResult.safeParse({ ...fuzz, runs: 0 }).success).toBe(false);
    expect(FuzzResult.safeParse({ ...fuzz, wins: [{ seed: -1, frame: 1 }] }).success).toBe(false);
  });
});

describe("Route", () => {
  it("parses a sorted route", () => {
    expect(Route.safeParse(route).success).toBe(true);
  });
  it("refuses unsorted events but keeps same-frame order", () => {
    const events = [route.events[1], route.events[0]];
    expect(Route.safeParse({ ...route, events }).success).toBe(false);
  });
  it("refuses an event past the end frame", () => {
    expect(Route.safeParse({ ...route, endFrame: 10 }).success).toBe(false);
    expect(Route.safeParse({ ...route, endFrame: 11, checkpoints: [] }).success).toBe(true);
  });
  it("refuses bad checkpoints", () => {
    const cp = (checkpoints: unknown[]) => Route.safeParse({ ...route, checkpoints }).success;
    expect(cp([{ f: 30, h: H16 }])).toBe(false); // not a multiple of 60
    expect(
      cp([
        { f: 60, h: H16 },
        { f: 0, h: H16 },
      ]),
    ).toBe(false); // unsorted
    expect(
      cp([
        { f: 60, h: H16 },
        { f: 60, h: H16 },
      ]),
    ).toBe(false); // duplicate
    expect(cp([{ f: 180, h: H16 }])).toBe(false); // past endFrame
    expect(cp([{ f: 60, h: "XYZ" }])).toBe(false);
  });
  it("refuses bad actions and versions", () => {
    const events = [{ f: 0, a: "Jump", d: true }];
    expect(Route.safeParse({ ...route, events }).success).toBe(false);
    expect(Route.safeParse({ ...route, v: 2 }).success).toBe(false);
    expect(Route.safeParse({ ...route, seed: 2 ** 32 }).success).toBe(false);
    expect(Route.safeParse({ ...route, endFrame: 1_000_001 }).success).toBe(false);
  });
  it("caps events and checkpoints at 20000", () => {
    const at = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ f: i, a: "jump", d: i % 2 === 0 }));
    expect(Route.safeParse({ ...route, endFrame: 20_000, events: at(20_000) }).success).toBe(true);
    expect(Route.safeParse({ ...route, endFrame: 20_001, events: at(20_001) }).success).toBe(false);
  });
});

describe("InputEvent, Checkpoint, StateHash", () => {
  it("bounds fields", () => {
    expect(InputEvent.safeParse({ f: 0, a: "jump", d: true }).success).toBe(true);
    expect(InputEvent.safeParse({ f: 1.5, a: "jump", d: true }).success).toBe(false);
    expect(InputEvent.safeParse({ f: 0, a: "jump", d: 1 }).success).toBe(false);
    expect(Checkpoint.safeParse({ f: 120, h: "f".repeat(64) }).success).toBe(true);
    expect(Checkpoint.safeParse({ f: 120, h: "f".repeat(65) }).success).toBe(false);
    expect(StateHash.safeParse("f".repeat(15)).success).toBe(false);
  });
});

describe("Snapshot", () => {
  const snap = {
    v: 1,
    frame: 120,
    seed: 7,
    held: ["right"],
    won: false,
    lost: false,
    hud: { score: 10, lives: 3, level: "1-1", paused: false },
    player: { id: "player", type: "player", x: 10, y: 20, w: 16, h: 24, vx: 1, grounded: true },
    timers: [{ id: "spikes", nextChangeFrame: 180 }],
    sim: { enemies: [{ x: 1 }] },
  };
  it("parses a snapshot", () => {
    expect(Snapshot.safeParse(snap).success).toBe(true);
  });
  it("bounds the hud, timers and sim", () => {
    const hud = Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`k${i}`, i]));
    expect(Snapshot.safeParse({ ...snap, hud }).success).toBe(false);
    expect(Snapshot.safeParse({ ...snap, hud: { s: "x".repeat(81) } }).success).toBe(false);
    expect(Snapshot.safeParse({ ...snap, hud: { s: { nested: 1 } } }).success).toBe(false);
    expect(Snapshot.safeParse({ ...snap, hud: { s: Number.NaN } }).success).toBe(false);
    const timers = Array.from({ length: 33 }, (_, i) => ({ id: `t${i}`, nextChangeFrame: 1 }));
    expect(Snapshot.safeParse({ ...snap, timers }).success).toBe(false);
    expect(Snapshot.safeParse({ ...snap, sim: "x".repeat(64 * KIB) }).success).toBe(false);
    expect(Snapshot.safeParse({ ...snap, sim: "x".repeat(64 * KIB - 2) }).success).toBe(true);
    expect(Snapshot.safeParse({ ...snap, player: { ...snap.player, extra: 1 } }).success).toBe(
      false,
    );
  });
});

describe("EntityBox, GameEvent, StepResult, text", () => {
  it("bounds entity boxes", () => {
    const box = { id: "e1", type: "enemy", x: 0, y: 0, w: 1, h: 1 };
    expect(EntityBox.safeParse(box).success).toBe(true);
    expect(EntityBox.safeParse({ ...box, z: 2, d: 1, vx: -3, vy: 0.5 }).success).toBe(true);
    expect(EntityBox.safeParse({ ...box, w: -1 }).success).toBe(false);
    expect(EntityBox.safeParse({ ...box, x: Number.POSITIVE_INFINITY }).success).toBe(false);
    expect(EntityBox.safeParse({ ...box, id: "x".repeat(41) }).success).toBe(false);
    expect(EntityBox.safeParse({ ...box, grounded: true }).success).toBe(false);
  });

  it("bounds game events", () => {
    expect(GameEvent.safeParse({ f: 3, type: "pickup", data: { item: "key" } }).success).toBe(true);
    expect(GameEvent.safeParse({ f: 3, type: "boss.phase-2" }).success).toBe(true);
    expect(GameEvent.safeParse({ f: 3, type: "Win" }).success).toBe(false);
    expect(GameEvent.safeParse({ f: 3, type: "a".repeat(33) }).success).toBe(false);
    expect(GameEvent.safeParse({ f: 3, type: "x", data: "y".repeat(2 * KIB) }).success).toBe(false);
  });

  it("bounds step results", () => {
    const ev = { f: 5, type: "jump" };
    expect(StepResult.safeParse({ from: 0, to: 10, events: [ev] }).success).toBe(true);
    expect(StepResult.safeParse({ from: 10, to: 5, events: [] }).success).toBe(false);
    expect(StepResult.safeParse({ from: 0, to: 601, events: [] }).success).toBe(false);
    expect(StepResult.safeParse({ from: 0, to: 4, events: [ev] }).success).toBe(false);
    const many = Array.from({ length: 201 }, () => ev);
    expect(StepResult.safeParse({ from: 0, to: 10, events: many }).success).toBe(false);
  });

  it("bounds text entries and boxes", () => {
    const box = { x: 0, y: 0, w: 10, h: 10, text: "", clipped: false };
    expect(TextBox.safeParse(box).success).toBe(true);
    expect(TextBox.safeParse({ ...box, text: "x".repeat(501) }).success).toBe(false);
    const entry = { f: 3, until: 9, text: "Hello", source: "canvas", box };
    expect(TextEntry.safeParse(entry).success).toBe(true);
    expect(TextEntry.safeParse({ ...entry, text: "" }).success).toBe(false);
    expect(TextEntry.safeParse({ ...entry, until: 2 }).success).toBe(false);
    expect(TextEntry.safeParse({ ...entry, source: "svg" }).success).toBe(false);
    expect(TesterVerdict.options).toEqual(["won", "unwinnable", "stuck"]);
  });
});

describe("BoundedJson", () => {
  it("accepts JSON values up to the cap", () => {
    const j = boundedJson(10);
    expect(j.safeParse("12345678").success).toBe(true); // 10 bytes with quotes
    expect(j.safeParse("123456789").success).toBe(false);
    expect(j.safeParse(null).success).toBe(true);
    expect(j.safeParse({ a: [1, true, null] }).success).toBe(false); // {"a":[1,true,null]} is 20 bytes
    expect(boundedJson(20).safeParse({ a: [1, true, null] }).success).toBe(true);
  });

  it("counts serialised UTF-8 bytes, escapes included", () => {
    const j = boundedJson(4);
    expect(j.safeParse("é").success).toBe(true); // "é" = 4 bytes
    expect(j.safeParse("😀").success).toBe(false); // 6 bytes
    expect(j.safeParse("\n").success).toBe(true); // "\n" = 4
    expect(j.safeParse("\u0001").success).toBe(false); // "\u0001" = 8
    const exact = { k: ["é", "\u0001", 1.5, -0, 1e21, "😀", "\ud800", '"\\'], n: null, o: {} };
    const bytes = Buffer.byteLength(JSON.stringify(exact), "utf8");
    expect(boundedJson(bytes).safeParse(exact).success).toBe(true);
    expect(boundedJson(bytes - 1).safeParse(exact).success).toBe(false);
  });

  it("caps depth at 32", () => {
    expect(BoundedJson.safeParse(nested(32)).success).toBe(true);
    expect(BoundedJson.safeParse(nested(33)).success).toBe(false);
  });

  it("rejects non-JSON values", () => {
    // biome-ignore lint/suspicious/noSparseArray: a hole is the input under test
    const sparse = [1, , 3];
    for (const v of [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      undefined,
      () => 1,
      Symbol("s"),
      10n,
      new Date(0),
      new Map(),
      { a: undefined },
      { a: () => 1 },
      sparse,
      { [Symbol("k")]: 1 },
    ]) {
      expect(BoundedJson.safeParse(v).success).toBe(false);
    }
  });

  it("rejects cycles and shared-reference blow-ups without throwing", () => {
    const a: unknown[] = [];
    a.push(a);
    expect(BoundedJson.safeParse(a).success).toBe(false);
    let wide: unknown = 1;
    for (let i = 0; i < 30; i++) wide = [wide, wide]; // 2^30 leaves if walked naively
    expect(BoundedJson.safeParse(wide).success).toBe(false);
  });

  it("does not throw on hostile getters or proxies", () => {
    const getter = Object.defineProperty({}, "x", {
      enumerable: true,
      get() {
        throw new Error("boom");
      },
    });
    const proxy = new Proxy(
      {},
      {
        ownKeys() {
          throw new Error("boom");
        },
      },
    );
    expect(BoundedJson.safeParse(getter).success).toBe(false);
    expect(BoundedJson.safeParse(proxy).success).toBe(false);
  });
});

describe("hostile input", () => {
  const schemas = {
    InputEvent,
    Route,
    Checkpoint,
    Snapshot,
    EntityBox,
    GameEvent,
    StepResult,
    TextEntry,
    TextBox,
    ProofResult,
    FuzzResult,
    BoundedJson,
  };
  const deep = nested(100_000);
  const deepObj = (() => {
    let v: unknown = 0;
    for (let i = 0; i < 100_000; i++) v = { events: v, sim: v };
    return v;
  })();
  const inputs: unknown[] = [
    null,
    undefined,
    0,
    "x",
    [],
    [1, 2],
    {},
    deep,
    deepObj,
    { ...route, events: deep },
    { ...route, events: [null, 1, "x"] },
    { ...route, checkpoints: deep },
    { ...passedProof, replay: null, control: [] },
    { ...passedProof, guards: deep },
    { v: 1, frame: 0, seed: 0, held: [], won: false, lost: false, hud: {}, timers: [], sim: deep },
  ];
  for (const [name, schema] of Object.entries(schemas)) {
    it(`${name} never throws`, () => {
      for (const input of inputs) {
        expect(() => schema.safeParse(input)).not.toThrow();
      }
    });
  }
});
