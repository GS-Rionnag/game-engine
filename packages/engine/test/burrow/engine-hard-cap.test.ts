/**
 * Z-fix / Z-fix2: the hard $ cap is hard. Every provider spend goes through a reservation under the cap: each order run
 * and each Director turn reserves its share of what is left (`min(limit, cap − spent − the live reservations)`) before
 * it starts, and waits (or the turn is skipped) when that share would be under `MIN_RUN_BUDGET_USD`. A reservation is
 * keyed by the run and held until the run settled and its cost was recorded — also when its order was canceled
 * meanwhile. A run cut off before it reported anything (a watchdog kill, the app dying) is charged its whole share.
 */
import { fileURLToPath } from "node:url";
import {
  type DatasetWorld,
  type DirectorTurn,
  type EngineEvent,
  type OrderSpec,
  ProviderError,
} from "@ce/contracts";
import { loadDataset } from "@ce/world";
import { beforeAll, describe, expect, it } from "vitest";
import {
  type BotExecutor,
  type BotRunOutcome,
  type BotRunRequest,
  type BurrowEngine,
  createBurrowEngine,
  createChecksRunner,
  type DirectorRunner,
  fold,
  type JournalRecord,
  type RunBudget,
} from "../../src/burrow";
import { createRunBudget } from "../../src/burrow/budgets";
import { indexDataset } from "../../src/checks";
import { fakeBuildChecks, STUDIO_CARDS } from "../fixtures/studio-runner";
import { FakeClock, makeConfig } from "./helpers";

const FIXTURE = fileURLToPath(
  new URL("../../../world/test/fixtures/mini-dataset", import.meta.url),
);
let mini: DatasetWorld;
beforeAll(async () => {
  mini = (await loadDataset(FIXTURE)).world;
});

/** What a run does once it started. */
type Behaviour =
  /** Waits for `releaseAll`, then spends everything it was allowed (a runaway run) and completes. */
  | { kind: "spend-all" }
  /** Waits for `releaseAll`, then crashes having reported `spend`. */
  | { kind: "crash"; spend: number }
  /** Never shows activity and never reports a cent: the watchdog kills it (a CLI killed before its result). */
  | { kind: "hang" }
  /** Works until aborted; then takes until `releaseAll` to die, reporting `spend` on the way out. */
  | { kind: "slow-death"; spend: number }
  /** Waits for `releaseAll`, then fails with `error`; `reportZero`: its provider run reported $0 first. */
  | { kind: "fail"; error: () => unknown; reportZero?: boolean };

interface Started {
  id: string;
  capUsd: number;
  /** Live runs' shares at the moment this one started (its own included). */
  heldUsd: number;
}

const assessment = { satisfied: false, progressing: true, looping: false, note: "on track" };
const SAY: DirectorTurn = { assessment: { ...assessment, note: "waiting" } };
const aborted = () => Object.assign(new Error("aborted"), { name: "AbortError" });

