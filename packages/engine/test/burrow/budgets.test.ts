import { ProviderError } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import {
  applyRaise,
  type BudgetKind,
  type BudgetLimits,
  type BudgetRaise,
  budgetLimits,
  checkBudgets,
  continueStep,
  decideBudget,
  MAX_BOUNCES_PER_WORK,
  MAX_DIRECTOR_TURNS,
  MAX_ORDERS,
  type OrderRecord,
  type TurnRecord,
  type Workbench,
} from "../../src/burrow";
import { createRunBudget, failedRunCost, runOnShare } from "../../src/burrow/budgets";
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
    it(`warns when 2 of ${MAX_DIRECTOR_TURNS} are left; at the limit nothing here fails (decideBudget pauses)`, () => {
      const writes = (n: number) => Array.from({ length: n }, (_, i) => i);
      expect(
        check(makeWb({ turns: turns(writes(MAX_DIRECTOR_TURNS - 3)), appliedWrites: 99 })).warn,
      ).toEqual([]);
      const near = check(
        makeWb({ turns: turns(writes(MAX_DIRECTOR_TURNS - 2)), appliedWrites: 99 }),
      );
      expect(kinds(near.warn)).toEqual(["turns"]);
      // The turn before the limit is no longer forced final: a limit is a pause, not a deadline.
      const last = check(
        makeWb({ turns: turns(writes(MAX_DIRECTOR_TURNS - 1)), appliedWrites: 99 }),
      );
      expect(last.forceFinal).toBe(false);
      const over = check(makeWb({ turns: turns(writes(MAX_DIRECTOR_TURNS)), appliedWrites: 99 }));
      expect(over).toMatchObject({ exceeded: [], warn: [] });
    });
  });

  describe("orders", () => {
    it(`warns when 5 of ${MAX_ORDERS} are left; the limit itself is decideBudget's pause`, () => {
      expect(check(makeWb({ orders: orders(MAX_ORDERS - 6) })).warn).toEqual([]);
      expect(kinds(check(makeWb({ orders: orders(MAX_ORDERS - 5) })).warn)).toEqual(["orders"]);
      expect(check(makeWb({ orders: orders(MAX_ORDERS) }))).toMatchObject({
        exceeded: [],
        warn: [],
      });
    });
  });

  describe("time", () => {
    it("is not a budget: a build any age is inside every budget", () => {
      const wb = makeWb();
      expect(check(wb, START + 100 * 3_600_000)).toEqual({
        exceeded: [],
        warn: [],
        stall: 0,
        forceFinal: false,
      });
    });
  });

  describe("bounces per work item", () => {
    it(`${MAX_BOUNCES_PER_WORK} bounces warn (the one escalation is next); one more is exceeded (fails its order, not the build)`, () => {
      const one = check(makeWb({ failuresByWork: { hud: MAX_BOUNCES_PER_WORK - 1 } }));
      expect(one).toMatchObject({ exceeded: [], warn: [] });

      const at = check(makeWb({ failuresByWork: { hud: MAX_BOUNCES_PER_WORK } }));
      expect(kinds(at.warn)).toEqual(["bounces"]);
      expect(at.warn[0]?.work).toBe("hud");

      const over = check(
        makeWb({ failuresByWork: { "src/a.ts": MAX_BOUNCES_PER_WORK + 1, hud: 0 } }),
      );
      expect(over.exceeded).toEqual([
        expect.objectContaining({ kind: "bounces", work: "src/a.ts" }),
      ]);
    });

    it("reports every work item, sorted", () => {
      const r = check(makeWb({ failuresByWork: { lore: 3, hud: 3 } }));
      expect(r.exceeded.map((x) => x.work)).toEqual(["hud", "lore"]);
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
    const wb = makeWb({ turns: turns([0, 0, 0]), failuresByWork: { hud: 3 }, costUsd: 11 });
    const copy = structuredClone(wb);
    check(wb);
    expect(wb).toEqual(copy);
  });
});

