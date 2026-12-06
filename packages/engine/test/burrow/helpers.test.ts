import { CREW_CAPS, type DirectorTurn, PER_TYPE_RUNNING_CAPS } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import {
  CREW_CAPS as BURROW_CREW_CAPS,
  PER_TYPE_RUNNING_CAPS as BURROW_PER_TYPE_CAPS,
  type BurrowAction,
  DEFAULT_HARD_CAP_USD,
  DEFAULT_SOFT_CAP_USD,
  DEFAULT_WALL_CLOCK_MS,
  DIRECTOR_DEBOUNCE_MS,
  type DirectorSummary,
  LEDGER_CAP_TOKENS,
  MAX_BOUNCES_PER_SLOT,
  MAX_DIRECTOR_TURNS,
  MAX_ORDERS,
  MAX_QUESTION_CARDS,
  MCP_EXTRA_MB,
  MEM_PER_RUN_MB,
  MEM_RESERVE_MB,
  memoryCap,
  SAME_PREFIX_HOLD_MS,
  SPAWN_STAGGER_MS,
  STALL_FORCE_FINAL_TURNS,
  STALL_NOTICE_TURNS,
  START_WINDOW_MS,
  slotKind,
  WATCHDOG_IDLE_MS,
} from "../../src/burrow";
import {
  FakeClock,
  makeBot,
  makeConfig,
  makeOrder,
  makeRunRequest,
  makeWb,
  ScriptedDirector,
  ScriptedExecutor,
} from "./helpers";

describe("FakeClock", () => {
  it("fires timers in due order, equal due times in scheduling order", () => {
    const clock = new FakeClock(1000);
    const fired: string[] = [];
    clock.setTimer(30, () => fired.push("c"));
    clock.setTimer(10, () => fired.push("a1"));
    clock.setTimer(20, () => fired.push("b"));
    clock.setTimer(10, () => fired.push("a2"));
    clock.advance(25);
    expect(fired).toEqual(["a1", "a2", "b"]);
    expect(clock.now()).toBe(1025);
    clock.advance(5);
    expect(fired).toEqual(["a1", "a2", "b", "c"]);
    expect(clock.now()).toBe(1030);
  });

  it("sets now() to each timer's due time while it fires", () => {
    const clock = new FakeClock();
    const seen: number[] = [];
    clock.setTimer(7, () => seen.push(clock.now()));
    clock.setTimer(3, () => seen.push(clock.now()));
    clock.advance(100);
    expect(seen).toEqual([3, 7]);
    expect(clock.now()).toBe(100);
  });

  it("fires timers scheduled by a firing timer when they fall inside the window", () => {
    const clock = new FakeClock();
    const fired: string[] = [];
    clock.setTimer(5, () => {
      fired.push("outer");
      clock.setTimer(5, () => fired.push("inner"));
      clock.setTimer(0, () => fired.push("now"));
      clock.setTimer(50, () => fired.push("late"));
    });
    clock.advance(10);
    expect(fired).toEqual(["outer", "now", "inner"]);
    expect(clock.pending()).toBe(1);
  });

  it("cancels timers, and cancelling twice or after firing is harmless", () => {
    const clock = new FakeClock();
    const fired: string[] = [];
    const cancelA = clock.setTimer(10, () => fired.push("a"));
    const cancelB = clock.setTimer(5, () => fired.push("b"));
    clock.setTimer(10, () => fired.push("c"));
    cancelA();
    cancelA();
    clock.advance(10);
    cancelB();
    expect(fired).toEqual(["b", "c"]);
    expect(clock.pending()).toBe(0);
  });

  it("a timer can cancel a later timer due at the same time", () => {
    const clock = new FakeClock();
    const fired: string[] = [];
    let cancelSecond = () => {};
    clock.setTimer(10, () => {
      fired.push("first");
      cancelSecond();
    });
    cancelSecond = clock.setTimer(10, () => fired.push("second"));
    clock.advance(10);
    expect(fired).toEqual(["first"]);
  });

  it("rejects negative advance", () => {
    expect(() => new FakeClock().advance(-1)).toThrow();
  });
});

