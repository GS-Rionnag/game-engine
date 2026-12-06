import { fileURLToPath } from "node:url";
import type { DatasetWorld, PlaytestResult } from "@ce/contracts";
import { loadDataset } from "@ce/world";
import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  type Assembled,
  type BurrowAction,
  type ChecksRunnerDeps,
  composeInspectorBrief,
  createChecksRunner,
  evaluateFinish,
  MAX_BOUNCES_PER_SLOT,
  type OrderRecord,
  reduce,
  type SlotEntry,
  validateCase,
  type Workbench,
} from "../../src/burrow";
import { indexDataset } from "../../src/checks";
import type { CanonV2Report } from "../../src/checks/canon-v2";
import { makeBot, makeOrder, makeWb } from "./helpers";

const FIXTURE = fileURLToPath(
  new URL("../../../world/test/fixtures/mini-dataset", import.meta.url),
);

let mini: DatasetWorld;
beforeAll(async () => {
  mini = (await loadDataset(FIXTURE)).world;
});

const NOW = 5_000;
const clock = { now: () => NOW };
const runner = (deps: Partial<ChecksRunnerDeps> = {}) =>
  createChecksRunner({ dataset: mini, clock, ...deps });

const entry = (value: Record<string, unknown>, version: number, by = "o-x"): SlotEntry => ({
  value,
  version,
  fieldVersions: Object.fromEntries(Object.keys(value).map((k) => [k, version])),
  by,
});

/** Applies `actions` in order with `reduce`; throws if any doesn't fit. */
const applyAll = (wb: Workbench, actions: readonly BurrowAction[]): Workbench =>
  actions.reduce((cur, a) => reduce(cur, a).wb, wb);

const of = <T extends BurrowAction["t"]>(actions: BurrowAction[], t: T) =>
  actions.filter((a): a is Extract<BurrowAction, { t: T }> => a.t === t);

// ── Fixtures ────────────────────────────────────────────────────────────────────────────────────

const CAST = [
  { id: "pip-character", role: "player" },
  { id: "moth-warden-character" },
  { id: "old-fern-character" },
];

const goodCase = (): Record<string, unknown> => ({
  cast: CAST,
  culprit: "moth-warden-character",
  motive: "guards the bridge jealously",
  clues: [
    {
      id: "c1",
      text: "Moth dust on the lantern.",
      implies: "moth-warden-character",
      foundAt: { objectId: "brass-lantern-object" },
      claims: [
        { subject: "moth-warden-character", relation: "guards", object: "old-bridge-landmark" },
      ],
    },
    { id: "c2", text: "A key by the bridge.", implies: "old-bridge-landmark" },
    {
      id: "c3",
      text: "Old Fern saw a shadow.",
      implies: "moth-warden-character",
      foundAt: { characterId: "old-fern-character" },
    },
  ],
});

const planOrder = (state: OrderRecord["state"] = "completed"): OrderRecord =>
  makeOrder({ id: "o-plan", botId: "planner-1", botType: "planner", slot: "case", state });

const scribeOrder = (id = "o-scribe"): OrderRecord =>
  makeOrder({
    id,
    botId: "scribe-1",
    botType: "scribe",
    slot: "dialogue/old-fern-character",
    state: "completed",
  });

/** A workbench where the case is locked and scribe-1 just wrote Old Fern's dialogue. */
function scribeWb(claim: { subject: string; relation: string; object: string }): Workbench {
  return makeWb({
    version: 5,
    seq: 20,
    bots: { "scribe-1": makeBot({ id: "scribe-1", type: "scribe" }) },
    orders: { "o-scribe": scribeOrder() },
    slots: {
      case: { ...entry(goodCase(), 2), locked: true },
      "dialogue/old-fern-character": entry(
        { nodes: [{ id: "n1", line: "Pip lives down by Fern Hollow.", claims: [claim] }] },
        5,
        "o-scribe",
      ),
    },
  });
}

const CONTRADICTION = {
  subject: "pip-character",
  relation: "lives_in",
  object: "fern-hollow-landmark",
};

const EMPTY: CanonV2Report = { errors: [], warnings: [] };
const STUB_BP: Assembled = { gameType: "mystery" };

