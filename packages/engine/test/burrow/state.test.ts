import type { DirectorTurn } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import {
  type BurrowAction,
  type EventBody,
  emptyWorkbench,
  fold,
  IllegalAction,
  IllegalTransition,
  type JournalRecord,
  LeaseHeld,
  type OrderRecord,
  type Patch,
  reduce,
  type Workbench,
} from "../../src/burrow";
import { makeBot, makeConfig, makeOrder, makeWb } from "./helpers";

/** Recursively freezes `x` so any mutation by the code under test throws. */
function deepFreeze<T>(x: T): T {
  if (x !== null && typeof x === "object" && !Object.isFrozen(x)) {
    Object.freeze(x);
    for (const v of Object.values(x as Record<string, unknown>)) deepFreeze(v);
  }
  return x;
}

/** Reduces `actions` in order (inputs frozen first); returns the final workbench and every event. */
function run(wb: Workbench, ...actions: BurrowAction[]): { wb: Workbench; events: EventBody[] } {
  const events: EventBody[] = [];
  let cur = wb;
  for (const a of actions) {
    const r = reduce(deepFreeze(cur), deepFreeze(a));
    events.push(...r.events);
    cur = r.wb;
  }
  return { wb: cur, events };
}

const types = (events: EventBody[]) => events.map((e) => e.type);

const lorePatch = (...ids: string[]): Patch => ({
  slot: "lore",
  ops: [{ op: "append", field: "cards", items: ids.map((id) => ({ id })) }],
});

const turn = (t: Partial<DirectorTurn> = {}): DirectorTurn => ({
  assessment: { satisfied: false, progressing: true, looping: false, note: "ok" },
  ...t,
});

/** A workbench holding one order `o` (any state); its lease is held when it is in flight. */
function withOrder(o: OrderRecord, wb: Partial<Workbench> = {}): Workbench {
  const held = ["admitted", "running", "input-required"].includes(o.state) && o.slot !== null;
  return makeWb({
    orders: { [o.id]: o },
    leases: { writers: held && o.slot ? { [o.slot]: o.id } : {} },
    ...wb,
  });
}

const running = (o: Partial<OrderRecord> = {}) =>
  makeOrder({ state: "running", attempt: 1, readVersions: { lore: 0 }, ...o });

describe("reduce: seq and build.start", () => {
  it("build.start gives a fresh workbench and build.started", () => {
    const config = makeConfig({ crew: "small" });
    const dirty = makeWb({ version: 7, seq: 40, costUsd: 3 });
    const r = reduce(deepFreeze(dirty), { t: "build.start", buildId: "b1", prompt: "p", config });
    expect(r.wb).toStrictEqual({ ...emptyWorkbench("b1", "p", config), seq: 1 });
    expect(r.events).toEqual([{ type: "build.started", prompt: "p" }]);
  });

  it("increments seq by one per action, or takes the journal's seq", () => {
    const wb = makeWb({ seq: 3 });
    expect(reduce(wb, { t: "customer.message", text: "hi" }).wb.seq).toBe(4);
    expect(reduce(wb, { t: "customer.message", text: "hi" }, { seq: 9 }).wb.seq).toBe(9);
    expect(() => reduce(wb, { t: "customer.message", text: "hi" }, { seq: 3 })).toThrow(
      IllegalAction,
    );
  });

  it("is deterministic: the same input gives deep-equal output", () => {
    const wb = withOrder(running());
    const a: BurrowAction = {
      t: "order.complete",
      orderId: "o-1",
      patch: lorePatch("x"),
      costUsd: 0.1,
    };
    expect(reduce(wb, a, { at: 5 })).toStrictEqual(reduce(wb, a, { at: 5 }));
  });
});

