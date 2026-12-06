import type { CrewSize, MakerBotType, OrderId, OrderState } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import {
  criticalPath,
  MCP_EXTRA_MB,
  MEM_PER_RUN_MB,
  MEM_RESERVE_MB,
  type OrderRecord,
  RENDERER_LANE_CAP,
  runCap,
  SAME_PREFIX_HOLD_MS,
  type SchedulerInput,
  SPAWN_STAGGER_MS,
  schedule,
  slotHeld,
  type Workbench,
} from "../../src/burrow";
import { makeConfig, makeOrder, makeWb } from "./helpers";

const NOW = 100_000;
/** Free memory that fits exactly `n` normal runs. */
const freeFor = (n: number) => MEM_RESERVE_MB + n * MEM_PER_RUN_MB;

interface OrdOpts {
  state?: OrderState;
  type?: MakerBotType;
  slot?: OrderRecord["slot"];
  deps?: OrderId[];
  priority?: number;
  queuedAt?: number;
  prefixKey?: string;
}

/** An order with its own slot and prefix key unless told otherwise; critics write no slot. */
function ord(id: string, o: OrdOpts = {}): OrderRecord {
  const botType = o.type ?? "archivist";
  const base = makeOrder({ id, botType, botId: `${botType}-1` });
  return {
    ...base,
    spec: {
      ...base.spec,
      ...(o.deps ? { dependsOn: o.deps } : {}),
      ...(o.priority !== undefined ? { priority: o.priority } : {}),
    },
    state: o.state ?? "queued",
    slot: o.slot !== undefined ? o.slot : botType === "critic" ? null : `dialogue/${id}`,
    queuedAt: o.queuedAt ?? 0,
    prefixKey: o.prefixKey ?? id,
  };
}

/** A workbench holding `orders`; admitted/running/input-required ones hold their write lease. */
function wbOf(orders: OrderRecord[], crew: CrewSize = "large"): Workbench {
  const writers: Record<string, OrderId> = {};
  for (const o of orders) {
    if (o.slot && ["admitted", "running", "input-required"].includes(o.state))
      writers[o.slot] = o.id;
  }
  return makeWb({
    config: makeConfig({ crew }),
    orders: Object.fromEntries(orders.map((o) => [o.id, o])),
    leases: { writers },
  });
}

function inp(wb: Workbench, over: Partial<SchedulerInput> = {}): SchedulerInput {
  return {
    wb,
    now: NOW,
    res: { at: NOW, freeMemMb: 64_000, cpus: 16 },
    throttle: Number.POSITIVE_INFINITY,
    prefix: {},
    lastSpawnAt: Number.NEGATIVE_INFINITY,
    mcpOrders: new Set(),
    ...over,
  };
}

