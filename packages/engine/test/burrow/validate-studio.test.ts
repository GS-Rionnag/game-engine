/**
 * WO12.B4 — studio validation (Phase N §2.1, §2.3, §2.6, §8): the brief gate, the ask legacy/studio rule, per-role
 * preconditions, `checkWrites` at order creation and the design's fit to the approved brief.
 */
import { readFileSync } from "node:fs";
import {
  Brief,
  type BriefRecord,
  type BuildResult,
  BuildResult as BuildResultSchema,
  DesignMeta,
  type DirectorTurn,
  type OrderSpec,
  ProofResult,
  type QuestionRound,
  QuestionRound as QuestionRoundSchema,
} from "@ce/contracts";
import { describe, expect, it } from "vitest";
import {
  type BotRecord,
  type DatasetIndex,
  reduce,
  validateTurn,
  type Workbench,
} from "../../src/burrow";
import { orderGateProblem, studioAskProblems } from "../../src/burrow/brief-gate";
import { designProblems, studioOrderProblem } from "../../src/burrow/validate";
import { makeBot, makeConfig, makeOrder, makeWb } from "./helpers";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../../../contracts/fixtures/${name}`, import.meta.url), "utf8"));

const BRIEF = Brief.parse(fixture("brief.json")); // engine: phaser
const DESIGN = DesignMeta.parse(fixture("design-meta.json")); // physics: arcade
const CLEAN = BuildResultSchema.parse(fixture("build-result.json"));
const PASSED = ProofResult.parse(fixture("proof-passed.json"));
const ROUNDS = (fixture("rounds.json") as { rounds: unknown[] }).rounds.map((r) =>
  QuestionRoundSchema.parse(r),
);
const NOW = 1_000;

const failing = (...files: string[]): BuildResult => ({
  ...CLEAN,
  ok: false,
  counts: { errors: files.length, warnings: 0 },
  diagnostics: files.map((file) => ({ source: "tsc", severity: "error", file, message: "bad" })),
});

const record = (version: number, status: BriefRecord["status"]): BriefRecord => ({
  version,
  brief: BRIEF,
  status,
  by: "director",
  at: "2026-12-06T00:00:00.000Z",
});
const APPROVED: Workbench["brief"] = {
  records: [record(1, "approved")],
  approved: 1,
  nextVersion: 2,
};
const PENDING: Workbench["brief"] = {
  records: [record(1, "approved"), record(2, "proposed")],
  approved: 1,
  nextVersion: 3,
};

const ROLES = [
  "archivist",
  "designer",
  "coder",
  "artist",
  "sound",
  "scribe",
  "builder",
  "inspector",
  "tester",
  "critic",
] as const;
const crew = (): Record<string, BotRecord> =>
  Object.fromEntries(
    ROLES.map((type) => makeBot({ type, name: `The ${type}` })).map((b) => [b.id, b]),
  );

/** A studio workbench with an approved brief, the fixture design and one bot per studio role. */
const studio = (over: Partial<Workbench> = {}): Workbench =>
  makeWb({
    config: makeConfig({ studio: true }),
    bots: crew(),
    brief: APPROVED,
    design: DESIGN,
    ...over,
  });

const idx: DatasetIndex = { bySlug: new Map<string, unknown>([["owl", {}]]) };
const turn = (over: Partial<DirectorTurn> = {}): DirectorTurn => ({
  assessment: { satisfied: false, progressing: true, looping: false, note: "going" },
  ...over,
});
const order = (id: string, to: string, over: Partial<OrderSpec> = {}): OrderSpec => ({
  id,
  to,
  task: `do ${id}`,
  ...over,
});
const one = (wb: Workbench, spec: OrderSpec) =>
  validateTurn(turn({ orders: [spec] }), wb, idx, NOW);
const reasonOf = (wb: Workbench, spec: OrderSpec): string | undefined =>
  one(wb, spec).rejections[0]?.reason;

describe("the brief gate (§2.3)", () => {
  it("before the first approval only Archivist orders are accepted", () => {
    const wb = studio({ brief: undefined, design: undefined });
    const v = validateTurn(
      turn({
        orders: [order("o1", "archivist-1"), order("o2", "designer-1"), order("o3", "coder-1")],
      }),
      wb,
      idx,
      NOW,
    );
    expect(v.orders.map((o) => o.id)).toEqual(["o1"]);
    expect(v.rejections).toEqual([
      { path: "orders[1]", reason: expect.stringMatching(/no brief is approved yet/i) },
      { path: "orders[2]", reason: expect.stringMatching(/no brief is approved yet/i) },
    ]);
    expect(orderGateProblem(wb, "designer")?.code).toBe("brief-not-approved");
    expect(orderGateProblem(wb, "archivist")).toBeNull();
  });

  it("a pending revision blocks maker orders; the Archivist is excepted", () => {
    const wb = studio({ brief: PENDING });
    expect(reasonOf(wb, order("o1", "coder-1", { module: "game-core" }))).toMatch(
      /brief version 2 waits for the customer/i,
    );
    expect(reasonOf(wb, order("o1", "critic-1"))).toMatch(/brief version 2/i);
    expect(one(wb, order("o1", "archivist-1")).rejections).toEqual([]);
    expect(orderGateProblem(wb, "tester")?.code).toBe("revision-pending");
  });

  it("a brief proposed in the same turn blocks that turn's maker orders", () => {
    const v = validateTurn(
      turn({
        brief: BRIEF,
        orders: [order("o1", "coder-1", { module: "game-core" }), order("o2", "archivist-1")],
      }),
      studio({ questions: { rounds: ROUNDS } }),
      idx,
      NOW,
    );
    expect(v.accepted.brief).toEqual(BRIEF);
    expect(v.orders.map((o) => o.id)).toEqual(["o2"]);
    expect(v.rejections).toEqual([
      { path: "orders[0]", reason: expect.stringMatching(/the brief proposed this turn waits/i) },
    ]);
  });

  it("a brief proposal is checked with canPropose and rejected with its reasons", () => {
    const v = validateTurn(turn({ brief: BRIEF }), studio({ brief: undefined }), idx, NOW);
    expect(v.rejections).toEqual([
      { path: "brief", reason: expect.stringMatching(/not answered yet/i) },
    ]);
    expect(v.accepted.brief).toBeUndefined();
  });
});

describe("approved briefs open the gate", () => {
  const coder = order("o1", "coder-1", { module: "game-core" });

  it("a remix: the parent's imported approved brief", () => {
    const wb = studio({
      brief: { records: [record(4, "approved")], approved: 4, nextVersion: 5, roundsAtApproval: 0 },
      importedFrom: { worldId: "sample-world", gameId: "parent-game" },
    });
    expect(one(wb, coder).rejections).toEqual([]);
  });

  it("an approval with edits (a customer version)", () => {
    const edited: BriefRecord = {
      ...record(2, "approved"),
      by: "customer",
      editedFields: ["tone"],
    };
    const wb = studio({
      brief: {
        records: [record(1, "superseded"), edited],
        approved: 2,
        nextVersion: 3,
        editsAt: 1,
      },
    });
    expect(one(wb, coder).rejections).toEqual([]);
  });

  it("v2 approved after v1; a later v3 proposal blocks again", () => {
    const v2 = {
      records: [record(1, "superseded"), record(2, "approved")],
      approved: 2,
      nextVersion: 3,
    };
    expect(one(studio({ brief: v2 }), coder).rejections).toEqual([]);
    const v3 = { ...v2, records: [...v2.records, record(3, "proposed")], nextVersion: 4 };
    expect(reasonOf(studio({ brief: v3 }), coder)).toMatch(/brief version 3 waits/i);
  });
});

describe("the reducer enforces the gate too (engine-origin orders bypass validate)", () => {
  const create = (botType: "tester" | "coder" | "archivist", over = {}) => ({
    t: "order.create" as const,
    order: makeOrder({ id: `o-${botType}`, botType, slot: null, ...over }),
  });
  const ENGINE = { origin: "engine" as const };

  it("refuses an engine-origin tester before the first approval", () => {
    const wb = studio({ brief: undefined });
    expect(() => reduce(wb, create("tester"), ENGINE)).toThrow(/brief-not-approved/);
    expect(reduce(wb, create("archivist"), ENGINE).wb.orders["o-archivist"]).toBeDefined();
  });

  it("refuses a maker order during a pending revision", () => {
    expect(() =>
      reduce(studio({ brief: PENDING }), create("coder", { module: "game-core" }), ENGINE),
    ).toThrow(/revision-pending/);
    expect(
      reduce(studio(), create("coder", { module: "game-core" }), ENGINE).wb.orders["o-coder"],
    ).toBeDefined();
  });

  it("refuses design.set with physics outside the approved engine's pins", () => {
    const pixi = { ...BRIEF, engine: { ...BRIEF.engine, value: "pixi" as const } };
    const wb = studio({
      design: undefined,
      brief: { ...APPROVED, records: [{ ...record(1, "approved"), brief: pixi }] },
    });
    expect(() => reduce(wb, { t: "design.set", design: DESIGN })).toThrow(/design-physics/);
    expect(
      reduce(studio({ design: undefined }), { t: "design.set", design: DESIGN }).wb.design,
    ).toEqual(DESIGN);
  });

  it("mystery builds are unchanged: no gate on order.create", () => {
    const wb = makeWb();
    expect(reduce(wb, create("tester"), ENGINE).wb.orders["o-tester"]).toBeDefined();
  });
});

describe("the ask legacy/studio rule (§2.3, A1a)", () => {
  const studioAsk = { studio: { questions: [], cards: ["engine" as const] } };
  const legacyAsk = {
    questions: [{ id: "q1", text: "Who?", kind: "text" as const }],
  } as unknown as DirectorTurn["ask"];

  it("refuses a studio ask during a mystery build", () => {
    const v = validateTurn(turn({ ask: studioAsk }), makeWb(), idx, NOW);
    expect(v.rejections).toEqual([
      { path: "ask.studio", reason: expect.stringMatching(/studio build/i) },
    ]);
    expect(v.accepted.ask).toBeUndefined();
  });

  it("refuses a legacy ask during a studio build", () => {
    const v = validateTurn(turn({ ask: legacyAsk }), studio(), idx, NOW);
    expect(v.rejections).toEqual([
      { path: "ask.questions", reason: expect.stringMatching(/ask\.studio/) },
    ]);
    expect(v.accepted.ask).toBeUndefined();
  });

  it("accepts a studio ask in a studio build, without spending a legacy question card", () => {
    const wb = studio({ questionCards: { used: 99, open: false } });
    const v = validateTurn(turn({ ask: studioAsk }), wb, idx, NOW);
    expect(v.rejections).toEqual([]);
    expect(v.accepted.ask).toEqual(studioAsk);
  });

  it("refuses a studio ask while a round is open, or with a free id starting card-", () => {
    const open: QuestionRound = {
      n: 1,
      questions: [{ id: "q1", kind: "free", topic: "other", text: "Anything else?" }],
    } as QuestionRound;
    const wb = studio({ questions: { rounds: [open] } });
    expect(validateTurn(turn({ ask: studioAsk }), wb, idx, NOW).rejections[0]?.reason).toMatch(
      /still open/,
    );
    const ask = {
      questions: [{ id: "card-engine", kind: "free", topic: "other", text: "Which engine?" }],
      cards: [],
    } as unknown as NonNullable<NonNullable<DirectorTurn["ask"]>["studio"]>;
    expect(studioAskProblems(studio(), ask).map((r) => r.code)).toEqual(["card-id"]);
  });
});

describe("role preconditions (§2.6) and checkWrites at creation (§8 B3a)", () => {
  it("accepts a coder with its module: writes are the module's paths, no slot", () => {
    const v = one(studio(), order("o1", "coder-1", { module: "game-core" }));
    expect(v.rejections).toEqual([]);
    expect(v.orders[0]).toMatchObject({
      botType: "coder",
      slot: null,
      reads: [],
      writes: ["src/game/**", "src/main.ts"],
      module: "game-core",
    });
  });

  it("refuses a coder without a module", () => {
    const wb = studio();
    expect(reasonOf(wb, order("o1", "coder-1"))).toMatch(/needs a design module/);
    expect(studioOrderProblem("coder", order("o1", "coder-1"), wb)?.code).toBe("module-required");
  });

  it("refuses a maker without a design", () => {
    const wb = studio({ design: undefined });
    expect(studioOrderProblem("artist", { module: "sprites" }, wb)?.code).toBe("no-design");
  });

  it("refuses a maker with writes: []", () => {
    const wb = studio();
    const spec = order("o1", "coder-1", { module: "game-core", writes: [] });
    expect(reasonOf(wb, spec)).toMatch(/writes: \[\] names nothing/);
    expect(studioOrderProblem("coder", spec, wb)?.code).toBe("writes-empty");
  });

  it("refuses designer and builder orders that name a module", () => {
    const wb = studio({ build: { test: failing("src/game/player.ts") } });
    expect(studioOrderProblem("designer", { module: "game-core" }, wb)?.code).toBe(
      "module-not-allowed",
    );
    expect(studioOrderProblem("builder", { module: "game-core" }, wb)?.code).toBe(
      "module-not-allowed",
    );
  });

  it("the designer needs only the approved brief and writes design.md", () => {
    const v = one(studio({ design: undefined }), order("o1", "designer-1"));
    expect(v.rejections).toEqual([]);
    expect(v.orders[0]?.writes).toEqual(["design.md"]);
  });

  it("refuses the Builder without a failing test build", () => {
    const wb = studio({ build: { test: CLEAN } });
    expect(reasonOf(wb, order("o1", "builder-1"))).toMatch(/only while the test build fails/);
    expect(studioOrderProblem("builder", {}, studio())?.code).toBe("no-failing-build");
    const ok = one(
      studio({ build: { test: failing("src/game/player.ts") } }),
      order("o1", "builder-1"),
    );
    // The Builder's files follow the failing build at admission: none are pinned at creation.
    expect(ok.rejections).toEqual([]);
    expect(ok.orders[0]?.writes).toBeUndefined();
  });

  it("refuses the Inspector without captured text", () => {
    const { capturedText: _c, ...noText } = PASSED;
    const wb = studio({ proof: noText });
    expect(reasonOf(wb, order("o1", "inspector-1"))).toMatch(/captured text/);
    expect(studioOrderProblem("inspector", {}, wb)?.code).toBe("no-captured-text");
    expect(one(studio({ proof: PASSED }), order("o1", "inspector-1")).rejections).toEqual([]);
  });

  it("refuses the Tester without a clean test build", () => {
    const wb = studio({ build: { test: failing("src/a.ts") } });
    expect(reasonOf(wb, order("o1", "tester-1"))).toMatch(/clean test build/);
    expect(studioOrderProblem("tester", {}, studio())?.code).toBe("no-clean-build");
    expect(one(studio({ build: { test: CLEAN } }), order("o1", "tester-1")).rejections).toEqual([]);
  });

  it("refuses the Critic without a passed proof", () => {
    const failed = ProofResult.parse(fixture("proof-failed-control.json"));
    const wb = studio({ proof: failed });
    expect(reasonOf(wb, order("o1", "critic-1"))).toMatch(/passed proof/);
    expect(studioOrderProblem("critic", {}, studio())?.code).toBe("no-passed-proof");
    const current = { ...CLEAN, dist: { key: PASSED.key, bytes: 1 } };
    expect(
      one(studio({ proof: PASSED, build: { test: current } }), order("o1", "critic-1")).rejections,
    ).toEqual([]);
  });

  it("refuses the Critic when the passed proof ran on an older test dist", () => {
    const wb = studio({ proof: PASSED, build: { test: CLEAN } }); // CLEAN's dist key differs
    expect(reasonOf(wb, order("o1", "critic-1"))).toMatch(/ran on an older build/);
    expect(studioOrderProblem("critic", {}, studio({ proof: PASSED }))?.code).toBe(
      "no-passed-proof",
    );
  });

  it("refuses an Archivist order that names writes", () => {
    const wb = studio();
    expect(studioOrderProblem("archivist", { writes: ["src/a.ts"] }, wb)?.code).toBe(
      "writes-nothing",
    );
  });

  it("refuses mystery-only roles in a studio build, for spawns and orders", () => {
    const wb = studio({ bots: { ...crew(), "planner-1": makeBot({ type: "planner" }) } });
    const v = validateTurn(
      turn({ spawn: [{ type: "tinker", name: "Tink" }], orders: [order("o1", "planner-1")] }),
      wb,
      idx,
      NOW,
    );
    expect(v.rejections).toEqual([
      { path: "spawn[0].type", reason: "the tinker is not a studio role" },
      { path: "orders[0].to", reason: "the planner is not a studio role" },
    ]);
  });

  it("spawns studio roles in a studio build", () => {
    const v = validateTurn(
      turn({ spawn: [{ type: "designer", name: "Dee" }] }),
      studio({ bots: {} }),
      idx,
      NOW,
    );
    expect(v.rejections).toEqual([]);
    expect(v.bots.map((b) => b.id)).toEqual(["designer-1"]);
  });
});

describe("the design fits the approved brief (§5 B4, §8 N2)", () => {
  it("refuses design physics outside the engine pins", () => {
    const pixi = { ...BRIEF, engine: { ...BRIEF.engine, value: "pixi" as const } };
    const wb = studio({
      brief: { ...APPROVED, records: [{ ...record(1, "approved"), brief: pixi }] },
    });
    expect(designProblems(DESIGN, pixi)).toEqual([
      { code: "design-physics", message: expect.stringMatching(/arcade.*pixi.*none, rapier2d/) },
    ]);
    expect(reasonOf(wb, order("o1", "coder-1", { module: "game-core" }))).toMatch(
      /physics "arcade" is not available on pixi/,
    );
    expect(designProblems(DESIGN, BRIEF)).toEqual([]);
  });

  it("refuses module paths and check modules refusePath refuses", () => {
    const bad = {
      ...DESIGN,
      winCheck: { ...DESIGN.winCheck, module: "src/types.d.ts" },
      modules: DESIGN.modules.map((m, i) =>
        i === 0 ? { ...m, paths: ["src/node_modules/**", "src/main.ts"] } : m,
      ),
    };
    expect(designProblems(bad, BRIEF).map((p) => p.code)).toEqual(["design-path", "design-path"]);
  });
});

describe("mystery validation is unchanged", () => {
  it("still uses slots and refuses studio roles as not available", () => {
    const wb = makeWb({ bots: { "designer-1": makeBot({ type: "designer" }) } });
    const v = validateTurn(
      turn({ spawn: [{ type: "coder", name: "Cody" }], orders: [order("o1", "designer-1")] }),
      wb,
      idx,
      NOW,
    );
    expect(v.rejections).toEqual([
      { path: "spawn[0].type", reason: "role not available yet (coder)" },
      { path: "orders[0].to", reason: "role not available yet (designer)" },
    ]);
  });

  it("a mystery archivist order still gets its lore slot and no brief gate", () => {
    const wb = makeWb({ bots: { "archivist-1": makeBot({ type: "archivist" }) } });
    const v = one(wb, order("o1", "archivist-1"));
    expect(v.rejections).toEqual([]);
    expect(v.orders[0]).toMatchObject({ slot: "lore" });
    expect(v.orders[0]?.writes).toBeUndefined();
  });

  it("a mystery turn's brief is dropped without a rejection, as before", () => {
    const v = validateTurn(turn({ brief: BRIEF }), makeWb(), idx, NOW);
    expect(v.rejections).toEqual([]);
    expect(v.accepted.brief).toBeUndefined();
  });
});