// ── afterWrite: canon and bounces ───────────────────────────────────────────────────────────────

describe("afterWrite: canon v2 and automatic bounces", () => {
  it("records canon at the version; an error in a scribe's dialogue bounces verbatim + one engine order", async () => {
    const wb = scribeWb(CONTRADICTION);
    const actions = await runner().afterWrite(wb, "dialogue/old-fern-character", "o-scribe");

    const [canon] = of(actions, "canon.result");
    expect(canon?.atVersion).toBe(5);
    expect(canon?.report.errors).toHaveLength(1);
    const issue = canon?.report.errors[0];
    expect(issue?.code).toBe("contradiction");

    const bounces = of(actions, "message");
    expect(bounces).toHaveLength(1);
    expect(bounces[0]?.msg).toMatchObject({
      from: "engine",
      to: "scribe-1",
      kind: "bounce",
      orderId: "o-scribe",
    });
    expect(bounces[0]?.msg.text).toContain(issue?.message);
    expect(bounces[0]?.msg.text).toContain(issue?.issueId);

    const orders = of(actions, "order.create");
    expect(orders).toHaveLength(1);
    expect(orders[0]?.order).toMatchObject({
      origin: "engine",
      botId: "scribe-1",
      botType: "scribe",
      slot: "dialogue/old-fern-character",
      state: "queued",
      queuedAt: NOW,
    });
    expect(orders[0]?.order.spec.to).toBe("scribe-1");
    expect(orders[0]?.order.spec.task).toContain(issue?.message);
    expect(of(actions, "slot.lock")).toEqual([]);
    // the actions fit the workbench
    const after = applyAll(wb, actions);
    expect(after.orders[orders[0]?.order.id ?? ""]?.state).toBe("queued");
  });

  it("a clean write records canon with no bounce", async () => {
    const wb = scribeWb({
      subject: "pip-character",
      relation: "lives_in",
      object: "mossglen-valley-location",
    });
    const actions = await runner().afterWrite(wb, "dialogue/old-fern-character", "o-scribe");
    expect(actions.map((a) => a.t)).toEqual(["canon.result"]);
    expect(of(actions, "canon.result")[0]?.report.errors).toEqual([]);
  });

  it("only errors owned by the written slot bounce", async () => {
    const wb = scribeWb(CONTRADICTION);
    // Another slot (lore) is written; the dialogue's error is reported but not bounced again.
    const lore = makeOrder({ id: "o-lore", state: "completed" });
    const wb2: Workbench = {
      ...wb,
      version: 6,
      orders: { ...wb.orders, "o-lore": lore },
      bots: { ...wb.bots, "archivist-1": makeBot() },
      slots: { ...wb.slots, lore: entry({ cards: [{ id: "pip-character" }] }, 6, "o-lore") },
    };
    const actions = await runner().afterWrite(wb2, "lore", "o-lore");
    expect(of(actions, "canon.result")[0]?.report.errors).toHaveLength(1);
    expect(of(actions, "message")).toEqual([]);
    expect(of(actions, "order.create")).toEqual([]);
  });

  it(`after ${MAX_BOUNCES_PER_SLOT} bounces on a slot, the third escalates to the Director with no new order`, async () => {
    const base = scribeWb(CONTRADICTION);
    const prior = (seq: number, orderId: string) => ({
      seq,
      from: "engine" as const,
      to: "scribe-1",
      kind: "bounce" as const,
      text: "earlier bounce",
      orderId,
    });
    const wb: Workbench = {
      ...base,
      orders: {
        ...base.orders,
        "o-scribe-0": scribeOrder("o-scribe-0"),
        "fix-1": scribeOrder("fix-1"),
      },
      messages: [prior(10, "o-scribe-0"), prior(15, "fix-1")],
    };
    const actions = await runner().afterWrite(wb, "dialogue/old-fern-character", "o-scribe");
    expect(of(actions, "order.create")).toEqual([]);
    const msgs = of(actions, "message");
    expect(msgs).toHaveLength(1);
    expect(msgs[0]?.msg).toMatchObject({ from: "engine", to: "director", kind: "bounce" });
    expect(msgs[0]?.msg.text).toContain("dialogue/old-fern-character");
    const issue = of(actions, "canon.result")[0]?.report.errors[0];
    expect(msgs[0]?.msg.text).toContain(issue?.message);
    applyAll(wb, actions);
  });

  it("failures on the slot count toward the bounce limit", async () => {
    const base = scribeWb(CONTRADICTION);
    const wb: Workbench = { ...base, failuresBySlot: { "dialogue/old-fern-character": 2 } };
    const actions = await runner().afterWrite(wb, "dialogue/old-fern-character", "o-scribe");
    expect(of(actions, "order.create")).toEqual([]);
    expect(of(actions, "message")[0]?.msg.to).toBe("director");
  });

  it("a retired author escalates instead of bouncing", async () => {
    const base = scribeWb(CONTRADICTION);
    const wb: Workbench = {
      ...base,
      bots: { "scribe-1": makeBot({ id: "scribe-1", type: "scribe", alive: false }) },
    };
    const actions = await runner().afterWrite(wb, "dialogue/old-fern-character", "o-scribe");
    expect(of(actions, "order.create")).toEqual([]);
    expect(of(actions, "message")[0]?.msg.to).toBe("director");
  });

  it("a report write is not a content write: no checks", async () => {
    const wb = makeWb({
      version: 3,
      slots: { report: entry({ verdict: "pass" }, 3) },
      orders: { "o-insp": makeOrder({ id: "o-insp", botType: "inspector", slot: "report" }) },
    });
    expect(await runner().afterWrite(wb, "report", "o-insp")).toEqual([]);
  });

  it("does nothing once the build has ended", async () => {
    const wb = { ...scribeWb(CONTRADICTION), status: "finished" as const };
    expect(await runner().afterWrite(wb, "dialogue/old-fern-character", "o-scribe")).toEqual([]);
  });
});