describe("makeWb", () => {
  it("builds an internally consistent empty workbench", () => {
    const wb = makeWb();
    expect(wb.version).toBe(0);
    expect(wb.seq).toBe(0);
    expect(wb.status).toBe("running");
    expect(wb.leases.writers).toEqual({});
    expect(wb.orders).toEqual({});
    expect(wb.bots).toEqual({});
    expect(wb.slots).toEqual({});
    expect(wb.gates).toEqual({});
    expect(wb.turns).toEqual([]);
    expect(wb.questionCards).toEqual({ used: 0, open: false });
    expect(wb.costUsd).toBe(0);
    expect(wb.appliedWrites).toBe(0);
    expect(wb.config.softCapUsd).toBeLessThan(wb.config.hardCapUsd);
    expect(wb.config).toEqual(makeConfig());
  });

  it("applies overrides and never shares mutable state between calls", () => {
    const a = makeWb({ buildId: "b-x", config: makeConfig({ crew: "small" }) });
    expect(a.buildId).toBe("b-x");
    expect(a.config.crew).toBe("small");
    const b = makeWb();
    b.findings.push({} as never);
    (b.leases.writers as Record<string, string>).lore = "o-1";
    expect(makeWb().findings).toEqual([]);
    expect(makeWb().leases.writers).toEqual({});
  });
});

describe("ScriptedExecutor", () => {
  it("returns the scripted outcome per order id and records calls", async () => {
    const exec = new ScriptedExecutor({
      "o-lore": { outcome: { kind: "done", noop: "nothing to add", costUsd: 0.1 } },
      "o-case": [
        { throws: new Error("boom") },
        { outcome: { kind: "declined", reason: "out of scope" } },
      ],
    });
    const lore = makeRunRequest(makeOrder({ id: "o-lore" }));
    const kase = makeRunRequest(makeOrder({ id: "o-case", botType: "planner", slot: "case" }));
    await expect(exec.run(lore)).resolves.toEqual({
      kind: "done",
      noop: "nothing to add",
      costUsd: 0.1,
    });
    await expect(exec.run(kase)).rejects.toThrow("boom");
    await expect(exec.run(kase)).resolves.toEqual({ kind: "declined", reason: "out of scope" });
    expect(exec.calls.map((r) => r.order.id)).toEqual(["o-lore", "o-case", "o-case"]);
  });

  it("errors when an order has no script or its script is exhausted", async () => {
    const exec = new ScriptedExecutor({ "o-1": { outcome: { kind: "done", costUsd: 0 } } });
    await expect(exec.run(makeRunRequest(makeOrder({ id: "o-2" })))).rejects.toThrow(/o-2/);
    await exec.run(makeRunRequest(makeOrder({ id: "o-1" })));
    await expect(exec.run(makeRunRequest(makeOrder({ id: "o-1" })))).rejects.toThrow(/exhausted/);
  });

  it("delays an outcome on the clock and rejects when aborted", async () => {
    const clock = new FakeClock();
    const exec = new ScriptedExecutor(
      {
        "o-slow": { outcome: { kind: "done", costUsd: 0.2 }, delayMs: 100 },
        "o-killed": { outcome: { kind: "done", costUsd: 0 }, delayMs: 100 },
      },
      clock,
    );
    let settled = false;
    const slow = exec.run(makeRunRequest(makeOrder({ id: "o-slow" }))).then((o) => {
      settled = true;
      return o;
    });
    const ctrl = new AbortController();
    const killed = exec.run(makeRunRequest(makeOrder({ id: "o-killed" }), { signal: ctrl.signal }));
    clock.advance(99);
    await Promise.resolve();
    expect(settled).toBe(false);
    ctrl.abort();
    await expect(killed).rejects.toThrow(/abort/i);
    clock.advance(1);
    await expect(slow).resolves.toEqual({ kind: "done", costUsd: 0.2 });
    expect(clock.pending()).toBe(0);
  });

  it("needs a clock to delay", async () => {
    const exec = new ScriptedExecutor({
      "o-1": { outcome: { kind: "done", costUsd: 0 }, delayMs: 5 },
    });
    await expect(exec.run(makeRunRequest(makeOrder({ id: "o-1" })))).rejects.toThrow(/clock/);
  });
});