describe("reduce: order.create and the duplicate-work guard", () => {
  it("queues a new order, stamps createdSeq and counts the bot's orders", () => {
    const wb = makeWb({ seq: 10, bots: { "archivist-1": makeBot() } });
    const { wb: next, events } = run(wb, {
      t: "order.create",
      order: makeOrder({ createdSeq: 2 }),
    });
    expect(next.orders["o-1"]).toMatchObject({ state: "queued", createdSeq: 11 });
    expect(next.orders["o-1"]?.attachedTo).toBeUndefined();
    expect(next.bots["archivist-1"]?.ordersIssued).toBe(1);
    expect(events).toEqual([
      { type: "order.queued", orderId: "o-1", botId: "archivist-1", slot: "lore" },
    ]);
  });

  it("attaches a second order on a live slot: it stays queued with attachedTo", () => {
    const { wb } = run(
      makeWb(),
      { t: "order.create", order: makeOrder({ id: "o-a" }) },
      { t: "order.create", order: makeOrder({ id: "o-b" }) },
    );
    expect(wb.orders["o-b"]).toMatchObject({ state: "queued", attachedTo: "o-a" });
    expect(() => reduce(wb, { t: "order.admit", orderId: "o-b" })).toThrow(IllegalAction);
  });

  it("escalates after 2 failures on the slot: the order fails at once with a reason", () => {
    const wb = makeWb({ failuresBySlot: { lore: 2 } });
    const { wb: next, events } = run(wb, { t: "order.create", order: makeOrder() });
    expect(next.orders["o-1"]?.state).toBe("failed");
    expect(next.orders["o-1"]?.reason).toMatch(/escalat/);
    expect(next.leases.writers).toEqual({});
    expect(next.failuresBySlot).toEqual({ lore: 2 });
    expect(types(events)).toEqual(["order.queued", "order.failed"]);
  });

  it("refuses a duplicate id or a non-queued order", () => {
    const wb = withOrder(makeOrder());
    expect(() => reduce(wb, { t: "order.create", order: makeOrder() })).toThrow(IllegalAction);
    expect(() =>
      reduce(makeWb(), { t: "order.create", order: makeOrder({ state: "running" }) }),
    ).toThrow(IllegalAction);
  });
});

describe("reduce: leases", () => {
  it("overlapping slots never run together: a second admit on a held slot throws", () => {
    const wb = makeWb({
      orders: { "o-a": makeOrder({ id: "o-a" }), "o-b": makeOrder({ id: "o-b" }) },
    });
    const { wb: admitted, events } = run(wb, { t: "order.admit", orderId: "o-a" });
    expect(admitted.leases.writers).toEqual({ lore: "o-a" });
    expect(events).toEqual([{ type: "order.admitted", orderId: "o-a" }]);
    expect(() => reduce(admitted, { t: "order.admit", orderId: "o-b" })).toThrow(LeaseHeld);
  });

  it("re-resolves the read set on admit (slots created since the order was queued)", () => {
    const o = makeOrder({ id: "o-t", botType: "tinker", slot: "blueprint", reads: [] });
    const slot = { value: {}, version: 1, fieldVersions: {}, by: "x" as const };
    const wb = withOrder(o, { slots: { case: slot, "dialogue/owl": slot } });
    const { wb: next } = run(wb, { t: "order.admit", orderId: "o-t" });
    expect(next.orders["o-t"]?.reads).toEqual(["case", "dialogue/owl"]);
  });

  it.each([
    ["interrupted", "order.interrupted", 0],
    ["failed", "order.failed", 1],
    ["canceled", "order.canceled", 0],
    ["rejected", "order.rejected", 1],
  ] as const)("order.end %s releases the lease (bounces: %s)", (to, event, bounces) => {
    const { wb, events } = run(withOrder(running()), {
      t: "order.end",
      orderId: "o-1",
      to,
      reason: "why",
    });
    expect(wb.orders["o-1"]?.state).toBe(to);
    expect(wb.leases.writers).toEqual({});
    expect(types(events)).toEqual([event]);
    expect(wb.failuresBySlot.lore ?? 0).toBe(bounces);
  });

  it("releases on a stall/kill of an admitted order too", () => {
    const o = makeOrder({ state: "admitted" });
    const { wb } = run(withOrder(o), { t: "order.end", orderId: "o-1", to: "interrupted" });
    expect(wb.leases.writers).toEqual({});
  });

  it("keeps the lease on input-required and resumes from it", () => {
    const { wb, events } = run(withOrder(running()), {
      t: "order.end",
      orderId: "o-1",
      to: "input-required",
      reason: "which era?",
    });
    expect(wb.orders["o-1"]?.state).toBe("input-required");
    expect(wb.leases.writers).toEqual({ lore: "o-1" });
    expect(events).toEqual([]);
    const resumed = run(wb, {
      t: "order.start",
      orderId: "o-1",
      attempt: 1,
      readVersions: { lore: 0 },
    });
    expect(resumed.wb.orders["o-1"]?.state).toBe("running");
  });

  it("releases the lease on completion", () => {
    const { wb } = run(withOrder(running()), {
      t: "order.complete",
      orderId: "o-1",
      noop: "nothing to add",
      costUsd: 0,
    });
    expect(wb.leases.writers).toEqual({});
  });
});