describe("scheduler: waits", () => {
  it("dependency: waits until every dependsOn is completed", () => {
    const wb = wbOf([ord("a"), ord("b", { deps: ["a"] })]);
    const r = schedule(inp(wb));
    expect(r.admit).toEqual(["a"]);
    expect(r.waits).toEqual({ b: "dependency" });

    const done = wbOf([ord("a", { state: "completed" }), ord("b", { deps: ["a"] })]);
    expect(schedule(inp(done)).admit).toEqual(["b"]);
  });

  it("dependency: a failed, canceled or unknown dependency still waits", () => {
    const wb = wbOf([ord("a", { state: "failed" }), ord("b", { deps: ["a", "ghost"] })]);
    expect(schedule(inp(wb)).waits).toEqual({ b: "dependency" });
  });

  it("scope: a write slot leased by another order blocks admission", () => {
    const wb = wbOf([
      ord("a", { state: "running", slot: "lore" }),
      ord("b", { slot: "lore" }),
      ord("c"),
    ]);
    const r = schedule(inp(wb));
    expect(r.waits).toEqual({ b: "scope" });
    expect(r.admit).toEqual(["c"]);
  });

  it("scope: two queued orders for one slot — only the better-ranked is admitted", () => {
    const wb = wbOf([
      ord("a", { slot: "case", queuedAt: 5 }),
      ord("b", { slot: "case", queuedAt: 1 }),
    ]);
    const r = schedule(inp(wb));
    expect(r.admit).toEqual(["b"]);
    expect(r.waits).toEqual({ a: "scope" });
  });

  it("scope: orders without a write slot (critics) are never scope-blocked", () => {
    const wb = wbOf([ord("c1", { type: "critic" }), ord("c2", { type: "critic" })]);
    expect(schedule(inp(wb)).admit).toEqual(["c1", "c2"]);
  });

  it("quota: the throttle caps running orders", () => {
    const wb = wbOf([ord("a", { state: "running" }), ord("b")]);
    const r = schedule(inp(wb, { throttle: 1 }));
    expect(r.admit).toEqual([]);
    expect(r.waits).toEqual({ b: "quota" });
    expect(schedule(inp(wb, { throttle: 0 })).waits).toEqual({ b: "quota" });
    expect(schedule(inp(wb, { throttle: 2 })).admit).toEqual(["b"]);
  });

  it("memory: free memory caps running orders", () => {
    const wb = wbOf([ord("a", { state: "running" }), ord("b")]);
    const tight = schedule(inp(wb, { res: { at: NOW, freeMemMb: freeFor(1), cpus: 16 } }));
    expect(tight.waits).toEqual({ b: "memory" });
    const roomy = schedule(inp(wb, { res: { at: NOW, freeMemMb: freeFor(2), cpus: 16 } }));
    expect(roomy.admit).toEqual(["b"]);
  });

  it("memory: the CPU cap (⌊cpus/2⌋) and the crew cap wait as 'memory' (machine capacity)", () => {
    const wb = wbOf([ord("a", { state: "running" }), ord("b")]);
    expect(schedule(inp(wb, { res: { at: NOW, freeMemMb: 64_000, cpus: 2 } })).waits).toEqual({
      b: "memory",
    });
    const small = wbOf(
      [ord("a", { state: "running" }), ord("a2", { state: "running" }), ord("b")],
      "small",
    );
    expect(schedule(inp(small)).waits).toEqual({ b: "memory" });
  });

  it("memory: an MCP order needs 750 MB per run, a plain one 600", () => {
    const wb = wbOf([ord("m"), ord("p")]);
    const res = { at: NOW, freeMemMb: MEM_RESERVE_MB + MEM_PER_RUN_MB + 10, cpus: 16 };
    expect(MEM_PER_RUN_MB + MCP_EXTRA_MB).toBe(750);
    const r = schedule(inp(wb, { res, mcpOrders: new Set(["m"]) }));
    expect(r.waits).toEqual({ m: "memory" });
    expect(r.admit).toEqual(["p"]);
  });

  it("per-type cap: a 4th scribe waits while other types still run", () => {
    const wb = wbOf([
      ord("s1", { type: "scribe", state: "running" }),
      ord("s2", { type: "scribe", state: "running" }),
      ord("s3", { type: "scribe", state: "running" }),
      ord("s4", { type: "scribe" }),
      ord("a1"),
    ]);
    const r = schedule(inp(wb));
    expect(r.waits).toEqual({ s4: "memory" });
    expect(r.admit).toEqual(["a1"]);
  });

  it("per-type cap: admitted orders count against the cap too", () => {
    const wb = wbOf([
      ord("i1", { type: "inspector", state: "admitted" }),
      ord("i2", { type: "inspector" }),
    ]);
    expect(schedule(inp(wb)).waits).toEqual({ i2: "memory" });
  });

  it("renderer lane: at most 2 critics at once, the third waits 'renderer'", () => {
    expect(RENDERER_LANE_CAP).toBe(2);
    const wb = wbOf([
      ord("c1", { type: "critic", state: "running" }),
      ord("c2", { type: "critic", state: "running" }),
      ord("c3", { type: "critic" }),
      ord("a1"),
    ]);
    const r = schedule(inp(wb));
    expect(r.waits).toEqual({ c3: "renderer" });
    expect(r.admit).toEqual(["a1"]);
  });

  it("renderer lane: critics queued together are admitted two at a time", () => {
    const wb = wbOf([1, 2, 3].map((n) => ord(`c${n}`, { type: "critic", queuedAt: n })));
    const r = schedule(inp(wb));
    expect(r.admit).toEqual(["c1", "c2"]);
    expect(r.waits).toEqual({ c3: "renderer" });
  });

  it("input-required orders keep their lease but do not use a run slot", () => {
    const wb = wbOf([ord("a", { state: "input-required", slot: "lore" }), ord("b")], "small");
    expect(schedule(inp(wb, { throttle: 1 })).admit).toEqual(["b"]);
    const blocked = wbOf([
      ord("a", { state: "input-required", slot: "lore" }),
      ord("b", { slot: "lore" }),
    ]);
    expect(schedule(inp(blocked)).waits).toEqual({ b: "scope" });
  });
});