function harness(o: {
  hardCapUsd: number;
  roleBudget: number;
  plan: Record<string, Behaviour>;
  /** The Director's per-turn limit (the engine reserves it) and what each turn spends. */
  director?: { budgetUsd: number; spend: number };
  resumeFrom?: readonly JournalRecord[];
  /** An executor from before Z-fix (no `budgetOf`): its journal has none of the new fields. */
  legacy?: boolean;
  /** Write-ahead probes: called for every synced append; the append resolves when the promise does. */
  fsync?: (r: JournalRecord) => Promise<void> | undefined;
  /** What happened, in order: synced appends and spawns (`spawn o-1`, `spawn director`). */
  log?: string[];
}) {
  const clock = new FakeClock(0);
  const started: Started[] = [];
  const live = new Map<string, number>();
  const release = new Map<string, () => void>();
  const done = (req: BotRunRequest): BotRunOutcome => ({
    kind: "done",
    report: { summary: "The bridge lore.", cards: [] },
    costUsd: req.budget?.spentUsd ?? 0,
  });
  const executor: BotExecutor = {
    ...(o.legacy ? {} : { budgetOf: () => o.roleBudget }),
    async run(req) {
      const id = req.order.id;
      const b = req.budget ?? (o.legacy ? createRunBudget(o.roleBudget) : undefined);
      if (!b) throw new Error("no budget handed in");
      live.set(id, b.capUsd);
      o.log?.push(`spawn ${id}`);
      started.push({ id, capUsd: b.capUsd, heldUsd: [...live.values()].reduce((x, y) => x + y) });
      const how = o.plan[id] ?? { kind: "spend-all" };
      try {
        if (how.kind === "hang") {
          await new Promise<void>((_, reject) =>
            req.signal.addEventListener("abort", () => reject(aborted())),
          );
        }
        req.onActivity();
        if (how.kind === "slow-death") {
          await new Promise<void>((r) => req.signal.addEventListener("abort", () => r()));
          await new Promise<void>((r) => release.set(id, r));
          b.spend(how.spend);
          throw aborted();
        }
        await new Promise<void>((r) => release.set(id, r));
        if (how.kind === "fail") {
          if (how.reportZero) b.open(b.left()).settle(0);
          throw how.error();
        }
        if (how.kind === "crash") {
          b.spend(how.spend);
          throw new ProviderError("exited", "the CLI crashed", undefined, undefined, how.spend);
        }
        b.spend(b.left());
        return done(req);
      } finally {
        live.delete(id);
      }
    },
  };
  const ids = Object.keys(o.plan);
  const ordersTurn: DirectorTurn = {
    assessment,
    spawn: ids.map((_, i) => ({ type: "archivist" as const, name: `Ash${i}` })),
    orders: ids.map((id, i): OrderSpec => ({ id, to: `archivist-${i + 1}`, task: "Gather lore." })),
  };
  /**
   * Runs a test queues for the Director (after the first turn, which hires and orders): a turn, a failed run, or a run
   * that never returns (the app dies mid-turn).
   */
  const queued: (DirectorTurn | "fail" | "hang")[] = [];
  const directorCalls: { capUsd?: number }[] = [];
  const runner = async (_s: unknown, _signal: AbortSignal, budget?: RunBudget) => {
    o.log?.push("spawn director");
    directorCalls.push(budget !== undefined ? { capUsd: budget.capUsd } : {});
    // A real CLI stops at its --max-budget-usd: a turn spends at most what it was given.
    if (o.director && budget) budget.spend(Math.min(o.director.spend, budget.left()));
    if (directorCalls.length === 1 && o.resumeFrom === undefined) return ordersTurn;
    const next = queued.shift() ?? SAY;
    if (next === "hang") return new Promise<DirectorTurn>(() => {});
    if (next === "fail") throw new ProviderError("exited", "the Director's CLI crashed");
    return next;
  };
  const director: DirectorRunner = o.director
    ? Object.assign(runner, { budgetUsd: o.director.budgetUsd })
    : runner;
  const records: JournalRecord[] = [];
  const events: EngineEvent[] = [];
  let engine: BurrowEngine | undefined;
  const build = fakeBuildChecks(() => engine?.workbench(), []);
  engine = createBurrowEngine({
    executor,
    director,
    journal: {
      append: async (r, opts) => {
        records.push(r);
        const synced = opts?.sync ? o.fsync?.(r) : undefined;
        if (synced) await synced;
      },
    },
    clock,
    resources: { snapshot: () => ({ at: clock.now(), freeMemMb: 16_000, cpus: 8 }) },
    memo: { get: async () => undefined, put: async () => {} },
    pidLedger: { record: async () => {}, remove: async () => {} },
    checks: createChecksRunner({ clock, build }),
    dataset: { index: indexDataset(mini), worldSummary: "The mini world." },
    studio: { keys: build.keys, cards: () => STUDIO_CARDS },
    onEvent: (e) => events.push(e),
    config: { newBuildId: () => "b-cap" },
  });
  if (o.resumeFrom) {
    records.push(...o.resumeFrom);
    engine.resume(o.resumeFrom);
  } else {
    engine.start(
      "a lantern on the old bridge",
      makeConfig({ critics: "off", softCapUsd: o.hardCapUsd, hardCapUsd: o.hardCapUsd }),
    );
  }
  const e = engine;
  return {
    engine: e,
    started,
    records,
    events,
    queued,
    directorCalls,
    wb: () => {
      const w = e.workbench();
      if (!w) throw new Error("no workbench");
      return w;
    },
    /** Lets every run that is waiting for it go on. */
    releaseAll: () => {
      for (const [id, r] of release) {
        release.delete(id);
        r();
      }
    },
    run: async (ms: number, step = 100) => {
      for (let t = 0; t < ms; t += step) {
        clock.advance(step);
        for (let i = 0; i < 4; i++) await new Promise<void>((r) => setImmediate(r));
      }
    },
    stop: async () => {
      e.cancel();
      await e.done;
    },
  };
}