describe("reduce: order.start / wait / retry / requeue", () => {
  const admitted = () => withOrder(makeOrder({ state: "admitted" }));

  it("starts: running, attempt, read versions, startedAt", () => {
    const { wb, events } = run(admitted(), {
      t: "order.start",
      orderId: "o-1",
      attempt: 1,
      readVersions: { lore: 0 },
    });
    expect(wb.orders["o-1"]).toMatchObject({
      state: "running",
      attempt: 1,
      readVersions: { lore: 0 },
    });
    expect(events).toEqual([{ type: "order.started", orderId: "o-1", attempt: 1 }]);
    const at = reduce(
      admitted(),
      {
        t: "order.start",
        orderId: "o-1",
        attempt: 1,
        readVersions: { lore: 0 },
      },
      { at: 123 },
    );
    expect(at.wb.orders["o-1"]?.startedAt).toBe(123);
  });

  it("refuses read versions without the order's own write slot, or attempt 0", () => {
    expect(() =>
      reduce(admitted(), { t: "order.start", orderId: "o-1", attempt: 1, readVersions: {} }),
    ).toThrow(IllegalAction);
    expect(() =>
      reduce(admitted(), {
        t: "order.start",
        orderId: "o-1",
        attempt: 0,
        readVersions: { lore: 0 },
      }),
    ).toThrow(IllegalAction);
  });

  it("order.wait sets the reason once (queued orders announce it)", () => {
    const wb = withOrder(makeOrder());
    const { wb: next, events } = run(
      wb,
      { t: "order.wait", orderId: "o-1", reason: "memory" },
      { t: "order.wait", orderId: "o-1", reason: "memory" },
    );
    expect(next.orders["o-1"]?.waitReason).toBe("memory");
    expect(events).toEqual([
      {
        type: "order.queued",
        orderId: "o-1",
        botId: "archivist-1",
        slot: "lore",
        waitReason: "memory",
      },
    ]);
  });

  it("retry goes back to admitted, keeps the lease, bumps the attempt", () => {
    const { wb, events } = run(withOrder(running()), {
      t: "order.retry",
      orderId: "o-1",
      kind: "watchdog",
      delayMs: 10_000,
    });
    expect(wb.orders["o-1"]).toMatchObject({ state: "admitted", attempt: 2 });
    expect(wb.leases.writers).toEqual({ lore: "o-1" });
    expect(events).toEqual([
      { type: "order.stalled", orderId: "o-1", attempt: 1 },
      { type: "order.retrying", orderId: "o-1", kind: "watchdog", delayMs: 10_000 },
    ]);
  });

  it("requeue: interrupted → queued, forgetting what the dead run read", () => {
    const o = makeOrder({ state: "interrupted", readVersions: { lore: 0 }, endedAt: 9 });
    const { wb, events } = run(withOrder(o), { t: "order.requeue", orderId: "o-1" });
    expect(wb.orders["o-1"]?.state).toBe("queued");
    expect(wb.orders["o-1"]?.readVersions).toBeUndefined();
    expect(wb.orders["o-1"]?.endedAt).toBeUndefined();
    expect(types(events)).toEqual(["order.queued"]);
    expect(() => reduce(withOrder(running()), { t: "order.requeue", orderId: "o-1" })).toThrow(
      IllegalTransition,
    );
  });

  it("throws on an unknown order or an illegal transition", () => {
    expect(() => reduce(makeWb(), { t: "order.admit", orderId: "nope" })).toThrow(IllegalAction);
    expect(() =>
      reduce(withOrder(makeOrder()), {
        t: "order.complete",
        orderId: "o-1",
        noop: "x",
        costUsd: 0,
      }),
    ).toThrow(IllegalTransition);
  });
});

