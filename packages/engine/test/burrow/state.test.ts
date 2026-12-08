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
  type OrderRecord,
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

/** An Archivist's report (it writes no files: the report is its result). */
const lore = (summary = "The lore.") => ({ summary });

const turn = (t: Partial<DirectorTurn> = {}): DirectorTurn => ({
  assessment: { satisfied: false, progressing: true, looping: false, note: "ok" },
  ...t,
});

/** A workbench holding one order `o` (any state; an archivist's, which leases nothing). */
function withOrder(o: OrderRecord, wb: Partial<Workbench> = {}): Workbench {
  return makeWb({ orders: { [o.id]: o }, ...wb });
}

const running = (o: Partial<OrderRecord> = {}) => makeOrder({ state: "running", attempt: 1, ...o });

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
      report: lore("x"),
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
    expect(events).toEqual([{ type: "order.queued", orderId: "o-1", botId: "archivist-1" }]);
  });

  it("refuses a duplicate id or a non-queued order", () => {
    const wb = withOrder(makeOrder());
    expect(() => reduce(wb, { t: "order.create", order: makeOrder() })).toThrow(IllegalAction);
    expect(() =>
      reduce(makeWb(), { t: "order.create", order: makeOrder({ state: "running" }) }),
    ).toThrow(IllegalAction);
  });
});