describe("decideBudget", () => {
  const cfg = makeConfig({ softCapUsd: 5, hardCapUsd: 10 });
  const turnsOf = (n: number) => turns(Array.from({ length: n }, (_, i) => i));

  const table: {
    name: string;
    wb: () => Workbench;
    expected: Record<string, unknown>;
  }[] = [
    { name: "a fresh build", wb: () => makeWb({ config: cfg }), expected: { ok: true } },
    {
      name: "just below the soft cap",
      wb: () => makeWb({ config: cfg, costUsd: 4.99 }),
      expected: { ok: true },
    },
    {
      name: "the soft cap: a notice",
      wb: () => makeWb({ config: cfg, costUsd: 5 }),
      expected: { notice: "soft", used: 5, limit: 5 },
    },
    {
      name: "below the hard cap by more than a minimum run: still the notice",
      wb: () => makeWb({ config: cfg, costUsd: 9.9 }),
      expected: { notice: "soft" },
    },
    {
      name: "within a minimum run of the hard cap: a cost pause (Z-fix: no run could start)",
      wb: () => makeWb({ config: cfg, costUsd: 9.99 }),
      expected: { pause: "budget", which: "cost", used: 9.99, limit: 10 },
    },
    {
      name: "the hard cap: a cost pause",
      wb: () => makeWb({ config: cfg, costUsd: 10 }),
      expected: { pause: "budget", which: "cost", used: 10, limit: 10 },
    },
    {
      name: "far over the hard cap: the same pause",
      wb: () => makeWb({ config: cfg, costUsd: 99 }),
      expected: { pause: "budget", which: "cost", limit: 10 },
    },
    {
      name: "one order short of the limit",
      wb: () => makeWb({ config: cfg, orders: orders(MAX_ORDERS - 1) }),
      expected: { ok: true },
    },
    {
      name: "the order limit: an orders pause",
      wb: () => makeWb({ config: cfg, orders: orders(MAX_ORDERS) }),
      expected: { pause: "budget", which: "orders", used: MAX_ORDERS, limit: MAX_ORDERS },
    },
    {
      name: "one turn short of the limit",
      wb: () => makeWb({ config: cfg, turns: turnsOf(MAX_DIRECTOR_TURNS - 1) }),
      expected: { ok: true },
    },
    {
      name: "the Director turn limit: a turns pause",
      wb: () => makeWb({ config: cfg, turns: turnsOf(MAX_DIRECTOR_TURNS) }),
      expected: {
        pause: "budget",
        which: "turns",
        used: MAX_DIRECTOR_TURNS,
        limit: MAX_DIRECTOR_TURNS,
      },
    },
    {
      name: "cost beats orders and turns when several limits are hit",
      wb: () =>
        makeWb({
          config: cfg,
          costUsd: 10,
          orders: orders(MAX_ORDERS),
          turns: turnsOf(MAX_DIRECTOR_TURNS),
        }),
      expected: { pause: "budget", which: "cost" },
    },
    {
      name: "a hard limit beats the soft notice",
      wb: () => makeWb({ config: cfg, costUsd: 6, orders: orders(MAX_ORDERS) }),
      expected: { pause: "budget", which: "orders" },
    },
  ];

  it.each(table)("$name", ({ wb, expected }) => {
    expect(decideBudget(wb())).toMatchObject(expected);
  });

  it("never reads time: a build of any age decides the same", () => {
    const wb = makeWb({ config: makeConfig({ softCapUsd: 5, hardCapUsd: 10 }) });
    expect(decideBudget(wb)).toEqual({ ok: true });
  });

  it("takes explicit limits (a raised build)", () => {
    const wb = makeWb({ config: cfg, costUsd: 10, orders: orders(MAX_ORDERS) });
    const raised: BudgetLimits = {
      hardCapUsd: 20,
      maxOrders: MAX_ORDERS + 1,
      maxDirectorTurns: MAX_DIRECTOR_TURNS,
    };
    expect(decideBudget(wb, raised)).toMatchObject({ notice: "soft" });
    expect(decideBudget(wb)).toMatchObject({ pause: "budget", which: "cost" });
  });

  it("budgetLimits are the config's hard cap and the constants", () => {
    expect(budgetLimits(makeWb({ config: cfg }))).toEqual({
      hardCapUsd: 10,
      maxOrders: MAX_ORDERS,
      maxDirectorTurns: MAX_DIRECTOR_TURNS,
    });
  });

  it("is pure: the workbench is not mutated", () => {
    const wb = makeWb({ config: cfg, costUsd: 11, orders: orders(3) });
    const copy = structuredClone(wb);
    decideBudget(wb);
    expect(wb).toEqual(copy);
  });
});