const actions = (records: readonly JournalRecord[]) =>
  records.flatMap((r) => ("a" in r ? [r.a] : []));

describe("the hard cap is hard (Z-fix)", () => {
  it("runs started near the cap never hold more than is left under it; then the build pauses at the cap", async () => {
    const h = harness({
      hardCapUsd: 2,
      roleBudget: 1.5,
      plan: { "o-1": { kind: "spend-all" }, "o-2": { kind: "spend-all" } },
    });
    await h.run(15_000);
    expect(h.started.map((s) => s.capUsd)).toEqual([1.5, 0.5]);
    for (const s of h.started) expect(s.heldUsd).toBeLessThanOrEqual(2 + 1e-9);
    // The shares are journaled on order.start (a run in flight on resume is charged them).
    const starts = actions(h.records).filter((a) => a.t === "order.start");
    expect(starts.map((a) => (a.t === "order.start" ? a.budgetUsd : 0))).toEqual([1.5, 0.5]);

    h.releaseAll();
    await h.run(5_000);
    expect(h.wb().costUsd).toBeCloseTo(2, 9);
    expect(h.wb().crew.paused?.reason).toBe("budget");
    expect(fold(h.records)).toEqual(h.wb());
    await h.stop();
  });

  it("a crashed run's spend counts and its reservation is released: the waiting order starts with the rest", async () => {
    const h = harness({
      hardCapUsd: 2,
      roleBudget: 2,
      plan: { "o-1": { kind: "crash", spend: 0.4 }, "o-2": { kind: "spend-all" } },
    });
    await h.run(15_000);
    expect(h.started.map((s) => [s.id, s.capUsd])).toEqual([["o-1", 2]]);
    expect(h.wb().orders["o-2"]?.state).toBe("admitted");
    h.releaseAll();
    await h.run(15_000);
    expect(h.wb().orders["o-1"]?.costUsd).toBeCloseTo(0.4, 9);
    expect(h.started.find((s) => s.id === "o-2")?.capUsd).toBeCloseTo(1.6, 9);
    for (const s of h.started) expect(s.heldUsd).toBeLessThanOrEqual(2 + 1e-9);
    expect(fold(h.records)).toEqual(h.wb());
    await h.stop();
  });
});

