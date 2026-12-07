/**
 * Z-fix: the hard $ cap is hard. Each order reserves its share of what is left under the cap when it starts
 * (`min(budgetOf(role), cap − spent − the running orders' reservations)`), its provider runs spend from that share,
 * an order whose share would be under `MIN_RUN_BUDGET_USD` waits, and the reservation is released once the order's
 * cost is recorded — also when the run crashed or was killed (that spend counts too).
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
  fold,
  type JournalRecord,
} from "../../src/burrow";
import { indexDataset } from "../../src/checks";
import { fakeBuildChecks, STUDIO_CARDS } from "../fixtures/studio-runner";
import { FakeClock, makeConfig, ScriptedDirector } from "./helpers";

const FIXTURE = fileURLToPath(
  new URL("../../../world/test/fixtures/mini-dataset", import.meta.url),
);
let mini: DatasetWorld;
beforeAll(async () => {
  mini = (await loadDataset(FIXTURE)).world;
});

/** What a run does once it started: spend some of its share, then finish, crash or hang. */
type Behaviour =
  | { kind: "spend-all" }
  | { kind: "crash"; spend: number }
  | { kind: "hang"; spend: number };

interface Started {
  id: string;
  capUsd: number;
  /** Running orders' shares at the moment this one started (its own included). */
  heldUsd: number;
}

function harness(o: { hardCapUsd: number; roleBudget: number; plan: Record<string, Behaviour> }) {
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
    budgetOf: () => o.roleBudget,
    async run(req) {
      const id = req.order.id;
      const b = req.budget;
      if (!b) throw new Error("no budget handed in");
      live.set(id, b.capUsd);
      started.push({ id, capUsd: b.capUsd, heldUsd: [...live.values()].reduce((x, y) => x + y) });
      const how = o.plan[id] ?? { kind: "spend-all" };
      try {
        if (how.kind !== "hang") req.onActivity();
        if (how.kind === "hang") {
          // Never shows activity: the watchdog kills it. A killed CLI's reported spend still counts.
          b.spend(how.spend);
          await new Promise<void>((_, reject) =>
            req.signal.addEventListener("abort", () =>
              reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
            ),
          );
        }
        await new Promise<void>((r) => release.set(id, r));
        if (how.kind === "crash") {
          b.spend(how.spend);
          throw new ProviderError("exited", "the CLI crashed", undefined, undefined, how.spend);
        }
        // A runaway run: it spends everything it was allowed.
        b.spend(b.left());
        return done(req);
      } finally {
        live.delete(id);
      }
    },
  };
  const spawn = Object.keys(o.plan).map((_, i) => ({
    type: "archivist" as const,
    name: `Ash${i}`,
  }));
  const orders: OrderSpec[] = Object.keys(o.plan).map((id, i) => ({
    id,
    to: `archivist-${i + 1}`,
    task: "Gather the lore.",
  }));
  const turn: DirectorTurn = {
    assessment: { satisfied: false, progressing: true, looping: false, note: "on track" },
    spawn,
    orders,
  };
  const say: DirectorTurn = {
    assessment: { satisfied: false, progressing: true, looping: false, note: "waiting" },
  };
  const director = new ScriptedDirector([turn, say, say, say, say, say]);
  const records: JournalRecord[] = [];
  const events: EngineEvent[] = [];
  let engine: BurrowEngine | undefined;
  const build = fakeBuildChecks(() => engine?.workbench(), []);
  engine = createBurrowEngine({
    executor,
    director: director.run,
    journal: { append: async (r) => void records.push(r) },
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
  engine.start(
    "a lantern on the old bridge",
    makeConfig({ critics: "off", softCapUsd: o.hardCapUsd, hardCapUsd: o.hardCapUsd }),
  );
  const e = engine;
  return {
    engine: e,
    started,
    records,
    events,
    wb: () => {
      const w = e.workbench();
      if (!w) throw new Error("no workbench");
      return w;
    },
    /** Lets every run that is waiting for it finish (or crash). */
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
  };
}

describe("the hard cap is hard (Z-fix)", () => {
  it("runs started near the cap never hold more than is left under it; then the build pauses at the cap", async () => {
    const h = harness({
      hardCapUsd: 2,
      roleBudget: 1.5,
      plan: { "o-1": { kind: "spend-all" }, "o-2": { kind: "spend-all" } },
    });
    await h.run(15_000);
    // The first gets its role's whole budget, the second only what is left under the cap.
    expect(h.started.map((s) => s.capUsd)).toEqual([1.5, 0.5]);
    for (const s of h.started) expect(s.heldUsd).toBeLessThanOrEqual(2 + 1e-9);

    // Both runaway runs spend all they were allowed: together exactly the cap, never past it.
    h.releaseAll();
    await h.run(5_000);
    expect(h.wb().costUsd).toBeCloseTo(2, 9);
    expect(h.wb().costUsd).toBeLessThanOrEqual(2 + 1e-9);
    expect(h.started).toHaveLength(2);
    expect(h.wb().crew.paused?.reason).toBe("budget");
    expect(fold(h.records)).toEqual(h.wb());
    h.engine.cancel();
    await h.engine.done;
  });

  it("a crashed run's spend counts and its reservation is released: the waiting order starts with the rest", async () => {
    const h = harness({
      hardCapUsd: 2,
      roleBudget: 2,
      plan: { "o-1": { kind: "crash", spend: 0.4 }, "o-2": { kind: "spend-all" } },
    });
    await h.run(15_000);
    // o-1 holds the whole cap: o-2 is admitted but waits (its share would be $0).
    expect(h.started.map((s) => [s.id, s.capUsd])).toEqual([["o-1", 2]]);
    expect(h.wb().orders["o-2"]?.state).toBe("admitted");
    h.releaseAll();
    await h.run(15_000);
    // o-1's crash recorded its $0.40; o-2 then started with what is left (o-1's retry waits behind it).
    expect(h.wb().orders["o-1"]?.costUsd).toBeCloseTo(0.4, 9);
    const o2 = h.started.find((s) => s.id === "o-2");
    expect(o2?.capUsd).toBeCloseTo(1.6, 9);
    for (const s of h.started) expect(s.heldUsd).toBeLessThanOrEqual(2 + 1e-9);
    h.releaseAll();
    await h.run(5_000);
    expect(h.wb().costUsd).toBeLessThanOrEqual(2 + 1e-9);
    expect(fold(h.records)).toEqual(h.wb());
    h.engine.cancel();
    await h.engine.done;
  });

  it("a killed run (watchdog) releases its reservation; what it spent counts", async () => {
    const h = harness({
      hardCapUsd: 2,
      roleBudget: 2,
      plan: { "o-1": { kind: "hang", spend: 0.3 }, "o-2": { kind: "spend-all" } },
    });
    await h.run(10_000);
    expect(h.started.map((s) => s.id)).toEqual(["o-1"]);
    // Past the watchdog's start window: o-1 is killed (and retried); its reservation is released and its $0.30
    // counts, so the next run to start (o-1's retry or o-2) gets the rest of the cap.
    await h.run(40_000, 500);
    expect(h.wb().orders["o-1"]?.costUsd).toBeCloseTo(0.3, 9);
    expect(h.wb().costUsd).toBeCloseTo(0.3, 9);
    expect(h.started).toHaveLength(2);
    expect(h.started[1]?.capUsd).toBeCloseTo(1.7, 9);
    for (const s of h.started) expect(s.heldUsd).toBeLessThanOrEqual(2 + 1e-9);
    expect(fold(h.records)).toEqual(h.wb());
    h.engine.cancel();
    await h.engine.done;
  });
});