// ── afterWrite: the case lock ───────────────────────────────────────────────────────────────────

describe("afterWrite: case validation and the lock", () => {
  const caseWb = (value: Record<string, unknown>): Workbench =>
    makeWb({
      version: 2,
      seq: 9,
      bots: { "planner-1": makeBot({ id: "planner-1", type: "planner" }) },
      orders: { "o-plan": planOrder() },
      slots: { case: entry(value, 2, "o-plan") },
    });

  it("a valid case with 0 canon errors is locked", async () => {
    const wb = caseWb(goodCase());
    const actions = await runner().afterWrite(wb, "case", "o-plan");
    expect(of(actions, "canon.result")[0]?.report.errors).toEqual([]);
    expect(of(actions, "slot.lock")).toEqual([
      { t: "slot.lock", slot: "case", locked: true, reason: expect.any(String) },
    ]);
    expect(of(actions, "message")).toEqual([]);
    const after = applyAll(wb, actions);
    expect(after.slots.case?.locked).toBe(true);
    expect(after.version).toBe(2);
  });

  it("a culprit outside the cast: no lock, a bounce to the planner + a follow-up order", async () => {
    const wb = caseWb({
      ...goodCase(),
      cast: CAST.filter((c) => c.id !== "moth-warden-character"),
    });
    const actions = await runner().afterWrite(wb, "case", "o-plan");
    expect(of(actions, "slot.lock")).toEqual([]);
    const [bounce] = of(actions, "message");
    expect(bounce?.msg).toMatchObject({ to: "planner-1", kind: "bounce", from: "engine" });
    expect(bounce?.msg.text).toContain('the culprit "moth-warden-character" is not in the cast');
    const orders = of(actions, "order.create");
    expect(orders).toHaveLength(1);
    expect(orders[0]?.order).toMatchObject({ origin: "engine", botId: "planner-1", slot: "case" });
    applyAll(wb, actions);
  });

  it("a playerCharacter that is not a player in the merged cast: no lock, a bounce to the planner", async () => {
    const wb = caseWb({ ...goodCase(), playerCharacter: "old-fern-character" });
    const actions = await runner().afterWrite(wb, "case", "o-plan");
    expect(of(actions, "slot.lock")).toEqual([]);
    const [bounce] = of(actions, "message");
    expect(bounce?.msg).toMatchObject({ to: "planner-1", kind: "bounce", from: "engine" });
    expect(bounce?.msg.text).toContain(
      'the player character "old-fern-character" has role none in the cast',
    );
    expect(of(actions, "order.create")).toHaveLength(1);
  });

  it("a canon error in the case's claims blocks the lock and bounces", async () => {
    const value = goodCase();
    const clues = value.clues as Record<string, unknown>[];
    value.clues = [{ ...clues[0], claims: [CONTRADICTION] }, ...clues.slice(1)];
    const actions = await runner().afterWrite(caseWb(value), "case", "o-plan");
    expect(of(actions, "slot.lock")).toEqual([]);
    const issue = of(actions, "canon.result")[0]?.report.errors[0];
    expect(of(actions, "message")[0]?.msg.text).toContain(issue?.message);
  });

  it("an already-locked case is not locked again", async () => {
    const wb = caseWb(goodCase());
    const locked: Workbench = {
      ...wb,
      slots: { case: { ...(wb.slots.case as SlotEntry), locked: true } },
    };
    const actions = await runner().afterWrite(locked, "case", "o-plan");
    expect(of(actions, "slot.lock")).toEqual([]);
  });
});