describe("the hard cap is hard, round 2 (Z-fix2)", () => {
  it("a watchdog kill of a run that reported nothing charges its whole share", async () => {
    const h = harness({
      hardCapUsd: 2,
      roleBudget: 0.6,
      plan: { "o-1": { kind: "hang" } },
    });
    await h.run(10_000);
    expect(h.started.map((s) => [s.id, s.capUsd])).toEqual([["o-1", 0.6]]);
    // Past the watchdog's start window: killed before it reported a cent, so it is charged all $0.60.
    await h.run(40_000, 500);
    expect(h.wb().orders["o-1"]?.costUsd).toBeCloseTo(0.6, 9);
    expect(h.wb().costUsd).toBeGreaterThanOrEqual(0.6 - 1e-9);
    const retry = actions(h.records).find((a) => a.t === "order.retry");
    expect(retry).toMatchObject({ kind: "watchdog", costUsd: 0.6 });
    expect(fold(h.records)).toEqual(h.wb());
    await h.stop();
  });

  it("a cancel mid-run keeps the run's reservation until it settles, then records what it spent", async () => {
    const h = harness({
      hardCapUsd: 2,
      roleBudget: 2,
      plan: { "o-1": { kind: "slow-death", spend: 0.25 }, "o-2": { kind: "spend-all" } },
    });
    await h.run(15_000);
    expect(h.started.map((s) => s.id)).toEqual(["o-1"]);
    // The Director cancels o-1; its run is aborted but takes a while to die.
    h.queued.push({ assessment, cancel: ["o-1"] });
    h.engine.message("Stop the lore order, please.");
    await h.run(10_000);
    expect(h.wb().orders["o-1"]?.state).toBe("canceled");
    // Still held: o-2 may not start on o-1's share while o-1's run is alive.
    expect(h.started.map((s) => s.id)).toEqual(["o-1"]);
    expect(h.wb().orders["o-2"]?.state).toBe("admitted");

    h.releaseAll();
    await h.run(10_000);
    // Its $0.25 is recorded on the canceled order (order.cost), and o-2 gets the rest.
    expect(actions(h.records)).toContainEqual({ t: "order.cost", orderId: "o-1", costUsd: 0.25 });
    expect(h.wb().orders["o-1"]?.costUsd).toBeCloseTo(0.25, 9);
    expect(h.started.find((s) => s.id === "o-2")?.capUsd).toBeCloseTo(1.75, 9);
    expect(fold(h.records)).toEqual(h.wb());
    await h.stop();
  });

  it("a Director turn reserves its share and records its cost on director.turn; Director plus orders stay under the cap", async () => {
    const h = harness({
      hardCapUsd: 1,
      roleBudget: 0.62,
      director: { budgetUsd: 0.6, spend: 0.3 },
      plan: { "o-1": { kind: "spend-all" } },
    });
    await h.run(15_000);
    // The first turn reserved $0.60 and spent $0.30, recorded on its director.turn (and in the build's cost).
    expect(h.directorCalls[0]?.capUsd).toBeCloseTo(0.6, 9);
    const turns = actions(h.records).filter((a) => a.t === "director.turn");
    expect(turns[0]).toMatchObject({ costUsd: 0.3 });
    // Its reservation went once its cost was recorded: o-1 got its full $0.62 of the $0.70 left.
    expect(h.started.map((s) => s.capUsd)).toEqual([0.62]);
    // Every later turn got at most what o-1 left: $0.08.
    for (const c of h.directorCalls.slice(1)) {
      expect(c.capUsd ?? 0).toBeLessThanOrEqual(1 - 0.3 - 0.62 + 1e-9);
    }
    h.releaseAll();
    await h.run(30_000, 500);
    // Director turns plus the runaway order: never over the cap.
    expect(h.wb().costUsd).toBeLessThanOrEqual(1 + 1e-9);
    expect(h.wb().costUsd).toBeGreaterThanOrEqual(0.92 - 1e-9);
    expect(fold(h.records)).toEqual(h.wb());
    await h.stop();
  });

  it("a Director turn is skipped while less than the minimum is left to reserve", async () => {
    const h = harness({
      hardCapUsd: 1,
      roleBudget: 0.97,
      director: { budgetUsd: 0.6, spend: 0 },
      plan: { "o-1": { kind: "spend-all" } },
    });
    await h.run(15_000);
    // o-1 holds $0.97 of $1: $0.03 is left, under the minimum: a customer message wakes no Director run.
    expect(h.started.map((s) => s.capUsd)).toEqual([0.97]);
    const calls = h.directorCalls.length;
    h.engine.message("How is it going?");
    await h.run(10_000);
    expect(h.directorCalls.length).toBe(calls);
    await h.stop();
  });

  it("on resume, a run that was in flight is charged its whole share", async () => {
    const first = harness({
      hardCapUsd: 2,
      roleBudget: 0.7,
      plan: { "o-1": { kind: "spend-all" } },
    });
    await first.run(15_000);
    expect(first.wb().orders["o-1"]?.state).toBe("running");
    // The app dies here: the journal as it stands, o-1 in flight with a $0.70 share.
    const journal = [...first.records];
    const h = harness({
      hardCapUsd: 2,
      roleBudget: 0.7,
      plan: { "o-1": { kind: "spend-all" } },
      resumeFrom: journal,
    });
    await h.run(1_000);
    const end = actions(h.records).find(
      (a) => a.t === "order.end" && a.orderId === "o-1" && a.to === "interrupted",
    );
    expect(end).toMatchObject({ costUsd: 0.7 });
    expect(h.wb().orders["o-1"]?.costUsd).toBeCloseTo(0.7, 9);
    expect(h.wb().costUsd).toBeGreaterThanOrEqual(0.7 - 1e-9);
    expect(fold(h.records)).toEqual(h.wb());
    await h.stop();
    await first.stop();
  });
});

