import { OrderState, TERMINAL_ORDER_STATES } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import {
  checkCompletion,
  dupGuard,
  IllegalTransition,
  isTerminal,
  TRANSITIONS,
  transition,
} from "../../src/burrow";
import { makeOrder, makeWb } from "./helpers";

const ALL = OrderState.options;

describe("TRANSITIONS", () => {
  it("has the doc's table", () => {
    expect(TRANSITIONS).toEqual({
      queued: ["admitted", "canceled", "failed"],
      admitted: ["running", "queued", "canceled", "interrupted"],
      running: [
        "input-required",
        "completed",
        "failed",
        "canceled",
        "rejected",
        "interrupted",
        "admitted",
      ],
      "input-required": ["running", "canceled", "failed", "interrupted"],
      completed: [],
      failed: [],
      canceled: [],
      rejected: [],
      interrupted: ["queued"],
    });
  });

  it("gives terminal states no exits (interrupted only back to queued)", () => {
    for (const s of TERMINAL_ORDER_STATES) {
      expect(TRANSITIONS[s]).toEqual(s === "interrupted" ? ["queued"] : []);
    }
  });
});

describe("isTerminal", () => {
  it("matches TERMINAL_ORDER_STATES", () => {
    for (const s of ALL) expect(isTerminal(s)).toBe(TERMINAL_ORDER_STATES.includes(s));
    expect(isTerminal("input-required")).toBe(false);
  });
});

describe("transition", () => {
  const pairs = ALL.flatMap((from) => ALL.map((to) => [from, to] as const));
  const legal = pairs.filter(
    ([from, to]) => from !== "interrupted" && TRANSITIONS[from].includes(to),
  );
  const illegal = pairs.filter(([from, to]) => !TRANSITIONS[from].includes(to));

  it.each(legal)("%s → %s is allowed", (from, to) => {
    const o = makeOrder({ state: from });
    const next = transition(o, to);
    expect(next.state).toBe(to);
    expect(next).not.toBe(o);
    expect(o.state).toBe(from);
  });

  it.each(illegal)("%s → %s throws IllegalTransition", (from, to) => {
    const o = makeOrder({ id: "o-7", state: from });
    let err: unknown;
    try {
      transition(o, to);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(IllegalTransition);
    const t = err as IllegalTransition;
    expect(t.from).toBe(from);
    expect(t.to).toBe(to);
    expect(t.message).toContain(from);
    expect(t.message).toContain(to);
    expect(t.message).toContain("o-7");
  });

  it("allows interrupted → queued only as the requeue path", () => {
    const o = makeOrder({ state: "interrupted" });
    expect(() => transition(o, "queued")).toThrow(IllegalTransition);
    expect(transition(o, "queued", "requeue").state).toBe("queued");
  });

  it("refuses the requeue path from any state but interrupted", () => {
    for (const from of ALL.filter((s) => s !== "interrupted")) {
      expect(() => transition(makeOrder({ state: from }), "queued", "requeue")).toThrow(
        IllegalTransition,
      );
    }
    expect(() => transition(makeOrder({ state: "interrupted" }), "admitted", "requeue")).toThrow(
      IllegalTransition,
    );
  });
});

describe("checkCompletion", () => {
  const patch = { slot: "lore" as const, ops: [{ op: "set" as const, field: "x", value: 1 }] };

  it("accepts a patch with ops", () => {
    expect(checkCompletion(patch)).toEqual({ ok: true });
  });

  it("refuses an empty completion without noop", () => {
    expect(checkCompletion()).toEqual({ ok: false, reason: "empty-without-noop" });
    expect(checkCompletion({ slot: "lore", ops: [] })).toEqual({
      ok: false,
      reason: "empty-without-noop",
    });
    expect(checkCompletion(undefined, "   ")).toEqual({ ok: false, reason: "empty-without-noop" });
  });

  it("accepts an empty completion with noop", () => {
    expect(checkCompletion(undefined, "already done")).toEqual({ ok: true });
    expect(checkCompletion({ slot: "lore", ops: [] }, "nothing to change")).toEqual({ ok: true });
  });
});

describe("dupGuard", () => {
  it("is new for a free slot or a null slot", () => {
    expect(dupGuard(makeWb(), "lore")).toEqual({ kind: "new" });
    const wb = makeWb({ orders: { "o-1": makeOrder({ slot: null, botType: "critic" }) } });
    expect(dupGuard(wb, null)).toEqual({ kind: "new" });
  });

  it("attaches to the earliest live order on the same slot", () => {
    const wb = makeWb({
      orders: {
        "o-2": makeOrder({ id: "o-2", slot: "dialogue/moth", state: "running", createdSeq: 5 }),
        "o-1": makeOrder({ id: "o-1", slot: "dialogue/moth", state: "queued", createdSeq: 3 }),
        "o-3": makeOrder({ id: "o-3", slot: "dialogue/owl", state: "running", createdSeq: 1 }),
      },
    });
    expect(dupGuard(wb, "dialogue/moth")).toEqual({ kind: "attach", to: "o-1" });
  });

  it("ignores terminal orders and orders that are themselves attached", () => {
    const wb = makeWb({
      orders: {
        "o-1": makeOrder({ id: "o-1", slot: "lore", state: "completed" }),
        "o-2": makeOrder({ id: "o-2", slot: "lore", state: "failed" }),
        "o-3": makeOrder({ id: "o-3", slot: "lore", state: "interrupted" }),
        "o-4": makeOrder({ id: "o-4", slot: "lore", state: "queued", attachedTo: "o-9" }),
      },
    });
    expect(dupGuard(wb, "lore")).toEqual({ kind: "new" });
  });

  it("attaches to an input-required order", () => {
    const wb = makeWb({
      orders: { "o-1": makeOrder({ id: "o-1", slot: "case", state: "input-required" }) },
    });
    expect(dupGuard(wb, "case")).toEqual({ kind: "attach", to: "o-1" });
  });

  it("escalates at the 2nd failure on a slot, not the 1st", () => {
    expect(dupGuard(makeWb({ failuresBySlot: { board: 1 } }), "board")).toEqual({ kind: "new" });
    expect(dupGuard(makeWb({ failuresBySlot: { board: 2 } }), "board")).toEqual({
      kind: "escalate",
      failures: 2,
    });
    expect(dupGuard(makeWb({ failuresBySlot: { board: 3 } }), "board")).toEqual({
      kind: "escalate",
      failures: 3,
    });
    expect(dupGuard(makeWb({ failuresBySlot: { board: 2 } }), "case")).toEqual({ kind: "new" });
  });

  it("escalates before attaching", () => {
    const wb = makeWb({
      failuresBySlot: { lore: 2 },
      orders: { "o-1": makeOrder({ id: "o-1", slot: "lore", state: "running" }) },
    });
    expect(dupGuard(wb, "lore")).toEqual({ kind: "escalate", failures: 2 });
  });
});