describe("applyRaise", () => {
  const limits: BudgetLimits = { hardCapUsd: 10, maxOrders: 200, maxDirectorTurns: 150 };

  const accepted: { name: string; raise: BudgetRaise; limits: BudgetLimits }[] = [
    {
      name: "the hard cap alone",
      raise: { hardCapUsd: 25 },
      limits: { ...limits, hardCapUsd: 25 },
    },
    {
      name: "the order limit alone",
      raise: { maxOrders: 300 },
      limits: { ...limits, maxOrders: 300 },
    },
    {
      name: "the turn limit alone",
      raise: { maxDirectorTurns: 151 },
      limits: { ...limits, maxDirectorTurns: 151 },
    },
    {
      name: "a fractional hard cap just above",
      raise: { hardCapUsd: 10.01 },
      limits: { ...limits, hardCapUsd: 10.01 },
    },
    {
      name: "all three",
      raise: { hardCapUsd: 20, maxOrders: 400, maxDirectorTurns: 300 },
      limits: { hardCapUsd: 20, maxOrders: 400, maxDirectorTurns: 300 },
    },
  ];

  it.each(accepted)("accepts $name", ({ raise, limits: next }) => {
    expect(applyRaise(limits, raise)).toEqual({ ok: true, limits: next });
  });

  const refused: { name: string; raise: BudgetRaise; reason: RegExp }[] = [
    { name: "an empty raise", raise: {}, reason: /at least one/ },
    {
      name: "only undefined fields",
      raise: { hardCapUsd: undefined, maxOrders: undefined },
      reason: /at least one/,
    },
    {
      name: "a hard cap equal to the current",
      raise: { hardCapUsd: 10 },
      reason: /hard cap.*above/,
    },
    { name: "a lower hard cap", raise: { hardCapUsd: 5 }, reason: /hard cap.*above/ },
    {
      name: "an order limit equal to the current",
      raise: { maxOrders: 200 },
      reason: /order limit/,
    },
    { name: "a lower order limit", raise: { maxOrders: 100 }, reason: /order limit/ },
    {
      name: "a turn limit equal to the current",
      raise: { maxDirectorTurns: 150 },
      reason: /turn limit/,
    },
    { name: "a lower turn limit", raise: { maxDirectorTurns: 1 }, reason: /turn limit/ },
    { name: "a fractional order limit", raise: { maxOrders: 250.5 }, reason: /whole number/ },
    { name: "a fractional turn limit", raise: { maxDirectorTurns: 160.5 }, reason: /whole number/ },
    { name: "NaN", raise: { hardCapUsd: Number.NaN }, reason: /number/ },
    { name: "Infinity", raise: { maxOrders: Number.POSITIVE_INFINITY }, reason: /number/ },
    {
      name: "one good field beside one that is not higher",
      raise: { hardCapUsd: 50, maxOrders: 200 },
      reason: /order limit/,
    },
  ];

  it.each(refused)("refuses $name", ({ raise, reason }) => {
    const r = applyRaise(limits, raise);
    expect(r.ok).toBe(false);
    expect(r).toMatchObject({ reason: expect.stringMatching(reason) });
  });

  it("does not mutate the limits it is given", () => {
    const copy = { ...limits };
    applyRaise(limits, { hardCapUsd: 99 });
    expect(limits).toEqual(copy);
  });
});

describe("continued limits (stored in wb.limits, WO12.B9b)", () => {
  const cfg = makeConfig({ softCapUsd: 5, hardCapUsd: 10 });

  it.each([
    ["cost", { costUsd: 10 }, "Budget limit cost: 15.00.", { hardCapUsd: 15 }],
    [
      "orders",
      { orders: orders(MAX_ORDERS) },
      `Budget limit orders: ${MAX_ORDERS + 50}.`,
      { maxOrders: MAX_ORDERS + 50 },
    ],
    [
      "turns",
      { turns: turns(Array.from({ length: MAX_DIRECTOR_TURNS }, () => 0)) },
      `Budget limit turns: ${MAX_DIRECTOR_TURNS + 30}.`,
      { maxDirectorTurns: MAX_DIRECTOR_TURNS + 30 },
    ],
  ] as const)("continueStep lifts the %s limit one step", (which, over, text, lifted) => {
    const wb = makeWb({ config: cfg, ...over });
    const step = continueStep(wb);
    expect(step).toMatchObject({ which, limits: lifted });
    expect(step?.text.startsWith(text)).toBe(true);
    const next = makeWb({ config: cfg, ...over, limits: step?.limits });
    expect(budgetLimits(next)).toMatchObject(lifted);
    expect(decideBudget(next)).not.toHaveProperty("pause");
  });

  it("continueStep is undefined when nothing is at its limit", () => {
    expect(continueStep(makeWb({ config: cfg }))).toBeUndefined();
  });

  it("an overshoot steps from what was used, not from the limit", () => {
    // Limit $10, spent $16: the next pause is at $21, not at $15 (which would re-pause at once).
    const cost = continueStep(makeWb({ config: cfg, costUsd: 16 }));
    expect(cost).toMatchObject({ which: "cost", limit: 21, limits: { hardCapUsd: 21 } });
    const many = continueStep(makeWb({ config: cfg, orders: orders(MAX_ORDERS + 7) }));
    expect(many).toMatchObject({ which: "orders", limit: MAX_ORDERS + 7 + 50 });
  });

  it("a continued limit does not hide the others", () => {
    const wb = makeWb({
      config: cfg,
      costUsd: 10,
      orders: orders(MAX_ORDERS),
      limits: { hardCapUsd: 15, maxOrders: MAX_ORDERS, maxDirectorTurns: MAX_DIRECTOR_TURNS },
    });
    expect(decideBudget(wb)).toMatchObject({ pause: "budget", which: "orders" });
    // The next continue lifts the orders and keeps the earlier cost step.
    expect(continueStep(wb)?.limits).toEqual({
      hardCapUsd: 15,
      maxOrders: MAX_ORDERS + 50,
      maxDirectorTurns: MAX_DIRECTOR_TURNS,
    });
  });

  it("engine messages no longer change the limits: they are display text only", () => {
    const wb = makeWb({
      config: cfg,
      messages: [
        {
          seq: 1,
          from: "engine",
          to: "director",
          kind: "heads-up",
          text: "Budget limit orders: 999. x",
        },
      ],
    });
    expect(budgetLimits(wb)).toEqual({
      hardCapUsd: 10,
      maxOrders: MAX_ORDERS,
      maxDirectorTurns: MAX_DIRECTOR_TURNS,
    });
  });
});