describe("the hard cap is hard, round 3 (Z-fix3)", () => {
  it("a rate-limited run is charged $0, and a provider-reported $0 is known (no full-share charge, no pause)", async () => {
    const h = harness({
      hardCapUsd: 2,
      roleBudget: 1.5,
      plan: {
        "o-1": { kind: "fail", error: () => new ProviderError("rate-limited", "429") },
        "o-2": {
          kind: "fail",
          reportZero: true,
          error: () => new ProviderError("exited", "overloaded", undefined, undefined, 0),
        },
      },
    });
    await h.run(15_000);
    h.releaseAll();
    await h.run(2_000);
    expect(h.wb().orders["o-1"]?.costUsd).toBe(0);
    expect(h.wb().orders["o-2"]?.costUsd).toBe(0);
    expect(h.wb().costUsd).toBe(0);
    expect(h.wb().crew.paused?.reason).not.toBe("budget");
    await h.stop();
  });

  it("a failed Director turn's cost is recorded on director.failed", async () => {
    const h = harness({
      hardCapUsd: 5,
      roleBudget: 0.5,
      director: { budgetUsd: 0.6, spend: 0.2 },
      plan: { "o-1": { kind: "spend-all" } },
    });
    await h.run(15_000);
    const before = h.wb().costUsd;
    // The next turn's two runs both fail (each spent $0.20): one director.failed carrying $0.40.
    h.queued.push("fail", "fail");
    h.engine.message("Anything new?");
    await h.run(10_000);
    const failed = actions(h.records).filter((a) => a.t === "director.failed");
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({ costUsd: 0.4 });
    expect(h.wb().costUsd).toBeGreaterThanOrEqual(before + 0.4 - 1e-9);
    expect(fold(h.records)).toEqual(h.wb());
    await h.stop();
  });

  it("at build end, a run still in flight is charged its whole share and settled", async () => {
    const h = harness({ hardCapUsd: 2, roleBudget: 0.7, plan: { "o-1": { kind: "spend-all" } } });
    await h.run(15_000);
    expect(h.wb().orders["o-1"]?.state).toBe("running");
    await h.stop();
    const end = actions(h.records).find((a) => a.t === "order.end" && a.orderId === "o-1");
    expect(end).toMatchObject({ to: "canceled", costUsd: 0.7, settled: true });
    expect(h.wb().orders["o-1"]?.budgetUsd).toBeUndefined();
    expect(h.wb().costUsd).toBeCloseTo(0.7, 9);
  });

  it("on resume after a crash mid-Director-turn, the turn is charged its whole share", async () => {
    const first = harness({
      hardCapUsd: 3,
      roleBudget: 0.5,
      director: { budgetUsd: 0.6, spend: 0.1 },
      plan: { "o-1": { kind: "spend-all" } },
    });
    await first.run(15_000);
    first.queued.push("hang");
    first.engine.message("What next?");
    await first.run(5_000);
    // The app dies now: the turn's director.start is journaled, its end never is.
    const journal = [...first.records];
    expect(fold(journal).directorShareUsd).toBeCloseTo(0.6, 9);
    const before = fold(journal).costUsd;
    const h = harness({
      hardCapUsd: 3,
      roleBudget: 0.5,
      director: { budgetUsd: 0.6, spend: 0.1 },
      plan: { "o-1": { kind: "spend-all" } },
      resumeFrom: journal,
    });
    await h.run(500);
    const charged = actions(h.records).find(
      (a) => a.t === "director.failed" && a.reason === "the app restarted mid-turn",
    );
    expect(charged).toMatchObject({ costUsd: 0.6 });
    expect(h.wb().directorShareUsd).toBeUndefined();
    expect(h.wb().costUsd).toBeGreaterThanOrEqual(before + 0.6 - 1e-9);
    await h.stop();
    await first.stop();
  });

  it("on resume after a crash between a cancel and its order.cost, the canceled order's share is charged", async () => {
    const first = harness({
      hardCapUsd: 3,
      roleBudget: 0.8,
      plan: { "o-1": { kind: "slow-death", spend: 0.25 } },
    });
    await first.run(15_000);
    first.queued.push({ assessment, cancel: ["o-1"] });
    first.engine.message("Stop the lore order, please.");
    // Just after the cancel (later the idle crew would stall and end the build).
    await first.run(3_000);
    // The app dies now: o-1 is canceled, its run never settled, no order.cost was written.
    const journal = [...first.records];
    expect(fold(journal).orders["o-1"]).toMatchObject({ state: "canceled", budgetUsd: 0.8 });
    expect(actions(journal).some((a) => a.t === "order.cost")).toBe(false);
    const h = harness({
      hardCapUsd: 3,
      roleBudget: 0.8,
      plan: { "o-1": { kind: "spend-all" } },
      resumeFrom: journal,
    });
    await h.run(500);
    expect(actions(h.records)).toContainEqual({ t: "order.cost", orderId: "o-1", costUsd: 0.8 });
    expect(h.wb().orders["o-1"]).toMatchObject({ state: "canceled", costUsd: 0.8 });
    expect(h.wb().orders["o-1"]?.budgetUsd).toBeUndefined();
    await h.stop();
    await first.stop();
  });

  it("an old journal without the new fields replays and resumes without any charge", async () => {
    const first = harness({
      hardCapUsd: 2,
      roleBudget: 0.5,
      legacy: true,
      plan: { "o-1": { kind: "spend-all" } },
    });
    await first.run(15_000);
    const journal = [...first.records];
    const text = JSON.stringify(journal);
    for (const field of [
      "budgetUsd",
      "settled",
      "director.start",
      "order.cost",
      "directorShareUsd",
    ]) {
      expect(text).not.toContain(field);
    }
    expect(fold(journal).orders["o-1"]?.state).toBe("running");
    const h = harness({
      hardCapUsd: 2,
      roleBudget: 0.5,
      legacy: true,
      plan: { "o-1": { kind: "spend-all" } },
      resumeFrom: journal,
    });
    await h.run(500);
    const end = actions(h.records).find((a) => a.t === "order.end" && a.orderId === "o-1");
    expect(end).toMatchObject({ to: "interrupted" });
    expect(end).not.toHaveProperty("costUsd");
    expect(h.wb().costUsd).toBe(0);
    expect(fold(h.records)).toEqual(h.wb());
    await h.stop();
    await first.stop();
  });
});