describe("reduce: order.complete", () => {
  it("applies the patch, bumps the version, adds the cost, emits versioned + completed", () => {
    const { wb, events } = run(withOrder(running()), {
      t: "order.complete",
      orderId: "o-1",
      patch: lorePatch("c1"),
      costUsd: 0.25,
      memoKey: "m1",
    });
    expect(wb.version).toBe(1);
    expect(wb.slots.lore?.value).toEqual({ cards: [{ id: "c1" }] });
    expect(wb.orders["o-1"]).toMatchObject({ state: "completed", costUsd: 0.25, memoKey: "m1" });
    expect(wb.orders["o-1"]?.stale).toBeUndefined();
    expect(wb.costUsd).toBe(0.25);
    expect(events).toEqual([
      { type: "workbench.versioned", version: 1, slot: "lore" },
      { type: "order.completed", orderId: "o-1", version: 1 },
    ]);
  });

  it("a noop completion changes no slot and says why", () => {
    const { wb, events } = run(withOrder(running()), {
      t: "order.complete",
      orderId: "o-1",
      noop: "already covered",
      costUsd: 0,
    });
    expect(wb.version).toBe(0);
    expect(wb.slots).toEqual({});
    expect(wb.orders["o-1"]?.noop).toBe("already covered");
    expect(events).toEqual([
      { type: "order.completed", orderId: "o-1", version: 0, noop: "already covered" },
    ]);
  });

  it("an empty completion without noop fails and applies nothing", () => {
    const before = withOrder(running());
    const { wb, events } = run(before, {
      t: "order.complete",
      orderId: "o-1",
      patch: { slot: "lore", ops: [] },
      costUsd: 0.1,
    });
    expect(wb.orders["o-1"]?.state).toBe("failed");
    expect(wb.slots).toEqual(before.slots);
    expect(wb.version).toBe(0);
    expect(wb.failuresBySlot).toEqual({ lore: 1 });
    expect(wb.costUsd).toBe(0.1);
    expect(wb.leases.writers).toEqual({});
    expect(types(events)).toEqual(["order.failed"]);
  });

  it("a conflicting patch fails, applies nothing and counts a bounce", () => {
    const caseSlot = {
      value: { culprit: "moth" },
      version: 2,
      fieldVersions: { culprit: 2 },
      by: "o-0",
    };
    const o = running({
      id: "o-p",
      botType: "planner",
      botId: "planner-1",
      slot: "case",
      readVersions: { case: 1 },
    });
    const before = withOrder(o, { version: 2, slots: { case: caseSlot } });
    const { wb, events } = run(before, {
      t: "order.complete",
      orderId: "o-p",
      patch: { slot: "case", ops: [{ op: "set", field: "culprit", value: "owl" }] },
      costUsd: 0,
    });
    expect(wb.slots).toStrictEqual(before.slots);
    expect(wb.version).toBe(2);
    expect(wb.appliedWrites).toBe(0);
    expect(wb.orders["o-p"]?.state).toBe("failed");
    expect(wb.orders["o-p"]?.reason).toMatch(/culprit/);
    expect(wb.failuresBySlot).toEqual({ case: 1 });
    expect(types(events)).toEqual(["order.failed"]);
  });

  it("a killed run applies nothing", () => {
    const before = withOrder(running());
    const { wb } = run(before, { t: "order.end", orderId: "o-1", to: "interrupted" });
    expect(wb.slots).toStrictEqual(before.slots);
    expect(wb.version).toBe(0);
    expect(() =>
      reduce(wb, { t: "order.complete", orderId: "o-1", patch: lorePatch("x"), costUsd: 0 }),
    ).toThrow(IllegalTransition);
  });

  it("stale on input change: A reads lore v1, B writes lore, A completes → applied + stale", () => {
    const lore = {
      value: { cards: [{ id: "c1" }] },
      version: 1,
      fieldVersions: { cards: 1 },
      by: "o-0",
    };
    const a = running({
      id: "o-a",
      botType: "planner",
      botId: "planner-1",
      slot: "case",
      reads: ["lore"],
      readVersions: { lore: 1, case: 0 },
    });
    const b = running({ id: "o-b", readVersions: { lore: 1 } });
    const wb = makeWb({
      version: 1,
      slots: { lore },
      orders: { "o-a": a, "o-b": b },
      leases: { writers: { case: "o-a", lore: "o-b" } },
    });
    const afterB = run(wb, {
      t: "order.complete",
      orderId: "o-b",
      patch: lorePatch("c2"),
      costUsd: 0,
    });
    expect(afterB.wb.orders["o-a"]?.stale).toBe(true);
    expect(afterB.events).toContainEqual({ type: "order.stale", orderId: "o-a", version: 2 });

    const afterA = run(afterB.wb, {
      t: "order.complete",
      orderId: "o-a",
      patch: { slot: "case", ops: [{ op: "set", field: "culprit", value: "owl" }] },
      costUsd: 0,
    });
    expect(afterA.wb.orders["o-a"]).toMatchObject({ state: "completed", stale: true });
    expect(afterA.wb.slots.case?.value).toEqual({ culprit: "owl" });
    expect(afterA.wb.version).toBe(3);
  });

  it("flags stale at completion when nothing flagged it earlier", () => {
    const lore = { value: {}, version: 4, fieldVersions: {}, by: "o-0" };
    const a = running({
      id: "o-a",
      botType: "planner",
      botId: "planner-1",
      slot: "case",
      reads: ["lore"],
      readVersions: { lore: 1, case: 0 },
    });
    const { wb, events } = run(withOrder(a, { version: 4, slots: { lore } }), {
      t: "order.complete",
      orderId: "o-a",
      patch: { slot: "case", ops: [{ op: "set", field: "culprit", value: "owl" }] },
      costUsd: 0,
    });
    expect(wb.orders["o-a"]?.stale).toBe(true);
    expect(types(events)).toEqual(["workbench.versioned", "order.completed", "order.stale"]);
  });
});