describe("the one rule for a failed run's cost (Z-fix3)", () => {
  const cut = (kind: ConstructorParameters<typeof ProviderError>[0], costUsd?: number) =>
    new ProviderError(kind, "x", undefined, undefined, costUsd);

  it("a reported cost stands, $0 included; a rate limit or sign-in costs $0", () => {
    expect(failedRunCost(cut("exited", 0.3), 1)).toBe(0.3);
    expect(failedRunCost(cut("rate-limited", 0), 1)).toBe(0);
    expect(failedRunCost(cut("exited", 0), 1)).toBe(0);
    expect(failedRunCost(cut("rate-limited"), 1)).toBe(0);
    expect(failedRunCost(cut("not-signed-in"), 1)).toBe(0);
    expect(failedRunCost(cut("not-installed"), 1)).toBe(0);
  });

  it("a run cut off before it reported is charged its whole limit; a non-provider bug nothing", () => {
    for (const kind of ["cancelled", "timeout", "exited", "bad-output"] as const) {
      expect(failedRunCost(cut(kind), 0.7), kind).toBe(0.7);
    }
    expect(failedRunCost(Object.assign(new Error("a"), { name: "AbortError" }), 0.7)).toBe(0.7);
    expect(failedRunCost(Object.assign(new Error("w"), { name: "WatchdogError" }), 0.7)).toBe(0.7);
    expect(failedRunCost(new Error("a bug"), 0.7)).toBe(0);
  });

  it("three parallel runs on one share near the cap never hold or spend more than the share", async () => {
    const budget = createRunBudget(1);
    const limits: number[] = [];
    let peakHeld = 0;
    const gates: (() => void)[] = [];
    /** A runaway run: it spends its whole limit, once all three have started. */
    const runaway = (limitUsd: number) => {
      limits.push(limitUsd);
      peakHeld = Math.max(
        peakHeld,
        limits.reduce((a, b) => a + b, 0),
      );
      return new Promise<{ costUsd: number }>((r) => gates.push(() => r({ costUsd: limitUsd })));
    };
    const runs = [0.6, 0.6, 0.6].map((l) => runOnShare(budget, l, runaway));
    // The third finds the share fully held by the two in flight: it never starts.
    expect(limits).toEqual([0.6, 0.4]);
    expect(budget.left()).toBe(0);
    for (const g of gates) g();
    const settled = await Promise.allSettled(runs);
    expect(settled.map((r) => r.status)).toEqual(["fulfilled", "fulfilled", "rejected"]);
    expect(peakHeld).toBeLessThanOrEqual(1 + 1e-9);
    expect(budget.spentUsd).toBeCloseTo(1, 9);
    expect(budget.left()).toBe(0);
  });

  it("a cut-off run on a share is charged its limit; a reported $0 counts as reported", async () => {
    const budget = createRunBudget(1);
    await expect(
      runOnShare(budget, 0.3, async () => {
        throw Object.assign(new Error("aborted"), { name: "AbortError" });
      }),
    ).rejects.toThrow();
    expect(budget.spentUsd).toBeCloseTo(0.3, 9);
    const zero = createRunBudget(1);
    await expect(
      runOnShare(zero, 0.3, async () => {
        throw cut("rate-limited", 0);
      }),
    ).rejects.toThrow();
    expect(zero).toMatchObject({ spentUsd: 0, reported: true });
    expect(zero.left()).toBe(1);
  });
});