describe("write-ahead before a spawn (Z-fix4)", () => {
  it("neither the Director's CLI nor an order's is spawned before its start record is fsynced", async () => {
    const log: string[] = [];
    const pending: (() => void)[] = [];
    const h = harness({
      hardCapUsd: 3,
      roleBudget: 0.5,
      director: { budgetUsd: 0.6, spend: 0.1 },
      plan: { "o-1": { kind: "spend-all" } },
      log,
      fsync: (r) => {
        const t = "a" in r ? r.a.t : "";
        if (t !== "director.start" && t !== "order.start") return undefined;
        log.push(`fsync ${t}`);
        return new Promise<void>((done) =>
          pending.push(() => {
            log.push(`synced ${t}`);
            done();
          }),
        );
      },
    });
    // The first turn's director.start is written but its fsync hangs: no Director CLI yet.
    await h.run(5_000);
    expect(log).toEqual(["fsync director.start"]);
    pending.shift()?.();
    await h.run(5_000);
    expect(log.slice(0, 3)).toEqual([
      "fsync director.start",
      "synced director.start",
      "spawn director",
    ]);
    // The turn ordered o-1: its order.start is written, its fsync hangs: no order CLI yet.
    expect(log).toContain("fsync order.start");
    expect(log).not.toContain("spawn o-1");
    const i = pending.length;
    for (const go of pending.splice(0, i)) go();
    await h.run(5_000);
    expect(log.indexOf("spawn o-1")).toBeGreaterThan(log.indexOf("synced order.start"));
    // Every spawn came after the fsync of its own start record.
    let unsyncedDirector = 0;
    let unsyncedOrder = 0;
    for (const line of log) {
      if (line === "fsync director.start") unsyncedDirector++;
      if (line === "synced director.start") unsyncedDirector--;
      if (line === "fsync order.start") unsyncedOrder++;
      if (line === "synced order.start") unsyncedOrder--;
      if (line === "spawn director") expect(unsyncedDirector).toBe(0);
      if (line === "spawn o-1") expect(unsyncedOrder).toBe(0);
    }
    for (const go of pending.splice(0)) go();
    h.releaseAll();
    const stopped = h.stop();
    for (let k = 0; k < 20; k++) {
      for (const go of pending.splice(0)) go();
      await new Promise<void>((r) => setImmediate(r));
    }
    await stopped;
  });
});