describe("reduce: customer chat, director turns, question cards", () => {
  it("a customer message during in-flight orders cancels nothing", () => {
    const wb = makeWb({
      orders: { "o-1": running(), "o-2": makeOrder({ id: "o-2", slot: "case" }) },
      leases: { writers: { lore: "o-1" } },
    });
    const { wb: next, events } = run(wb, { t: "customer.message", text: "make it spookier" });
    expect(next.orders).toStrictEqual(wb.orders);
    expect(next.leases).toStrictEqual(wb.leases);
    expect(next.pendingCustomer).toEqual(["make it spookier"]);
    expect(events).toEqual([{ type: "customer.message", text: "make it spookier" }]);
  });

  it("a message while a card is open is queued, not taken as the answer", () => {
    const questions = [
      { id: "q1", question: "Era?", options: ["old", "new"], default: "old" },
    ] as unknown as NonNullable<DirectorTurn["ask"]>["questions"];
    const { wb: asked, events } = run(makeWb(), {
      t: "director.turn",
      turn: turn({ ask: { questions } }),
      rejections: [],
      forced: false,
    });
    expect(asked.questionCards).toEqual({ used: 1, open: true });
    expect(events).toEqual([{ type: "build.awaiting-answers", questions }]);

    const { wb: msg } = run(asked, { t: "customer.message", text: "new, please" });
    expect(msg.questionCards.open).toBe(true);
    expect(msg.request.answers).toEqual([]);
    expect(msg.pendingCustomer).toEqual(["new, please"]);

    const { wb: answered } = run(
      msg,
      { t: "answers", answers: [{ questionId: "q1", answer: "old" }] },
      { t: "answers", answers: [{ questionId: "q1", answer: "new" }] },
    );
    expect(answered.questionCards).toEqual({ used: 1, open: false });
    expect(answered.request.answers).toEqual([{ questionId: "q1", answer: "new" }]);
  });

  it("a studio ask (no legacy questions) opens no legacy card and emits nothing (A1a guard)", () => {
    const { wb: next, events } = run(makeWb(), {
      t: "director.turn",
      turn: turn({ ask: { studio: { questions: [], cards: ["engine"] } } }),
      rejections: [],
      forced: false,
    });
    expect(next.questionCards).toEqual(makeWb().questionCards);
    expect(events.filter((e) => e.type === "build.awaiting-answers")).toEqual([]);
  });

  it("director.turn records the turn and applies cancels, retires, mutes, waivers, say", () => {
    const wb = makeWb({
      seq: 5,
      appliedWrites: 3,
      pendingCustomer: ["hello"],
      bots: { "scribe-1": makeBot({ id: "scribe-1", type: "scribe" }) },
      orders: { "o-1": running() },
      leases: { writers: { lore: "o-1" } },
    });
    const rejections = [{ path: "orders[0]", reason: "no such bot" }];
    const { wb: next, events } = run(wb, {
      t: "director.turn",
      turn: turn({
        say: "On it.",
        cancel: ["o-1"],
        retire: ["scribe-1"],
        mute: [{ bot: "scribe-1" }],
        waive: [{ findingId: "f1", reason: "fine as is" }],
      }),
      rejections,
      forced: true,
      consumedCustomer: 1,
    });
    expect(next.turns).toEqual([
      { n: 1, seq: 6, forced: true, appliedWritesBefore: 3, rejections },
    ]);
    expect(next.orders["o-1"]?.state).toBe("canceled");
    expect(next.leases.writers).toEqual({});
    expect(next.bots["scribe-1"]?.alive).toBe(false);
    expect(next.mutes).toEqual([{ bot: "scribe-1" }]);
    expect(next.waivers).toEqual([{ findingId: "f1", reason: "fine as is" }]);
    expect(next.pendingCustomer).toEqual([]);
    expect(events).toEqual([
      { type: "director.said", text: "On it." },
      { type: "order.canceled", orderId: "o-1" },
      { type: "bot.retired", botId: "scribe-1" },
    ]);
  });

  describe("director.turn consumedCustomer", () => {
    const base = (consumedCustomer?: number): BurrowAction => ({
      t: "director.turn",
      turn: turn({}),
      rejections: [],
      forced: false,
      ...(consumedCustomer === undefined ? {} : { consumedCustomer }),
    });

    it("clears exactly the messages the turn's summary held", () => {
      const wb = makeWb({ pendingCustomer: ["A", "B"] });
      expect(run(wb, base(2)).wb.pendingCustomer).toEqual([]);
      expect(run(wb, base(1)).wb.pendingCustomer).toEqual(["B"]);
    });

    it("keeps a message that arrives while the turn is running", () => {
      const { wb: next } = run(
        makeWb({ pendingCustomer: ["A"] }),
        // the turn's summary was built with A (consumed 1); C lands before its result is reduced
        { t: "customer.message", text: "C" },
        base(1),
      );
      expect(next.pendingCustomer).toEqual(["C"]);
    });

    it("an absent field clears nothing", () => {
      const wb = makeWb({ pendingCustomer: ["A", "B"] });
      expect(run(wb, base()).wb.pendingCustomer).toEqual(["A", "B"]);
    });

    it("fold replays the same pending messages as the live reducer", () => {
      const actions: BurrowAction[] = [
        { t: "build.start", buildId: "b-x", prompt: "p", config: makeConfig() },
        { t: "customer.message", text: "A" },
        { t: "customer.message", text: "B" },
        { t: "customer.message", text: "C" },
        base(2),
      ];
      const records = deepFreeze(actions.map((a, i) => ({ seq: i + 1, at: 1000 + i, a })));
      let live: Workbench | undefined;
      for (const r of records) live = reduce(live ?? makeWb(), r.a, r).wb;
      const folded = fold(records);
      expect(folded).toStrictEqual(live);
      expect(folded.pendingCustomer).toEqual(["C"]);
    });
  });

  it("bot.spawn / bot.retire", () => {
    const bot = makeBot({ id: "scribe-2", type: "scribe", lead: true, variant: 1, name: "Quill" });
    const { wb, events } = run(
      makeWb(),
      { t: "bot.spawn", bot },
      { t: "bot.retire", botId: "scribe-2", reason: "idle" },
    );
    expect(wb.bots["scribe-2"]).toEqual({ ...bot, alive: false });
    expect(events).toEqual([
      {
        type: "bot.spawned",
        botId: "scribe-2",
        botType: "scribe",
        name: "Quill",
        lead: true,
        variant: 1,
      },
      { type: "bot.retired", botId: "scribe-2", reason: "idle" },
    ]);
    expect(() => reduce(wb, { t: "bot.spawn", bot })).toThrow(IllegalAction);
    expect(() => reduce(wb, { t: "bot.retire", botId: "scribe-2" })).toThrow(IllegalAction);
  });
});