describe("scheduler: crew paused", () => {
  it.each(["quota", "auth", "customer"] as const)(
    "paused for %s: nothing is admitted or started",
    (reason) => {
      const wb = wbOf([ord("a", { state: "admitted" }), ord("b"), ord("c", { deps: ["b"] })]);
      wb.crew.paused = { reason, waits: 0 };
      const r = schedule(inp(wb));
      expect(r.admit).toEqual([]);
      expect(r.start).toEqual([]);
      expect(r.waits).toEqual({ a: "quota", b: "quota", c: "quota" });
    },
  );

  it("wakes at resumesAt when the pause has one", () => {
    const wb = wbOf([ord("a")]);
    wb.crew.paused = { reason: "quota", resumesAt: NOW + 60_000, waits: 1 };
    expect(schedule(inp(wb)).wakeAt).toBe(NOW + 60_000);
    wb.crew.paused = { reason: "auth", waits: 0 };
    expect(schedule(inp(wb)).wakeAt).toBeUndefined();
  });
});

describe("scheduler: dispatch order", () => {
  /** Memory for exactly one run: only the top-ranked order is admitted. */
  const one = { at: NOW, freeMemMb: freeFor(1), cpus: 16 };

  it("critical path first", () => {
    const wb = wbOf([
      ord("lone", { priority: 9, queuedAt: 0 }),
      ord("root", { priority: 0, queuedAt: 50 }),
      ord("mid", { deps: ["root"] }),
      ord("leaf", { deps: ["mid"] }),
    ]);
    expect(schedule(inp(wb, { res: one })).admit).toEqual(["root"]);
  });

  it("then Director priority", () => {
    const wb = wbOf([
      ord("a", { priority: 3, queuedAt: 0 }),
      ord("b", { priority: 8, queuedAt: 50 }),
      ord("c", { priority: 5, queuedAt: 10 }),
    ]);
    expect(schedule(inp(wb, { res: one })).admit).toEqual(["b"]);
  });

  it("an order without a priority ranks as 5", () => {
    const wb = wbOf([ord("a", { priority: 4 }), ord("b"), ord("c", { priority: 6, queuedAt: 99 })]);
    const r = schedule(inp(wb, { res: { at: NOW, freeMemMb: freeFor(2), cpus: 16 } }));
    expect(r.admit).toEqual(["c", "b"]);
  });

  it("then age (older queuedAt first)", () => {
    const wb = wbOf([
      ord("a", { queuedAt: 30 }),
      ord("b", { queuedAt: 10 }),
      ord("c", { queuedAt: 20 }),
    ]);
    expect(schedule(inp(wb, { res: one })).admit).toEqual(["b"]);
  });

  it("start picks the best-ranked admitted order, even an older admitted one", () => {
    const wb = wbOf([
      ord("old", { state: "admitted", queuedAt: 1 }),
      ord("hot", { priority: 9, queuedAt: 50 }),
    ]);
    const r = schedule(inp(wb));
    expect(r.admit).toEqual(["hot"]);
    expect(r.start).toEqual(["hot"]);
  });
});