describe("a failed run's reason is journaled (Z-L1c)", () => {
  it("order.retry carries the error's message, exit code and stderr tail, redacted", async () => {
    const h = harness({
      hardCapUsd: 2,
      roleBudget: 0.5,
      plan: {
        "o-1": {
          kind: "fail",
          error: () =>
            new ProviderError(
              "exited",
              "Claude exited with code 3, signal SIGTERM",
              "fatal: boom (key sk-ant-abcdefghijklmnop at C:\\Users\\someone\\.claude_work)",
            ),
        },
      },
    });
    await h.run(15_000);
    h.releaseAll();
    await h.run(2_000);
    const retry = actions(h.records).find((a) => a.t === "order.retry");
    expect(retry).toMatchObject({ kind: "crash" });
    const detail = retry && retry.t === "order.retry" ? (retry.detail ?? "") : "";
    expect(detail).toContain("ProviderError: Claude exited with code 3, signal SIGTERM");
    expect(detail).toContain("fatal: boom");
    expect(detail).not.toContain("sk-ant-");
    expect(detail).not.toContain("someone");
    expect(detail).toContain("<home>");
    expect(fold(h.records)).toEqual(h.wb());
    await h.stop();
  });
});

describe("the role's budget is per order, across its runs (Z-L1d)", () => {
  it("a retry draws from what the order's earlier runs left; a spent order fails with the reason", async () => {
    const h = harness({
      hardCapUsd: 10,
      roleBudget: 1,
      plan: { "o-1": { kind: "crash", spend: 0.6 } },
    });
    await h.run(15_000);
    expect(h.started.map((s) => s.capUsd)).toEqual([1]);
    h.releaseAll();
    await h.run(15_000);
    // The retry gets only the $0.40 the first run left of the order's $1, not a fresh $1.
    expect(h.started.map((s) => s.capUsd)).toEqual([1, expect.closeTo(0.4, 9)]);
    h.releaseAll();
    await h.run(30_000);
    const o = h.wb().orders["o-1"];
    expect(o?.state).toBe("failed");
    expect(o?.reason).toMatch(/the order spent its whole budget \(\$1\.20 of \$1\.00\)/);
    expect(h.started).toHaveLength(2);
    expect(fold(h.records)).toEqual(h.wb());
    await h.stop();
  });
});