describe("reduce: gates, canon, messages, crew, build end", () => {
  it("stores gate and canon results at their version (no version bump)", () => {
    const report = {
      errors: [
        {
          issueId: "i1",
          severity: "error" as const,
          code: "unknown-slug" as never,
          message: "no such slug",
          slugs: [],
          path: "x",
        },
      ],
      warnings: [],
    };
    const { wb, events } = run(
      makeWb({ version: 4 }),
      { t: "gate.result", gate: "inspector", atVersion: 4, passed: true },
      {
        t: "gate.result",
        gate: "tester",
        atVersion: 4,
        passed: false,
        detail: { ok: false, reasons: ["no win"] },
      },
      { t: "canon.result", atVersion: 4, report },
    );
    expect(wb.version).toBe(4);
    expect(wb.gates.inspector).toEqual({ gate: "inspector", atVersion: 4, passed: true });
    expect(wb.tester).toEqual({ atVersion: 4, result: { ok: false, reasons: ["no win"] } });
    expect(wb.canon).toEqual({ atVersion: 4, report });
    expect(events).toContainEqual({
      type: "lore.check",
      version: 4,
      passed: false,
      errors: 1,
      warnings: 0,
      issues: [{ issueId: "i1", severity: "error", code: "unknown-slug", message: "no such slug" }],
    });
    expect(types(events)).toEqual(["test.result", "lore.check"]);
  });

  it("appends messages with the action's seq", () => {
    const msg = {
      from: "engine" as const,
      to: "scribe-1",
      kind: "bounce" as const,
      text: "fix it",
    };
    const { wb, events } = run(makeWb({ seq: 7 }), { t: "message", msg });
    expect(wb.messages).toEqual([{ ...msg, seq: 8 }]);
    expect(events).toEqual([{ type: "message.sent", ...msg }]);
  });

  it("crew.pause / crew.resume", () => {
    const { wb, events } = run(makeWb(), { t: "crew.pause", reason: "quota", resumesAt: 99 });
    expect(wb.crew).toEqual({ paused: { reason: "quota", resumesAt: 99, waits: 1 } });
    const resumed = run(wb, { t: "crew.resume" });
    expect(resumed.wb.crew).toEqual({});
    expect([...events, ...resumed.events]).toEqual([
      { type: "crew.paused", reason: "quota", resumesAt: 99 },
      { type: "crew.resumed" },
    ]);
    expect(() => reduce(resumed.wb, { t: "crew.resume" })).toThrow(IllegalAction);
  });

  it("build.finish / build.fail set the status once", () => {
    const done = run(makeWb(), { t: "build.finish", title: "T", pitch: "P" });
    expect(done.wb.status).toBe("finished");
    expect(() => reduce(done.wb, { t: "build.fail", reason: "x" })).toThrow(IllegalAction);
    const failed = run(makeWb(), { t: "build.fail", reason: "timeout" });
    expect(failed.wb.status).toBe("failed");
    expect(failed.events).toEqual([{ type: "build.failed", reason: "timeout" }]);
    const other = run(makeWb(), { t: "build.fail", reason: "stalled: 3 turns" });
    expect(other.events).toEqual([
      { type: "build.failed", reason: "exited", detail: "stalled: 3 turns" },
    ]);
  });
});