describe("reduce: order.start / wait / retry / requeue", () => {
  const admitted = () => withOrder(makeOrder({ state: "admitted" }));

  it("starts: running, attempt, read versions, startedAt", () => {
    const { wb, events } = run(admitted(), {
      t: "order.start",
      orderId: "o-1",
      attempt: 1,
    });
    expect(wb.orders["o-1"]).toMatchObject({
      state: "running",
      attempt: 1,
    });
    expect(events).toEqual([{ type: "order.started", orderId: "o-1", attempt: 1 }]);
    const at = reduce(
      admitted(),
      {
        t: "order.start",
        orderId: "o-1",
        attempt: 1,
      },
      { at: 123 },
    );
    expect(at.wb.orders["o-1"]?.startedAt).toBe(123);
  });

  it("refuses attempt 0", () => {
    expect(() =>
      reduce(admitted(), {
        t: "order.start",
        orderId: "o-1",
        attempt: 0,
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
        waitReason: "memory",
      },
    ]);
  });

  it("retry goes back to admitted, keeps the leases, bumps the attempt", () => {
    const { wb, events } = run(withOrder(running()), {
      t: "order.retry",
      orderId: "o-1",
      kind: "watchdog",
      delayMs: 10_000,
    });
    expect(wb.orders["o-1"]).toMatchObject({ state: "admitted", attempt: 2 });
    expect(wb.leases).toEqual(makeWb().leases);
    expect(events).toEqual([
      { type: "order.stalled", orderId: "o-1", attempt: 1 },
      { type: "order.retrying", orderId: "o-1", kind: "watchdog", delayMs: 10_000 },
    ]);
  });

  it("requeue: interrupted → queued, forgetting what the dead run read", () => {
    const o = makeOrder({ state: "interrupted", endedAt: 9 });
    const { wb, events } = run(withOrder(o), { t: "order.requeue", orderId: "o-1" });
    expect(wb.orders["o-1"]?.state).toBe("queued");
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
  it("records the report, adds the cost, emits completed (a report moves no file version)", () => {
    const { wb, events } = run(withOrder(running()), {
      t: "order.complete",
      orderId: "o-1",
      report: lore("c1"),
      costUsd: 0.25,
      memoKey: "m1",
    });
    expect(wb.version).toBe(0);
    expect(wb.orders["o-1"]).toMatchObject({
      state: "completed",
      costUsd: 0.25,
      memoKey: "m1",
      report: { summary: "c1" },
    });
    expect(wb.costUsd).toBe(0.25);
    expect(wb.appliedWrites).toBe(1);
    expect(events).toEqual([{ type: "order.completed", orderId: "o-1", version: 0 }]);
  });

  it("a noop completion changes nothing and says why", () => {
    const { wb, events } = run(withOrder(running()), {
      t: "order.complete",
      orderId: "o-1",
      noop: "already covered",
      costUsd: 0,
    });
    expect(wb.version).toBe(0);
    expect(wb.appliedWrites).toBe(0);
    expect(wb.orders["o-1"]?.noop).toBe("already covered");
    expect(events).toEqual([
      { type: "order.completed", orderId: "o-1", version: 0, noop: "already covered" },
    ]);
  });

  it("an empty completion without a report or noop fails and applies nothing", () => {
    const { wb, events } = run(withOrder(running()), {
      t: "order.complete",
      orderId: "o-1",
      costUsd: 0.1,
    });
    expect(wb.orders["o-1"]?.state).toBe("failed");
    expect(wb.orders["o-1"]?.reason).toMatch(/^empty-without-report/);
    expect(wb.version).toBe(0);
    expect(wb.costUsd).toBe(0.1);
    expect(types(events)).toEqual(["order.failed"]);
  });

  it("a killed run applies nothing", () => {
    const before = withOrder(running());
    const { wb } = run(before, { t: "order.end", orderId: "o-1", to: "interrupted" });
    expect(wb.version).toBe(before.version);
    expect(() =>
      reduce(wb, { t: "order.complete", orderId: "o-1", report: lore("x"), costUsd: 0 }),
    ).toThrow(IllegalTransition);
  });
});

describe("reduce: customer chat, director turns", () => {
  it("a customer message during in-flight orders cancels nothing", () => {
    const wb = makeWb({
      orders: { "o-1": running(), "o-2": makeOrder({ id: "o-2" }) },
    });
    const { wb: next, events } = run(wb, { t: "customer.message", text: "make it spookier" });
    expect(next.orders).toStrictEqual(wb.orders);
    expect(next.leases).toStrictEqual(wb.leases);
    expect(next.pendingCustomer).toEqual(["make it spookier"]);
    expect(events).toEqual([{ type: "customer.message", text: "make it spookier" }]);
  });

  it("director.turn records the turn and applies cancels, retires, mutes, waivers, say", () => {
    const wb = makeWb({
      seq: 5,
      appliedWrites: 3,
      pendingCustomer: ["hello"],
      bots: { "scribe-1": makeBot({ id: "scribe-1", type: "scribe" }) },
      orders: { "o-1": running() },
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
      {
        n: 1,
        seq: 6,
        forced: true,
        appliedWritesBefore: 3,
        briefPhase: true,
        busy: true,
        rejections,
      },
    ]);
    expect(next.orders["o-1"]?.state).toBe("canceled");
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
      { t: "canon.result", atVersion: 4, report },
    );
    expect(wb.version).toBe(4);
    expect(wb.gates.inspector).toEqual({ gate: "inspector", atVersion: 4, passed: true });
    expect(wb.canon).toEqual({ atVersion: 4, seq: 2, report });
    expect(events).toContainEqual({
      type: "lore.check",
      version: 4,
      passed: false,
      errors: 1,
      warnings: 0,
      issues: [{ issueId: "i1", severity: "error", code: "unknown-slug", message: "no such slug" }],
    });
    expect(types(events)).toEqual(["lore.check"]);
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

describe("fold", () => {
  /** A scripted mini-build: two bots, a question card, lore then case, a retry, checks, a cancel. */
  const script: BurrowAction[] = [
    { t: "build.start", buildId: "b-mini", prompt: "a mystery", config: makeConfig() },
    { t: "bot.spawn", bot: makeBot() },
    { t: "bot.spawn", bot: makeBot({ id: "archivist-2", name: "Plotter" }) },
    { t: "director.turn", turn: turn({ say: "Hello!" }), rejections: [], forced: false },
    { t: "customer.message", text: "make it short" },
    {
      t: "message",
      msg: { from: "archivist-1", to: "archivist-2", kind: "heads-up", text: "short" },
    },
    { t: "order.create", order: makeOrder({ id: "o-lore" }) },
    {
      t: "order.create",
      order: makeOrder({ id: "o-case", botId: "archivist-2" }),
    },
    { t: "order.wait", orderId: "o-case", reason: "dependency" },
    { t: "order.admit", orderId: "o-lore" },
    { t: "order.start", orderId: "o-lore", attempt: 1 },
    { t: "order.complete", orderId: "o-lore", report: lore("c1"), costUsd: 0.2 },
    { t: "order.admit", orderId: "o-case" },
    { t: "order.start", orderId: "o-case", attempt: 1 },
    { t: "order.retry", orderId: "o-case", kind: "overloaded", delayMs: 10_000 },
    { t: "order.start", orderId: "o-case", attempt: 2 },
    { t: "order.complete", orderId: "o-case", report: lore("the case"), costUsd: 0.3 },
    { t: "canon.result", atVersion: 0, report: { errors: [], warnings: [] } },
    { t: "gate.result", gate: "inspector", atVersion: 0, passed: true },
    { t: "message", msg: { from: "archivist-2", to: "archivist-1", kind: "heads-up", text: "ty" } },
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
    expect(folded.version).toBe(0);
    expect(folded.appliedWrites).toBe(2);
    expect(folded.orders["o-case"]).toMatchObject({ state: "completed", attempt: 2, costUsd: 0.3 });
    expect(folded.orders["o-extra"]?.state).toBe("canceled");
    expect(folded.costUsd).toBeCloseTo(0.5);
    expect(folded.leases.held).toEqual([]);
    expect(folded.turns).toHaveLength(2);
    expect(folded.pendingCustomer).toEqual([]);
  });

  it("refuses a journal that doesn't start with build.start", () => {
    expect(() => fold([])).toThrow(IllegalAction);
    expect(() => fold([{ seq: 1, at: 0, a: { t: "crew.resume" } }])).toThrow(IllegalAction);
  });
});