describe("validateCase", () => {
  const idx = () => indexDataset(mini);

  it("passes a good case", () => {
    expect(validateCase(goodCase(), idx())).toEqual([]);
  });

  it("lists every problem, in a fixed order", () => {
    const problems = validateCase(
      {
        cast: [{ id: "pip-character", role: "player" }, { id: "nobody-character" }],
        culprit: "pip-character",
        clues: [{ id: "c1", implies: "ghost-object", foundAt: { objectId: "moss-key-object" } }],
      },
      idx(),
    );
    expect(problems).toEqual([
      'cast member "nobody-character" is not a slug in the dataset',
      'the culprit "pip-character" is the player character',
      "the case file has 1 clue; at least 3 are needed",
      'clue "c1" references "ghost-object", which is not a slug in the dataset',
      'no clue implies the culprit "pip-character": there is no deduction path',
    ]);
  });

  it("a playerCharacter must be a cast member with role player", () => {
    const base = goodCase();
    const cast = base.cast as { id: string; role?: string }[];
    const player = cast.find((c) => c.role === "player")?.id as string;
    expect(validateCase({ ...base, playerCharacter: player }, idx())).toEqual([]);

    const suspect = cast.find((c) => c.role !== "player")?.id as string;
    expect(validateCase({ ...base, playerCharacter: suspect }, idx())).toEqual([
      `the player character "${suspect}" has role ${cast.find((c) => c.id === suspect)?.role ?? "none"} in the cast; it must have role player`,
    ]);
    expect(validateCase({ ...base, playerCharacter: "ghost-character" }, idx())).toEqual([
      'the player character "ghost-character" is not in the cast',
    ]);
  });

  it("needs a cast and a culprit", () => {
    expect(validateCase({}, idx())).toEqual([
      "the case file has no cast",
      "the case file names no culprit",
      "the case file has 0 clues; at least 3 are needed",
    ]);
  });
});

// ── afterWrite: blueprint → tester (+ playtest) ─────────────────────────────────────────────────