describe("reduce: slot.lock (engine-only)", () => {
  const caseEntry = (locked?: boolean) => ({
    value: { culprit: "pip" },
    version: 3,
    fieldVersions: { culprit: 3 },
    by: "o-plan",
    ...(locked ? { locked: true } : {}),
  });

  it("locking doesn't bump the version or emit workbench.versioned", () => {
    const wb = makeWb({ version: 3, slots: { case: caseEntry() } });
    const r = run(wb, { t: "slot.lock", slot: "case", locked: true, reason: "validated" });
    expect(r.wb.version).toBe(3);
    expect(r.wb.slots.case).toEqual(caseEntry(true));
    expect(r.events).toEqual([]);
  });

  it("unlocking bumps the version, stamps the slot and marks readers stale", () => {
    const reader = makeOrder({
      id: "o-scribe",
      botId: "scribe-1",
      botType: "scribe",
      slot: "dialogue/pip",
      reads: ["lore", "case", "board"],
      state: "running",
      attempt: 1,
      readVersions: { case: 3, "dialogue/pip": 0 },
    });
    const queued = makeOrder({ id: "o-q", botType: "scribe", slot: "dialogue/owl" });
    const wb = makeWb({
      version: 3,
      slots: { case: caseEntry(true) },
      orders: { "o-scribe": reader, "o-q": { ...queued, reads: ["case"] } },
      leases: { writers: { "dialogue/pip": "o-scribe" } },
    });
    const r = run(wb, { t: "slot.lock", slot: "case", locked: false, reason: "customer change" });
    expect(r.wb.version).toBe(4);
    expect(r.wb.slots.case).toEqual({ ...caseEntry(), version: 4, by: "engine" });
    expect(r.wb.slots.case?.locked).toBeUndefined();
    expect(r.wb.orders["o-scribe"]?.stale).toBe(true);
    expect(r.wb.orders["o-q"]?.stale).toBeUndefined(); // queued: it read nothing yet
    expect(r.events).toEqual([
      { type: "workbench.versioned", version: 4, slot: "case" },
      { type: "order.stale", orderId: "o-scribe", version: 4 },
    ]);
  });

  it("setting the state a slot already has is a no-op (no bump, no events)", () => {
    const locked = makeWb({ version: 3, slots: { case: caseEntry(true) } });
    const a = run(locked, { t: "slot.lock", slot: "case", locked: true });
    expect(a.wb.slots).toEqual(locked.slots);
    expect(a.events).toEqual([]);
    const open = makeWb({ version: 3, slots: { case: caseEntry() } });
    const b = run(open, { t: "slot.lock", slot: "case", locked: false });
    expect(b.wb.version).toBe(3);
    expect(b.wb.slots).toEqual(open.slots);
    expect(b.events).toEqual([]);
  });

  it("throws for a slot that doesn't exist", () => {
    expect(() => reduce(makeWb(), { t: "slot.lock", slot: "case", locked: true })).toThrow(
      IllegalAction,
    );
  });

  it("a slot locked by slot.lock refuses a bot's patch", () => {
    const o = makeOrder({
      id: "o-plan2",
      botId: "planner-1",
      botType: "planner",
      slot: "case",
      state: "running",
      attempt: 1,
      readVersions: { case: 3 },
    });
    const wb = makeWb({
      version: 3,
      slots: { case: caseEntry() },
      orders: { "o-plan2": o },
      leases: { writers: { case: "o-plan2" } },
    });
    const { wb: after } = run(
      wb,
      { t: "slot.lock", slot: "case", locked: true },
      {
        t: "order.complete",
        orderId: "o-plan2",
        costUsd: 0,
        patch: { slot: "case", ops: [{ op: "set", field: "motive", value: "greed" }] },
      },
    );
    expect(after.orders["o-plan2"]?.state).toBe("failed");
    expect(after.orders["o-plan2"]?.reason).toContain("locked");
    expect(after.slots.case?.value).toEqual({ culprit: "pip" });
  });
});