const turn = (note: string): DirectorTurn => ({
  assessment: { satisfied: false, progressing: true, looping: false, note },
});
const summary = (delta: string): DirectorSummary => ({
  static: "s",
  ledger: "l",
  delta,
  tokens: 3,
});

describe("ScriptedDirector", () => {
  it("returns turns in order, records summaries, and errors when exhausted", async () => {
    const director = new ScriptedDirector([turn("one"), new Error("model down"), turn("two")]);
    const signal = new AbortController().signal;
    await expect(director.run(summary("d1"), signal)).resolves.toEqual(turn("one"));
    await expect(director.run(summary("d2"), signal)).rejects.toThrow("model down");
    await expect(director.run(summary("d3"), signal)).resolves.toEqual(turn("two"));
    await expect(director.run(summary("d4"), signal)).rejects.toThrow(/exhausted/);
    expect(director.summaries.map((s) => s.delta)).toEqual(["d1", "d2", "d3", "d4"]);
    expect(director.remaining).toBe(0);
  });

  it("rejects an already-aborted signal without consuming a turn", async () => {
    const director = new ScriptedDirector([turn("one")]);
    const ctrl = new AbortController();
    ctrl.abort();
    await expect(director.run(summary("d"), ctrl.signal)).rejects.toThrow(/abort/i);
    expect(director.remaining).toBe(1);
  });
});

describe("constants", () => {
  it("matches the B0 calibration", () => {
    expect(MEM_PER_RUN_MB).toBe(600);
    expect(MCP_EXTRA_MB).toBe(150);
    expect(MEM_RESERVE_MB).toBe(1536);
    expect(SPAWN_STAGGER_MS).toBe(300);
    expect(SAME_PREFIX_HOLD_MS).toBe(5000);
    expect(START_WINDOW_MS).toBe(30_000);
    expect(WATCHDOG_IDLE_MS).toEqual({ noTools: 90_000, tools: 300_000 });
    expect(DIRECTOR_DEBOUNCE_MS).toBe(2000);
    expect(LEDGER_CAP_TOKENS).toBe(7000);
  });

  it("matches the spec's budgets", () => {
    expect(MAX_DIRECTOR_TURNS).toBe(150);
    expect(MAX_ORDERS).toBe(200);
    expect(MAX_BOUNCES_PER_SLOT).toBe(2);
    expect(MAX_QUESTION_CARDS).toBe(2);
    expect(STALL_NOTICE_TURNS).toBe(2);
    expect(STALL_FORCE_FINAL_TURNS).toBe(3);
    expect(DEFAULT_SOFT_CAP_USD).toBeGreaterThan(0);
    expect(DEFAULT_HARD_CAP_USD).toBeGreaterThan(DEFAULT_SOFT_CAP_USD);
    expect(DEFAULT_WALL_CLOCK_MS).toBeGreaterThan(0);
  });

  it("memoryCap is floor((free - 1536) / 600), never negative", () => {
    expect(memoryCap(1536)).toBe(0);
    expect(memoryCap(1000)).toBe(0);
    expect(memoryCap(2135)).toBe(0);
    expect(memoryCap(2136)).toBe(1);
    expect(memoryCap(16_000)).toBe(24);
    expect(memoryCap(2286, MEM_PER_RUN_MB + MCP_EXTRA_MB)).toBe(1);
    expect(memoryCap(2285, MEM_PER_RUN_MB + MCP_EXTRA_MB)).toBe(0);
  });

  it("re-exports the contracts' crew and per-type caps", () => {
    expect(BURROW_CREW_CAPS).toBe(CREW_CAPS);
    expect(BURROW_PER_TYPE_CAPS).toBe(PER_TYPE_RUNNING_CAPS);
  });

  it("slotKind parses every slot shape", () => {
    expect(slotKind("lore")).toBe("lore");
    expect(slotKind("case")).toBe("case");
    expect(slotKind("board")).toBe("board");
    expect(slotKind("blueprint")).toBe("blueprint");
    expect(slotKind("report")).toBe("report");
    expect(slotKind("tuning")).toBe("tuning");
    expect(slotKind("dialogue/moth-warden")).toBe("dialogue");
    expect(slotKind("art/p-1")).toBe("art");
  });
});