describe("scheduler: spawn stagger", () => {
  const three = () =>
    wbOf([
      ord("a", { type: "archivist", queuedAt: 1 }),
      ord("b", { type: "planner", queuedAt: 2 }),
      ord("c", { type: "scribe", queuedAt: 3 }),
    ]);

  it("starts at most one order per call; wakeAt is one stagger later", () => {
    const r = schedule(inp(three()));
    expect(r.admit).toEqual(["a", "b", "c"]);
    expect(r.start).toEqual(["a"]);
    expect(r.wakeAt).toBe(NOW + SPAWN_STAGGER_MS);
  });

  it("starts nothing within 300 ms of lastSpawnAt, and says when to come back", () => {
    const r = schedule(inp(three(), { lastSpawnAt: NOW - 100 }));
    expect(r.admit).toEqual(["a", "b", "c"]);
    expect(r.start).toEqual([]);
    expect(r.wakeAt).toBe(NOW - 100 + SPAWN_STAGGER_MS);
  });

  it("starts exactly at the end of the stagger", () => {
    expect(schedule(inp(three(), { lastSpawnAt: NOW - SPAWN_STAGGER_MS })).start).toEqual(["a"]);
    expect(schedule(inp(three(), { lastSpawnAt: NOW - SPAWN_STAGGER_MS + 1 })).start).toEqual([]);
  });

  it("an already-admitted order starts on a later call", () => {
    const wb = wbOf([ord("a", { state: "admitted" }), ord("b", { state: "admitted" })]);
    const r = schedule(inp(wb));
    expect(r.admit).toEqual([]);
    expect(r.start).toEqual(["a"]);
  });

  it("no wakeAt when nothing is waiting to start", () => {
    const r = schedule(inp(wbOf([ord("a", { state: "running" })])));
    expect(r.start).toEqual([]);
    expect(r.wakeAt).toBeUndefined();
  });

  it("a stagger with only one candidate left that just started needs no wakeAt", () => {
    const r = schedule(inp(wbOf([ord("a")])));
    expect(r.start).toEqual(["a"]);
    expect(r.wakeAt).toBeUndefined();
  });
});

describe("scheduler: same-prefix hold", () => {
  const leader = ord("lead", { state: "running", prefixKey: "P" });
  const sibling = () => ord("sib", { prefixKey: "P", queuedAt: 5 });
  const other = () => ord("other", { type: "planner" });
  const mk = () => wbOf([leader, sibling(), other()]);

  it("a sibling waits (as 'dependency') while the leader has no first event; others go on", () => {
    const startedAt = NOW - 1000;
    const r = schedule(inp(mk(), { prefix: { P: { leader: "lead", startedAt } } }));
    expect(r.waits).toEqual({ sib: "dependency" });
    expect(r.admit).toEqual(["other"]);
    expect(r.wakeAt).toBe(startedAt + SAME_PREFIX_HOLD_MS);
  });

  it("is released by the leader's first stream event", () => {
    const prefix = { P: { leader: "lead", startedAt: NOW - 1000, firstEventAt: NOW - 400 } };
    const r = schedule(inp(mk(), { prefix }));
    expect(r.waits).toEqual({});
    expect(r.admit).toEqual(["other", "sib"]);
  });

  it("is released 5 s after the leader started, not before", () => {
    const at = (age: number) =>
      schedule(inp(mk(), { prefix: { P: { leader: "lead", startedAt: NOW - age } } }));
    expect(at(SAME_PREFIX_HOLD_MS - 1).waits).toEqual({ sib: "dependency" });
    expect(at(SAME_PREFIX_HOLD_MS).admit).toEqual(["other", "sib"]);
  });

  it("is released when the leader already ended", () => {
    const ended = wbOf([{ ...leader, state: "failed" }, sibling()]);
    const r = schedule(inp(ended, { prefix: { P: { leader: "lead", startedAt: NOW - 100 } } }));
    expect(r.admit).toEqual(["sib"]);
  });

  it("holds an admitted sibling at start, not just at admission", () => {
    const wb = wbOf([leader, { ...sibling(), state: "admitted" }]);
    const r = schedule(inp(wb, { prefix: { P: { leader: "lead", startedAt: NOW - 1000 } } }));
    expect(r.start).toEqual([]);
    expect(r.waits).toEqual({ sib: "dependency" });
  });

  it("an order is never held by its own prefix entry", () => {
    const wb = wbOf([ord("a", { prefixKey: "P" })]);
    const r = schedule(inp(wb, { prefix: { P: { leader: "a", startedAt: NOW - 10 } } }));
    expect(r.admit).toEqual(["a"]);
  });

  it("two siblings queued together: one leads, the other waits for it", () => {
    const wb = wbOf([
      ord("a", { prefixKey: "P", queuedAt: 1 }),
      ord("b", { prefixKey: "P", queuedAt: 2 }),
      ord("c", { prefixKey: "Q", queuedAt: 3 }),
    ]);
    const r = schedule(inp(wb));
    expect(r.admit).toEqual(["a", "c"]);
    expect(r.waits).toEqual({ b: "dependency" });
    expect(r.start).toEqual(["a"]);
  });
});