describe("fold", () => {
  /** A scripted mini-build: two bots, a question card, lore then case, a retry, checks, a cancel. */
  const script: BurrowAction[] = [
    { t: "build.start", buildId: "b-mini", prompt: "a mystery", config: makeConfig() },
    { t: "bot.spawn", bot: makeBot() },
    { t: "bot.spawn", bot: makeBot({ id: "planner-1", type: "planner", name: "Plotter" }) },
    {
      t: "director.turn",
      turn: turn({
        say: "Hello!",
        ask: {
          questions: [{ id: "q1", question: "Era?", options: ["a", "b"], default: "a" }],
        } as unknown as DirectorTurn["ask"],
      }),
      rejections: [],
      forced: false,
    },
    { t: "customer.message", text: "make it short" },
    { t: "answers", answers: [{ questionId: "q1", answer: "b" }] },
    { t: "order.create", order: makeOrder({ id: "o-lore" }) },
    {
      t: "order.create",
      order: makeOrder({
        id: "o-case",
        botType: "planner",
        botId: "planner-1",
        slot: "case",
        reads: ["lore"],
      }),
    },
    { t: "order.wait", orderId: "o-case", reason: "dependency" },
    { t: "order.admit", orderId: "o-lore" },
    { t: "order.start", orderId: "o-lore", attempt: 1, readVersions: { lore: 0 } },
    { t: "order.complete", orderId: "o-lore", patch: lorePatch("c1", "c2"), costUsd: 0.2 },
    { t: "order.admit", orderId: "o-case" },
    { t: "order.start", orderId: "o-case", attempt: 1, readVersions: { case: 0, lore: 1 } },
    { t: "order.retry", orderId: "o-case", kind: "overloaded", delayMs: 10_000 },
    { t: "order.start", orderId: "o-case", attempt: 2, readVersions: { case: 0, lore: 1 } },
    {
      t: "order.complete",
      orderId: "o-case",
      patch: {
        slot: "case",
        ops: [
          { op: "set", field: "culprit", value: "owl" },
          { op: "append", field: "cast", items: [{ id: "owl" }] },
        ],
      },
      costUsd: 0.3,
    },
    { t: "canon.result", atVersion: 2, report: { errors: [], warnings: [] } },
    { t: "gate.result", gate: "inspector", atVersion: 2, passed: true },
    { t: "message", msg: { from: "planner-1", to: "archivist-1", kind: "heads-up", text: "ty" } },
    { t: "crew.pause", reason: "quota", resumesAt: 5000 },
    { t: "crew.resume" },
    { t: "order.create", order: makeOrder({ id: "o-extra", queuedAt: 7 }) },
    {
      t: "director.turn",
      turn: turn({ cancel: ["o-extra"] }),
      rejections: [{ path: "spawn[0]", reason: "cap" }],
      forced: false,
      consumedCustomer: 1,
    },
    { t: "build.finish", title: "Owl", pitch: "Whooo" },
  ];

  /** The journal of `script`, with an ephemeral record after every third action. */
  function journal(): JournalRecord[] {
    const out: JournalRecord[] = [];
    let seq = 0;
    script.forEach((a, i) => {
      out.push({ seq: ++seq, at: 1000 + seq, a });
      if (i % 3 === 2) {
        out.push({
          seq: ++seq,
          at: 1000 + seq,
          ephemeral: {
            type: "order.progress",
            orderId: "o-lore",
            fieldPath: "cards",
            textDelta: "…",
          },
        });
      }
    });
    return out;
  }

  it("fold(journal of a mini-build) deep-equals the live state", () => {
    const records = deepFreeze(journal());
    let live: Workbench | undefined;
    for (const r of records) {
      if (!("a" in r)) continue;
      live = reduce(live ?? makeWb(), r.a, r).wb;
      deepFreeze(live); // purity: no later step may mutate an earlier state
    }
    const folded = fold(records);
    expect(folded).toStrictEqual(live);
    expect(folded.seq).toBe(records[records.length - 1]?.seq);
    expect(folded.status).toBe("finished");
    expect(folded.version).toBe(2);
    expect(folded.orders["o-case"]).toMatchObject({ state: "completed", attempt: 2, costUsd: 0.3 });
    expect(folded.orders["o-extra"]?.state).toBe("canceled");
    expect(folded.costUsd).toBeCloseTo(0.5);
    expect(folded.leases.writers).toEqual({});
    expect(folded.turns).toHaveLength(2);
    expect(folded.pendingCustomer).toEqual([]);
    expect(folded.request.answers).toEqual([{ questionId: "q1", answer: "b" }]);
  });

  it("refuses a journal that doesn't start with build.start", () => {
    expect(() => fold([])).toThrow(IllegalAction);
    expect(() => fold([{ seq: 1, at: 0, a: { t: "crew.resume" } }])).toThrow(IllegalAction);
  });
});