describe("BurrowAction", () => {
  /** Compile-time: a missing or extra key fails typecheck, so this lists the union exactly. */
  const TAGS = {
    "build.start": true,
    answers: true,
    "customer.message": true,
    "director.turn": true,
    "director.failed": true,
    "bot.spawn": true,
    "bot.retire": true,
    "order.create": true,
    "order.admit": true,
    "order.start": true,
    "order.wait": true,
    "order.complete": true,
    "order.end": true,
    "order.retry": true,
    "order.requeue": true,
    "gate.result": true,
    "canon.result": true,
    "slot.lock": true,
    message: true,
    "crew.pause": true,
    "crew.resume": true,
    "build.finish": true,
    "build.fail": true,
    // Studio (WO12.B0): typed now, ignored by the reducer until B1b/B2 wire them.
    "order.rerun": true,
    "questions.ask": true,
    "brief.propose": true,
    "brief.approve": true,
    "design.set": true,
    "game.write": true,
    "build.result": true,
    "strings.result": true,
    "proof.result": true,
    "fuzz.result": true,
    "tester.report": true,
    "project.import": true,
    "files.engine": true,
    "budget.raise": true,
  } as const satisfies Record<BurrowAction["t"], true>;

  /** Compile-time exhaustiveness: adding a member without a case fails at `never`. */
  function describeAction(a: BurrowAction): string {
    switch (a.t) {
      case "build.start":
      case "answers":
      case "customer.message":
      case "director.turn":
      case "director.failed":
      case "bot.spawn":
      case "bot.retire":
      case "order.create":
      case "order.admit":
      case "order.start":
      case "order.wait":
      case "order.complete":
      case "order.end":
      case "order.retry":
      case "order.requeue":
      case "gate.result":
      case "canon.result":
      case "slot.lock":
      case "message":
      case "crew.pause":
      case "crew.resume":
      case "build.finish":
      case "build.fail":
      case "order.rerun":
      case "questions.ask":
      case "brief.propose":
      case "brief.approve":
      case "design.set":
      case "game.write":
      case "build.result":
      case "strings.result":
      case "proof.result":
      case "fuzz.result":
      case "tester.report":
      case "project.import":
      case "files.engine":
      case "budget.raise":
        return a.t;
      default: {
        const unreachable: never = a;
        return unreachable;
      }
    }
  }

  it("covers every action the split doc and Phase N §2.2 list", () => {
    expect(Object.keys(TAGS)).toHaveLength(37);
    expect(describeAction({ t: "crew.resume" })).toBe("crew.resume");
    expect(describeAction({ t: "order.admit", orderId: "o-1" })).toBe("order.admit");
    expect(
      describeAction({ t: "bot.spawn", bot: makeBot({ id: "scribe-2", type: "scribe" }) }),
    ).toBe("bot.spawn");
    expect(describeAction({ t: "answers", round: 1, answers: [] })).toBe("answers");
    expect(describeAction({ t: "order.rerun", orderId: "o-1", stalePaths: ["src/a.ts"] })).toBe(
      "order.rerun",
    );
  });
});