describe("afterWrite: blueprint assembly checks", () => {
  const bpWb = (): Workbench =>
    makeWb({
      version: 9,
      seq: 40,
      bots: { "tinker-1": makeBot({ id: "tinker-1", type: "tinker" }) },
      orders: {
        "o-tink": makeOrder({
          id: "o-tink",
          botId: "tinker-1",
          botType: "tinker",
          slot: "blueprint",
          state: "completed",
        }),
      },
      slots: { blueprint: entry({ gameType: "mystery" }, 9, "o-tink") },
    });

  it("runs the injected tester on the assembled value: gate.result tester at the current version", async () => {
    const canon = vi.fn(() => EMPTY);
    const tester = vi.fn(() => ({ ok: false, reasons: ["no unique solution"] }));
    const actions = await runner({ canon, tester, assemble: () => STUB_BP }).afterWrite(
      bpWb(),
      "blueprint",
      "o-tink",
    );
    expect(tester).toHaveBeenCalledWith(STUB_BP);
    expect(canon).toHaveBeenCalledWith(expect.anything(), { claims: [] });
    expect(of(actions, "gate.result")).toEqual([
      {
        t: "gate.result",
        gate: "tester",
        atVersion: 9,
        passed: false,
        detail: { ok: false, reasons: ["no unique solution"] },
      },
    ]);
    const after = applyAll(bpWb(), actions);
    expect(after.tester).toEqual({
      atVersion: 9,
      result: { ok: false, reasons: ["no unique solution"] },
    });
  });

  it("a passing tester runs the injected playtest", async () => {
    const result: PlaytestResult = { passed: true, failures: [] };
    const playtest = vi.fn(async () => result);
    const actions = await runner({
      canon: () => EMPTY,
      tester: () => ({ ok: true, reasons: [] }),
      assemble: () => STUB_BP,
      playtest,
    }).afterWrite(bpWb(), "blueprint", "o-tink");
    expect(playtest).toHaveBeenCalledWith(STUB_BP);
    expect(of(actions, "gate.result").map((g) => [g.gate, g.atVersion, g.passed])).toEqual([
      ["tester", 9, true],
      ["playtest", 9, true],
    ]);
  });

  it("an assembly error fails the tester gate with the error", async () => {
    const tester = vi.fn(() => ({ ok: true, reasons: [] }));
    const actions = await runner({
      canon: () => EMPTY,
      tester,
      assemble: () => ({ error: "dialogue for old-fern-character is missing" }),
    }).afterWrite(bpWb(), "blueprint", "o-tink");
    expect(tester).not.toHaveBeenCalled();
    expect(of(actions, "gate.result")).toEqual([
      {
        t: "gate.result",
        gate: "tester",
        atVersion: 9,
        passed: false,
        detail: { ok: false, reasons: ["dialogue for old-fern-character is missing"] },
      },
    ]);
  });

  it("with no tester injected nothing runs: no gate.result, not even a playtest", async () => {
    const playtest = vi.fn(async () => ({ passed: true, failures: [] }) as PlaytestResult);
    const actions = await runner({ canon: () => EMPTY, playtest }).afterWrite(
      bpWb(),
      "blueprint",
      "o-tink",
    );
    expect(of(actions, "gate.result")).toEqual([]);
    expect(playtest).not.toHaveBeenCalled();
  });

  it("by default the assembled value is the blueprint slot's value", async () => {
    const tester = vi.fn(() => ({ ok: true, reasons: [] }));
    await runner({ canon: () => EMPTY, tester }).afterWrite(bpWb(), "blueprint", "o-tink");
    expect(tester).toHaveBeenCalledWith({ gameType: "mystery" });
  });
});

// ── onFinishRefused ─────────────────────────────────────────────────────────────────────────────

