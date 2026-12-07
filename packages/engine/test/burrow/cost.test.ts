import type { MakerBotType, OrderState } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import {
  coordinationShare,
  forecast,
  metrics,
  notices,
  type OrderRecord,
  type Workbench,
} from "../../src/burrow";
import { makeConfig, makeOrder, makeWb } from "./helpers";

interface OrdOpts {
  state?: OrderState;
  type?: MakerBotType;
  writes?: OrderRecord["writes"];
  deps?: string[];
  costUsd?: number;
  queuedAt?: number;
  startedAt?: number;
  endedAt?: number;
  noop?: string;
  attachedTo?: string;
}

/** A tester order (it writes nothing) unless told otherwise. */
function ord(id: string, o: OrdOpts = {}): OrderRecord {
  const botType = o.type ?? "tester";
  const base = makeOrder({ id, botType, botId: `${botType}-1` });
  return {
    ...base,
    spec: { ...base.spec, ...(o.deps ? { dependsOn: o.deps } : {}) },
    ...(o.writes ? { writes: o.writes } : {}),
    state: o.state ?? "queued",
    costUsd: o.costUsd ?? 0,
    queuedAt: o.queuedAt ?? 0,
    ...(o.startedAt !== undefined ? { startedAt: o.startedAt } : {}),
    ...(o.endedAt !== undefined ? { endedAt: o.endedAt } : {}),
    ...(o.noop !== undefined ? { noop: o.noop } : {}),
    ...(o.attachedTo !== undefined ? { attachedTo: o.attachedTo } : {}),
  };
}

function wbOf(orders: OrderRecord[], over: Partial<Workbench> = {}): Workbench {
  return makeWb({ orders: Object.fromEntries(orders.map((o) => [o.id, o])), ...over });
}

describe("forecast", () => {
  const medians = { tester: 0.4, artist: 0.8 };

  it("is spent + the median of every non-terminal order", () => {
    const wb = wbOf(
      [
        ord("a", { state: "completed", costUsd: 0.5 }),
        ord("b", { state: "running" }),
        ord("c", { state: "queued", type: "artist" }),
        ord("d", { state: "failed" }),
      ],
      { costUsd: 1.2 },
    );
    const f = forecast(wb, medians);
    expect(f.usd).toBeCloseTo(1.2 + 0.4 + 0.8, 10);
    expect(f.orders).toBe(4);
    expect(f.warn).toBe(false);
  });

  it("gives a type without a median the mean of the known ones", () => {
    const wb = wbOf([ord("a", { type: "coder" })], { costUsd: 0 });
    expect(forecast(wb, medians).usd).toBeCloseTo(0.6, 10);
    expect(forecast(wb, {}).usd).toBe(0);
  });

  it("warns when the forecast passes the soft cap", () => {
    const wb = wbOf([ord("a"), ord("b")], {
      costUsd: 4.5,
      config: makeConfig({ softCapUsd: 5 }),
    });
    const f = forecast(wb, medians);
    expect(f.usd).toBeCloseTo(5.3, 10);
    expect(f.warn).toBe(true);
    expect(forecast({ ...wb, costUsd: 4.1 }, medians).warn).toBe(false); // 4.9 ≤ 5
  });

  it("warns above 25 orders, not at 25", () => {
    const make = (n: number) =>
      wbOf(
        Array.from({ length: n }, (_, i) => ord(`o${i}`, { state: "completed" })),
        { config: makeConfig({ softCapUsd: 100 }) },
      );
    expect(forecast(make(25), medians).warn).toBe(false);
    expect(forecast(make(26), medians).warn).toBe(true);
  });

  it("warns once: false when the caller says it already warned", () => {
    const wb = wbOf([ord("a")], { costUsd: 9, config: makeConfig({ softCapUsd: 5 }) });
    const first = forecast(wb, medians, false);
    expect(first.warn).toBe(true);
    const second = forecast(wb, medians, first.warn);
    expect(second.warn).toBe(false);
    expect(second.usd).toBe(first.usd);
  });
});

describe("metrics", () => {
  it("is all zeros on an empty workbench", () => {
    expect(metrics(makeWb(), 1000)).toEqual({
      criticalPathLen: 0,
      parallelEfficiency: 0,
      queueWaitMs: 0,
      coordinationShare: 0,
    });
  });

  it("computes the four numbers on a small workbench", () => {
    // medium crew: running cap 4. Orders: a done (10 s of work), b running (20 s so far), c waits on b.
    const wb = wbOf(
      [
        ord("a", {
          state: "completed",
          queuedAt: 0,
          startedAt: 1000,
          endedAt: 11_000,
          costUsd: 0.3,
        }),
        ord("b", { state: "running", queuedAt: 0, startedAt: 3000, costUsd: 0.2 }),
        ord("c", { state: "queued", queuedAt: 5000, deps: ["b"] }),
      ],
      { costUsd: 1 },
    );
    const m = metrics(wb, 23_000);
    // Live orders: b → c, so the longest chain is 2.
    expect(m.criticalPathLen).toBe(2);
    // work = 10 000 + 20 000, span = 22 000, cap 4 → 30/22/4.
    expect(m.parallelEfficiency).toBeCloseTo(30_000 / 22_000 / 4, 10);
    // waits: a 1000, b 3000, c still queued 18 000 → mean 22 000/3.
    expect(m.queueWaitMs).toBeCloseTo(22_000 / 3, 10);
    // 0.3 + 0.2 of 1.0 belongs to orders; the other 0.5 is coordination.
    expect(m.coordinationShare).toBeCloseTo(0.5, 10);
  });

  it("keeps efficiency within 0–1 and is 0 before anything started", () => {
    const busy = wbOf(
      Array.from({ length: 8 }, (_, i) => ord(`o${i}`, { state: "running", startedAt: 0 })),
    );
    expect(metrics(busy, 10_000).parallelEfficiency).toBe(1);
    expect(metrics(wbOf([ord("q")]), 10_000).parallelEfficiency).toBe(0);
  });
});

