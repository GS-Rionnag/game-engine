import { describe, expect, it } from "vitest";
import {
  type BudgetKind,
  checkBudgets,
  DEFAULT_WALL_CLOCK_MS,
  MAX_BOUNCES_PER_SLOT,
  MAX_DIRECTOR_TURNS,
  MAX_ORDERS,
  MAX_QUESTION_CARDS,
  type OrderRecord,
  type TurnRecord,
  type Workbench,
} from "../../src/burrow";
import { makeConfig, makeOrder, makeWb } from "./helpers";

const START = 1_000_000;
const NOW = START + 60_000;

/** Turns whose `appliedWritesBefore` follow `writes` (one entry per turn). */
const turns = (writes: number[], forcedLast = false): TurnRecord[] =>
  writes.map((w, i) => ({
    n: i + 1,
    seq: i * 10,
    forced: forcedLast && i === writes.length - 1,
    appliedWritesBefore: w,
    rejections: [],
  }));

const orders = (n: number): Record<string, OrderRecord> =>
  Object.fromEntries(
    Array.from({ length: n }, (_, i) => [`o-${i + 1}`, makeOrder({ id: `o-${i + 1}` })]),
  );

const kinds = (xs: { kind: BudgetKind }[]) => xs.map((x) => x.kind);
const check = (wb: Workbench, now = NOW) => checkBudgets(wb, now, START);