describe("runCap", () => {
  it("is the min of crew running cap, ⌊cpus/2⌋, memory cap and throttle", () => {
    const base = inp(wbOf([], "medium"));
    expect(runCap(base)).toBe(4);
    expect(runCap(inp(wbOf([], "large")))).toBe(8);
    expect(runCap(inp(wbOf([], "small")))).toBe(2);
    expect(runCap({ ...base, res: { at: NOW, freeMemMb: 64_000, cpus: 6 } })).toBe(3);
    expect(runCap({ ...base, res: { at: NOW, freeMemMb: freeFor(1), cpus: 16 } })).toBe(1);
    expect(runCap({ ...base, res: { at: NOW, freeMemMb: 100, cpus: 16 } })).toBe(0);
    expect(runCap({ ...base, throttle: 1 })).toBe(1);
  });

  it("never drops below 1 for CPUs alone (a 1-CPU machine must still run)", () => {
    expect(runCap(inp(wbOf([]), { res: { at: NOW, freeMemMb: 64_000, cpus: 1 } }))).toBe(1);
  });

  it("uses the 750 MB run size for an MCP order", () => {
    const i = inp(wbOf([]), {
      res: { at: NOW, freeMemMb: MEM_RESERVE_MB + 2400, cpus: 32 },
      mcpOrders: new Set(["m"]),
    });
    expect(runCap(i)).toBe(4); // 2400 / 600
    expect(runCap(i, "m")).toBe(3); // ⌊2400 / 750⌋
  });
});

describe("slotHeld", () => {
  it("returns the holder of a leased slot, or undefined", () => {
    const wb = makeWb({ leases: { writers: { lore: "o-1" } } });
    expect(slotHeld(wb, "lore")).toBe("o-1");
    expect(slotHeld(wb, "case")).toBeUndefined();
  });
});

describe("criticalPath", () => {
  it("is the length of the longest chain of live dependents (itself included)", () => {
    // r → a → c → d ;  r → b ;  x alone
    const wb = wbOf([
      ord("r"),
      ord("a", { deps: ["r"] }),
      ord("b", { deps: ["r"] }),
      ord("c", { deps: ["a"] }),
      ord("d", { deps: ["c", "b"] }),
      ord("x"),
    ]);
    expect(criticalPath(wb)).toEqual({ r: 4, a: 3, b: 2, c: 2, d: 1, x: 1 });
  });

  it("ignores finished dependents and tolerates cycles and unknown dependencies", () => {
    const wb = wbOf([
      ord("a"),
      ord("done", { state: "completed", deps: ["a"] }),
      ord("p", { deps: ["q", "ghost"] }),
      ord("q", { deps: ["p"] }),
    ]);
    const cp = criticalPath(wb);
    expect(cp.a).toBe(1);
    expect(cp.done).toBeUndefined();
    expect(cp.p).toBeGreaterThanOrEqual(1);
    expect(cp.q).toBeGreaterThanOrEqual(1);
  });
});

describe("determinism", () => {
  it("same input → equal output, and the input is not mutated", () => {
    const wb = wbOf([
      ord("a", { queuedAt: 3 }),
      ord("b", { deps: ["a"], queuedAt: 1 }),
      ord("c", { type: "critic", queuedAt: 2 }),
      ord("d", { prefixKey: "P", queuedAt: 4 }),
      ord("e", { prefixKey: "P", queuedAt: 5 }),
    ]);
    const input = inp(wb, { lastSpawnAt: NOW - 50, mcpOrders: new Set(["a"]) });
    const before = JSON.stringify(input.wb);
    const r1 = schedule(input);
    const r2 = schedule(input);
    expect(r2).toEqual(r1);
    expect(JSON.stringify(r1)).toBe(JSON.stringify(r2));
    expect(JSON.stringify(input.wb)).toBe(before);
  });

  it("the order of keys in wb.orders does not change the result", () => {
    const orders = [
      ord("a", { queuedAt: 1 }),
      ord("b", { queuedAt: 1 }),
      ord("c", { queuedAt: 1 }),
    ];
    const fwd = schedule(inp(wbOf(orders)));
    const rev = schedule(inp(wbOf([...orders].reverse())));
    expect(rev).toEqual(fwd);
  });
});