describe("coordinationShare", () => {
  it("is 0 with nothing spent, and never negative when orders outrun the total", () => {
    expect(coordinationShare(makeWb())).toBe(0);
    const wb = wbOf([ord("a", { state: "completed", costUsd: 2 })], { costUsd: 1 });
    expect(coordinationShare(wb)).toBe(0);
  });
});

describe("notices", () => {
  it("has none for a healthy build", () => {
    const wb = wbOf(
      [
        ord("a", { state: "running" }),
        ord("b", { state: "running" }),
        ord("c", { state: "completed", costUsd: 1 }),
      ],
      { costUsd: 1.2 },
    );
    expect(notices(wb)).toEqual([]);
  });

  it("flags serial collapse: ≤ 1 running while ≥ 2 independent orders exist", () => {
    const wb = wbOf([
      ord("a", { state: "running" }),
      ord("b", { state: "queued" }),
      ord("c", { state: "admitted" }),
    ]);
    const out = notices(wb);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(/Only one order is running although 3 independent/);
    expect(notices(wbOf([ord("b"), ord("c")]))[0]).toMatch(/Nothing is running although 2/);
  });

  it("doesn't count blocked orders as independent", () => {
    const dependent = wbOf([ord("a", { state: "running" }), ord("b", { deps: ["a"] })]);
    expect(notices(dependent)).toEqual([]);
    const design = { type: "designer" as const, writes: ["design.md"] };
    const samePath = wbOf([
      ord("a", { ...design, state: "running" }),
      ord("b", design),
      ord("c", design),
    ]);
    // b and c compete for the path a is already writing: nothing independent.
    const held = [{ glob: "design.md", order: "a" }];
    expect(notices({ ...samePath, leases: { held } })).toEqual([]);
    // Two queued orders sharing one free path count once.
    expect(notices(wbOf([ord("b", design), ord("c", design)]))).toEqual([]);
    // A dependency on a completed order doesn't block.
    const done = wbOf([ord("a", { state: "completed" }), ord("b", { deps: ["a"] }), ord("c")]);
    expect(notices(done)).toHaveLength(1);
  });

  it("stays quiet while the crew is paused or can only run one order", () => {
    const orders = [ord("b"), ord("c")];
    expect(notices(wbOf(orders, { crew: { paused: { reason: "quota", waits: 1 } } }))).toEqual([]);
    expect(notices(wbOf(orders, { config: makeConfig({ crew: "small" }) }))).toHaveLength(1);
  });

  it("flags spurious parallelism: ≥ 2 empty or duplicate results", () => {
    const one = wbOf([ord("a", { state: "completed", noop: "nothing to change" })]);
    expect(notices(one)).toEqual([]);
    const two = wbOf([
      ord("a", { state: "completed", noop: "nothing to change" }),
      ord("b", { state: "completed", attachedTo: "c" }),
      ord("c", { state: "completed" }),
    ]);
    const out = notices(two);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(/2 orders finished without adding anything new/);
  });

  it("flags coordination above 35% of spend", () => {
    const orders = [ord("a", { state: "completed", costUsd: 0.6 })];
    const high = notices(wbOf(orders, { costUsd: 1 })); // 40% coordination
    expect(high).toHaveLength(1);
    expect(high[0]).toMatch(/Coordination takes 40% of the spend/);
    expect(notices(wbOf(orders, { costUsd: 0.9 }))).toEqual([]); // 33%
    // Not before an order has completed, nor on a trivial spend.
    expect(notices(wbOf([ord("a", { state: "running", costUsd: 0.1 })], { costUsd: 1 }))).toEqual(
      [],
    );
    expect(notices(wbOf([ord("a", { state: "completed" })], { costUsd: 0.2 }))).toEqual([]);
  });

  it("lists notices in a fixed order: collapse, spurious, coordination", () => {
    const wb = wbOf(
      [
        ord("a", { state: "completed", noop: "x", costUsd: 0.1 }),
        ord("b", { state: "completed", attachedTo: "a" }),
        ord("c"),
        ord("d"),
      ],
      { costUsd: 1 },
    );
    const out = notices(wb);
    expect(out).toHaveLength(3);
    expect(out[0]).toMatch(/independent orders/);
    expect(out[1]).toMatch(/without adding anything new/);
    expect(out[2]).toMatch(/Coordination/);
  });
});