describe("checkBudgets", () => {
  it("a fresh build is inside every budget", () => {
    expect(check(makeWb())).toEqual({ exceeded: [], warn: [], stall: 0, forceFinal: false });
  });

  describe("Director turns", () => {
    it(`the last of ${MAX_DIRECTOR_TURNS} turns is forced final; none left after it is exceeded (fatal)`, () => {
      const writes = (n: number) => Array.from({ length: n }, (_, i) => i);
      const before = check(
        makeWb({ turns: turns(writes(MAX_DIRECTOR_TURNS - 2)), appliedWrites: 99 }),
      );
      expect(before.forceFinal).toBe(false);
      expect(kinds(before.warn)).toEqual(["turns"]);

      const last = check(
        makeWb({ turns: turns(writes(MAX_DIRECTOR_TURNS - 1)), appliedWrites: 99 }),
      );
      expect(last.forceFinal).toBe(true);
      expect(last.exceeded).toEqual([]);

      const over = check(makeWb({ turns: turns(writes(MAX_DIRECTOR_TURNS)), appliedWrites: 99 }));
      expect(kinds(over.exceeded)).toEqual(["turns"]);
      expect(over.exceeded[0]).toMatchObject({
        used: MAX_DIRECTOR_TURNS,
        limit: MAX_DIRECTOR_TURNS,
        fatal: true,
      });
    });
  });

  describe("orders", () => {
    it(`warns near ${MAX_ORDERS} orders and is exceeded (not fatal) at the cap`, () => {
      expect(check(makeWb({ orders: orders(MAX_ORDERS - 6) })).warn).toEqual([]);
      expect(kinds(check(makeWb({ orders: orders(MAX_ORDERS - 5) })).warn)).toEqual(["orders"]);
      const at = check(makeWb({ orders: orders(MAX_ORDERS) }));
      expect(kinds(at.exceeded)).toEqual(["orders"]);
      expect(at.exceeded[0]?.fatal).toBe(false);
      expect(at.warn).toEqual([]);
    });
  });

  describe("$ caps", () => {
    const cfg = makeConfig({ softCapUsd: 5, hardCapUsd: 10 });

    it("below the soft cap: nothing", () => {
      expect(check(makeWb({ config: cfg, costUsd: 4.99 }))).toMatchObject({
        exceeded: [],
        warn: [],
      });
    });

    it("the soft cap warns the Director", () => {
      const r = check(makeWb({ config: cfg, costUsd: 5 }));
      expect(kinds(r.warn)).toEqual(["softUsd"]);
      expect(r.exceeded).toEqual([]);
      expect(r.warn[0]?.reason).toMatch(/\$5\.00/);
    });

    it("the hard cap is exceeded and fatal (the soft warning is subsumed)", () => {
      const r = check(makeWb({ config: cfg, costUsd: 10 }));
      expect(kinds(r.exceeded)).toEqual(["hardUsd"]);
      expect(r.exceeded[0]?.fatal).toBe(true);
      expect(r.warn).toEqual([]);
    });
  });

  describe("wall clock", () => {
    it("warns at 80% and is exceeded (fatal) at the cap", () => {
      const cap = DEFAULT_WALL_CLOCK_MS;
      expect(check(makeWb(), START + cap * 0.8 - 1)).toMatchObject({ exceeded: [], warn: [] });
      expect(kinds(check(makeWb(), START + cap * 0.8).warn)).toEqual(["wallClock"]);
      const over = check(makeWb(), START + cap);
      expect(kinds(over.exceeded)).toEqual(["wallClock"]);
      expect(over.exceeded[0]?.fatal).toBe(true);
      expect(over.warn).toEqual([]);
    });

    it("follows the configured cap", () => {
      const wb = makeWb({ config: makeConfig({ wallClockMs: 10_000 }) });
      expect(kinds(check(wb, START + 10_000).exceeded)).toEqual(["wallClock"]);
    });
  });

  describe("bounces per slot", () => {
    it(`${MAX_BOUNCES_PER_SLOT} bounces warn (the one escalation is next); one more is exceeded (not build-fatal)`, () => {
      const one = check(makeWb({ failuresBySlot: { case: MAX_BOUNCES_PER_SLOT - 1 } }));
      expect(one).toMatchObject({ exceeded: [], warn: [] });

      const at = check(makeWb({ failuresBySlot: { case: MAX_BOUNCES_PER_SLOT } }));
      expect(kinds(at.warn)).toEqual(["bounces"]);
      expect(at.warn[0]?.slot).toBe("case");

      const over = check(
        makeWb({ failuresBySlot: { "dialogue/owl": MAX_BOUNCES_PER_SLOT + 1, case: 0 } }),
      );
      expect(over.exceeded).toEqual([
        expect.objectContaining({ kind: "bounces", slot: "dialogue/owl", fatal: false }),
      ]);
    });

    it("reports every slot, sorted", () => {
      const r = check(makeWb({ failuresBySlot: { lore: 3, case: 3 } }));
      expect(r.exceeded.map((x) => x.slot)).toEqual(["case", "lore"]);
    });
  });

  describe("question cards", () => {
    it(`${MAX_QUESTION_CARDS} cards used is exceeded (no more cards; not fatal)`, () => {
      expect(check(makeWb({ questionCards: { used: 1, open: false } })).exceeded).toEqual([]);
      const r = check(makeWb({ questionCards: { used: MAX_QUESTION_CARDS, open: false } }));
      expect(kinds(r.exceeded)).toEqual(["cards"]);
      expect(r.exceeded[0]?.fatal).toBe(false);
    });
  });

  describe("stall counter", () => {
    it("counts trailing Director turns with no accepted write after them", () => {
      // Turn 1 → 2 writes land, turn 2 → nothing, turn 3 → nothing (now).
      expect(check(makeWb({ turns: turns([0, 2, 2]), appliedWrites: 2 })).stall).toBe(2);
      // A write after the last turn resets the count.
      expect(check(makeWb({ turns: turns([0, 2, 2]), appliedWrites: 3 })).stall).toBe(0);
      expect(check(makeWb({ turns: turns([0]), appliedWrites: 0 })).stall).toBe(1);
      expect(check(makeWb({ turns: turns([0]), appliedWrites: 1 })).stall).toBe(0);
    });

    it("stall 2 → notice only; 3 → forced final turn", () => {
      const two = check(makeWb({ turns: turns([0, 1, 1]), appliedWrites: 1 }));
      expect(two).toMatchObject({ stall: 2, forceFinal: false });

      const three = check(makeWb({ turns: turns([0, 1, 1, 1]), appliedWrites: 1 }));
      expect(three).toMatchObject({ stall: 3, forceFinal: true });
    });

    it("caps at 3", () => {
      const r = check(makeWb({ turns: turns([0, 0, 0, 0, 0, 0]), appliedWrites: 0 }));
      expect(r).toMatchObject({ stall: 3, forceFinal: true });
    });
  });

  it("is pure: the workbench is not mutated", () => {
    const wb = makeWb({ turns: turns([0, 0, 0]), failuresBySlot: { case: 3 }, costUsd: 11 });
    const copy = structuredClone(wb);
    check(wb);
    expect(wb).toEqual(copy);
  });
});