describe("onFinishRefused", () => {
  const refusedWb = (over: Partial<Workbench> = {}): Workbench =>
    makeWb({
      version: 7,
      seq: 30,
      bots: { "inspector-1": makeBot({ id: "inspector-1", type: "inspector" }) },
      slots: {
        case: { ...entry(goodCase(), 2), locked: true },
        lore: entry({ cards: [{ id: "pip-character" }] }, 7),
      },
      canon: { atVersion: 7, report: EMPTY },
      ...over,
    });

  it("missing inspector → an engine-origin inspector order whose task is the composed brief", async () => {
    const wb = refusedWb();
    const verdict = evaluateFinish(wb);
    expect(verdict.ok).toBe(false);
    const missing = verdict.ok ? [] : verdict.missing;
    const actions = await runner().onFinishRefused(wb, missing);
    const orders = of(actions, "order.create");
    expect(orders).toHaveLength(1);
    expect(orders[0]?.order).toMatchObject({
      origin: "engine",
      botId: "inspector-1",
      botType: "inspector",
      slot: "report",
      state: "queued",
    });
    expect(orders[0]?.order.spec.task).toBe(composeInspectorBrief(wb));
    applyAll(wb, actions);
  });

  it("passes the Director's hint into the brief", async () => {
    const wb = refusedWb();
    const actions = await runner().onFinishRefused(wb, undefined, "check the bridge");
    expect(of(actions, "order.create")[0]?.order.spec.task).toBe(
      composeInspectorBrief(wb, "check the bridge"),
    );
  });

  it("stale canon runs first, then the inspector order follows in the same call", async () => {
    const wb = refusedWb({ canon: { atVersion: 5, report: EMPTY } });
    const actions = await runner().onFinishRefused(wb);
    expect(actions.map((a) => a.t)).toEqual(["canon.result", "order.create"]);
    expect(of(actions, "canon.result")[0]?.atVersion).toBe(7);
    const brief = composeInspectorBrief(applyAll(wb, actions.slice(0, 1)));
    expect(of(actions, "order.create")[0]?.order.spec.task).toBe(brief);
  });

  it("hires an Inspector when none is alive", async () => {
    const wb = refusedWb({ bots: {} });
    const actions = await runner().onFinishRefused(wb);
    expect(actions.map((a) => a.t)).toEqual(["bot.spawn", "order.create"]);
    expect(of(actions, "bot.spawn")[0]?.bot).toMatchObject({ id: "inspector-1", alive: true });
    applyAll(wb, actions);
  });

  it("doesn't issue a second inspector order while one is live", async () => {
    const live = makeOrder({
      id: "o-insp",
      botId: "inspector-1",
      botType: "inspector",
      slot: "report",
    });
    const actions = await runner().onFinishRefused(refusedWb({ orders: { "o-insp": live } }));
    expect(of(actions, "order.create")).toEqual([]);
  });

  it("runs the tester and playtest, then orders the critic panel", async () => {
    const wb = refusedWb({
      bots: {
        "inspector-1": makeBot({ id: "inspector-1", type: "inspector" }),
        "critic-1": makeBot({ id: "critic-1", type: "critic" }),
      },
      gates: { inspector: { gate: "inspector", atVersion: 7, passed: true } },
      slots: {
        case: { ...entry(goodCase(), 2), locked: true },
        blueprint: entry({ gameType: "mystery" }, 7),
      },
    });
    const actions = await runner({
      canon: () => EMPTY,
      tester: () => ({ ok: true, reasons: [] }),
      assemble: () => STUB_BP,
      playtest: async () => ({ passed: true, failures: [] }),
    }).onFinishRefused(wb);
    expect(actions.map((a) => (a.t === "gate.result" ? `gate:${a.gate}` : a.t))).toEqual([
      "gate:tester",
      "gate:playtest",
      "order.create",
    ]);
    expect(of(actions, "order.create")[0]?.order).toMatchObject({
      origin: "engine",
      botId: "critic-1",
      botType: "critic",
      slot: null,
    });
    applyAll(wb, actions);
  });

  it("only schedules checks for the gates in `missing`", async () => {
    const wb = refusedWb();
    const actions = await runner().onFinishRefused(wb, [
      { gate: "tester", reason: "no blueprint" },
    ]);
    expect(actions).toEqual([]);
  });
});

// ── determinism ─────────────────────────────────────────────────────────────────────────────────

describe("determinism", () => {
  it("the same workbench gives the same actions", async () => {
    const wb = scribeWb(CONTRADICTION);
    const a = await runner().afterWrite(wb, "dialogue/old-fern-character", "o-scribe");
    const b = await runner().afterWrite(
      structuredClone(wb),
      "dialogue/old-fern-character",
      "o-scribe",
    );
    expect(b).toEqual(a);
    const wb2 = makeWb({
      version: 7,
      bots: { "inspector-1": makeBot({ id: "inspector-1", type: "inspector" }) },
      slots: { lore: entry({ cards: [{ id: "pip-character" }] }, 7) },
    });
    expect(await runner().onFinishRefused(wb2)).toEqual(
      await runner().onFinishRefused(structuredClone(wb2)),
    );
  });

  it("never mutates its input", async () => {
    const wb = scribeWb(CONTRADICTION);
    const copy = structuredClone(wb);
    await runner().afterWrite(wb, "dialogue/old-fern-character", "o-scribe");
    await runner().onFinishRefused(wb);
    expect(wb).toEqual(copy);
  });
});
