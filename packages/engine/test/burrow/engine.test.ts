import { fileURLToPath } from "node:url";
import {
  type DatasetWorld,
  type DirectorTurn,
  type EngineEvent,
  type OrderSpec,
  ProviderError,
} from "@ce/contracts";
import { bySlug, loadDataset, search } from "@ce/world";
import { beforeAll, describe, expect, it } from "vitest";
import {
  type BotExecutor,
  type BotRunOutcome,
  type BotRunRequest,
  type BurrowAction,
  type BurrowConfig,
  type BurrowEngine,
  createBurrowEngine,
  createChecksRunner,
  type DatasetLookup,
  fold,
  type JournalRecord,
  type ResultMemo,
  type Workbench,
} from "../../src/burrow";
import { indexDataset } from "../../src/checks";
import { fakeBuildChecks, STUDIO_CARDS } from "../fixtures/studio-runner";
import {
  FakeClock,
  makeConfig,
  ScriptedDirector,
  ScriptedExecutor,
  type ScriptStep,
} from "./helpers";

const FIXTURE = fileURLToPath(
  new URL("../../../world/test/fixtures/mini-dataset", import.meta.url),
);

let mini: DatasetWorld;
beforeAll(async () => {
  mini = (await loadDataset(FIXTURE)).world;
});

// ── Harness ─────────────────────────────────────────────────────────────────────────────────────

interface Harness {
  engine: BurrowEngine;
  clock: FakeClock;
  director: ScriptedDirector;
  calls: ScriptedExecutor["calls"];
  events: EngineEvent[];
  records: JournalRecord[];
  synced: number[];
  dropped: { a: BurrowAction; error: unknown }[];
}

/**
 * A studio engine with a scripted executor (scripts by order id, else by bot type) that reports activity at
 * once, a scripted Director, an in-memory journal and memo, and the real checks runner over the mini
 * dataset with the studio runner's fake build checks. Before a brief approval only Archivist orders pass the
 * brief gate, so the scripted turns here order archivists.
 */
function harness(opts: {
  turns: (DirectorTurn | Error)[];
  script?: Record<string, ScriptStep | ScriptStep[]>;
  byType?: Record<string, BotRunOutcome>;
  config?: Partial<BurrowConfig>;
  /** The executor's per-type profile (absent: the engine's default rule). */
  profile?: BotExecutor["profile"];
  /** Called at the start of every run (e.g. to report rate events). */
  onRun?: (req: BotRunRequest) => void;
  freeMemMb?: number;
  lookup?: DatasetLookup;
}): Harness {
  const clock = new FakeClock(0);
  const scripted = new ScriptedExecutor(opts.script ?? {}, clock);
  const executor: BotExecutor = {
    ...(opts.profile ? { profile: opts.profile } : {}),
    run(req) {
      req.onActivity();
      opts.onRun?.(req);
      const fallback = opts.byType?.[req.order.botType];
      if (!opts.script?.[req.order.id] && fallback) {
        scripted.calls.push(req);
        return Promise.resolve(fallback);
      }
      return scripted.run(req);
    },
  };
  const director = new ScriptedDirector(opts.turns);
  const records: JournalRecord[] = [];
  const synced: number[] = [];
  const events: EngineEvent[] = [];
  const dropped: Harness["dropped"] = [];
  const store = new Map<string, BotRunOutcome>();
  const memo: ResultMemo = {
    get: async (k) => store.get(k),
    put: async (k, o) => {
      store.set(k, o);
    },
  };
  let engine: BurrowEngine | undefined;
  const wbOf = (): Workbench | undefined => engine?.workbench();
  const build = fakeBuildChecks(wbOf, []);
  const checks = createChecksRunner({ clock, build });
  engine = createBurrowEngine({
    executor,
    director: director.run,
    journal: {
      append: async (r, o) => {
        records.push(r);
        if (o?.sync) synced.push(r.seq);
      },
    },
    clock,
    resources: {
      snapshot: () => ({ at: clock.now(), freeMemMb: opts.freeMemMb ?? 16_000, cpus: 8 }),
    },
    memo,
    pidLedger: { record: async () => {}, remove: async () => {} },
    checks,
    dataset: {
      index: indexDataset(mini),
      worldSummary: "The mini world: a bridge, a lantern.",
      ...(opts.lookup ? { lookup: opts.lookup } : {}),
    },
    studio: { keys: build.keys, cards: () => STUDIO_CARDS },
    onEvent: (e) => events.push(e),
    config: { newBuildId: () => "b-1", onDropped: (a, error) => dropped.push({ a, error }) },
  });
  engine.start("a lantern on the old bridge", makeConfig({ critics: "off", ...opts.config }));
  return { engine, clock, director, calls: scripted.calls, events, records, synced, dropped };
}

/** Lets every pending promise chain settle (in-memory journal, executor, checks). */
async function flush(): Promise<void> {
  for (let i = 0; i < 4; i++) await new Promise<void>((r) => setImmediate(r));
}

/** Advances the fake clock in small steps, settling promises after each. */
async function run(h: Harness, ms: number, step = 50): Promise<void> {
  await flush();
  for (let t = 0; t < ms; t += step) {
    h.clock.advance(Math.min(step, ms - t));
    await flush();
  }
}

const ofType = <T extends EngineEvent["type"]>(h: Harness, type: T) =>
  h.events.filter((e): e is Extract<EngineEvent, { type: T }> => e.type === type);

// ── Scripted content ────────────────────────────────────────────────────────────────────────────

const ASSESS = { satisfied: false, progressing: true, looping: false, note: "on track" };
const turn = (over: Partial<DirectorTurn> = {}): DirectorTurn => ({
  assessment: ASSESS,
  ...over,
});
const order = (id: string, to: string, extra: Partial<OrderSpec> = {}): OrderSpec => ({
  id,
  to,
  task: `Gather lore for ${id}.`,
  ...extra,
});
/** A lore card for a dataset slug. */
const card = (id: string) => ({
  id,
  type: "landmark" as const,
  name: id,
  oneLiner: `About ${id}.`,
  fields: {},
  related: [],
});
const lore = (...slugs: string[]): BotRunOutcome => ({
  kind: "done",
  report: { summary: "The lore.", cards: slugs.map(card) },
  costUsd: 0.05,
});
const LORE = lore("old-bridge-landmark");

const T_LORE = turn({
  spawn: [{ type: "archivist", name: "Ash" }],
  orders: [order("o-lore", "archivist-1")],
});
/** Two more lore orders for the same archivist, ready together. */
const T_PLAN = turn({
  orders: [order("o-case", "archivist-1"), order("o-board", "archivist-1")],
});

// ── Tests ───────────────────────────────────────────────────────────────────────────────────────

describe("createBurrowEngine", () => {
  it("starts at most one order per stagger window", async () => {
    const h = harness({
      turns: [T_LORE, T_PLAN, turn({ say: "Waiting." })],
      script: {
        "o-lore": { outcome: LORE },
        "o-case": { outcome: LORE },
        "o-board": { outcome: LORE },
      },
    });
    await run(h, 5_000);
    const starts = ofType(h, "order.started").map((e) => Date.parse(e.at));
    expect(starts).toHaveLength(3);
    for (let i = 1; i < starts.length; i++) {
      expect((starts[i] as number) - (starts[i - 1] as number)).toBeGreaterThanOrEqual(300);
    }
    // The two later orders were ready together: the second waited exactly one stagger window.
    expect((starts[2] as number) - (starts[1] as number)).toBe(300);
    h.engine.cancel();
    await h.engine.done;
  });

  it("a customer message during in-flight orders cancels nothing and wakes the Director once", async () => {
    const h = harness({
      turns: [T_LORE, turn({ say: "Noted: spooky and short." })],
      script: { "o-lore": { outcome: LORE, delayMs: 10_000 } },
    });
    await run(h, 500);
    h.engine.message("make it spooky");
    await run(h, 400);
    h.engine.message("and keep it short");
    await run(h, 4_000);

    expect(h.director.summaries).toHaveLength(2);
    const seen = JSON.stringify(h.director.summaries[1]);
    expect(seen).toContain("make it spooky");
    expect(seen).toContain("and keep it short");
    expect(ofType(h, "order.canceled")).toEqual([]);
    expect(h.engine.workbench()?.orders["o-lore"]?.state).toBe("running");
    expect(h.engine.workbench()?.pendingCustomer).toEqual([]);

    h.engine.cancel();
    expect((await h.engine.done).status).toBe("canceled");
  });

  it("retries a failed order per the retry table, then hands it to the Director", async () => {
    const busy = { throws: new ProviderError("overloaded", "busy") };
    const h = harness({
      turns: [T_LORE, turn({ say: "The archivist is stuck; I'll re-plan." })],
      script: { "o-lore": [busy, busy, busy, busy] },
    });
    await run(h, 71_000, 100);

    expect(ofType(h, "order.retrying").map((e) => [e.kind, e.delayMs])).toEqual([
      ["overloaded", 10_000],
      ["overloaded", 20_000],
      ["overloaded", 40_000],
    ]);
    const starts = ofType(h, "order.started");
    expect(starts.map((e) => e.attempt)).toEqual([1, 2, 3, 4]);
    expect(starts.map((e) => Date.parse(e.at))).toEqual([0, 10_000, 30_000, 70_000]);
    expect(ofType(h, "order.failed")).toHaveLength(1);
    expect(h.director.summaries).toHaveLength(1);

    await run(h, 2_500, 100);
    expect(h.director.summaries).toHaveLength(2);
    expect(h.engine.workbench()?.orders["o-lore"]?.state).toBe("failed");
    h.engine.cancel();
    await h.engine.done;
  });

  it("pauses the crew on a quota rejection until the reset, then resumes", async () => {
    const h = harness({
      turns: [T_LORE, turn({ say: "Back to work." })],
      script: {
        "o-lore": [
          { throws: new ProviderError("rate-limited", "limit", undefined, 60) },
          { outcome: LORE },
        ],
      },
    });
    await run(h, 1_000);
    expect(ofType(h, "crew.paused")).toEqual([
      expect.objectContaining({ reason: "quota", resumesAt: 60_000 }),
    ]);
    expect(h.engine.workbench()?.orders["o-lore"]).toMatchObject({
      state: "queued",
      waitReason: "quota",
    });

    await run(h, 58_000);
    expect(ofType(h, "order.started")).toHaveLength(1);
    expect(ofType(h, "crew.resumed")).toHaveLength(0);

    await run(h, 1_500);
    expect(ofType(h, "crew.resumed")).toHaveLength(1);
    const starts = ofType(h, "order.started");
    expect(starts.map((e) => Date.parse(e.at))).toEqual([0, 60_000]);
    expect(h.engine.workbench()?.orders["o-lore"]?.state).toBe("completed");
    // A quota pause is not a failure.
    expect(ofType(h, "order.failed")).toEqual([]);
    h.engine.cancel();
    await h.engine.done;
  });

  it("cancel aborts running orders, cancels queued ones and ends the build canceled", async () => {
    const h = harness({
      turns: [
        turn({
          spawn: [
            { type: "archivist", name: "Ash" },
            { type: "archivist", name: "Pia" },
          ],
          orders: [
            order("o-lore", "archivist-1"),
            order("o-case", "archivist-2", { dependsOn: ["o-lore"] }),
          ],
        }),
      ],
      script: { "o-lore": { outcome: LORE, delayMs: 10_000 } },
    });
    await run(h, 1_000);
    expect(h.engine.workbench()?.orders["o-lore"]?.state).toBe("running");

    h.engine.cancel();
    const result = await h.engine.done;
    expect(result).toEqual({ status: "canceled", reason: "cancelled" });
    expect(h.calls[0]?.signal.aborted).toBe(true);
    expect(
      ofType(h, "order.canceled")
        .map((e) => e.orderId)
        .sort(),
    ).toEqual(["o-case", "o-lore"]);
    expect(h.events.at(-1)).toMatchObject({ type: "build.failed", reason: "cancelled" });

    // Nothing more happens after the end, and the journal still folds to the final state.
    const count = h.events.length;
    await run(h, 20_000);
    expect(h.events).toHaveLength(count);
    expect(fold(h.records)).toEqual(h.engine.workbench());
  });
});

describe("executor hooks (WO11.B4-1)", () => {
  /** When each order started (ms), from the events. */
  const startedAt = (h: Harness): Record<string, number> =>
    Object.fromEntries(ofType(h, "order.started").map((e) => [e.orderId, Date.parse(e.at)]));
  const gap = (h: Harness): number => {
    const s = startedAt(h);
    return (s["o-board"] ?? Number.NaN) - (s["o-case"] ?? Number.NaN);
  };

  const PLAN_SLOW = {
    "o-lore": { outcome: LORE },
    "o-case": { outcome: LORE, delayMs: 5_000 },
    "o-board": { outcome: LORE, delayMs: 5_000 },
  };
  /** Tools, no MCP: a 600 MB run (the studio default also starts the MCP server). */
  const PLAIN = () => ({ usesTools: true, usesMcp: false });

  it("a Director lookup runs no bot, costs nothing and reaches the next summary's delta", async () => {
    const lookup: DatasetLookup = {
      bySlug: (slug) => bySlug(mini, slug),
      search: (q, limit) => search(mini, q, { limit }),
    };
    const h = harness({
      turns: [
        turn({ lookup: [{ slug: "old-bridge-landmark" }, { query: "lantern" }] }),
        turn({ say: "Checked." }),
      ],
      lookup,
    });
    await run(h, 2_500);
    expect(h.director.summaries).toHaveLength(2);
    expect(h.calls).toHaveLength(0);
    expect(h.engine.workbench()?.costUsd).toBe(0);
    const answers = ofType(h, "message.sent").filter((m) => m.from === "engine");
    expect(answers.map((m) => [m.to, m.kind])).toEqual([
      ["director", "result"],
      ["director", "result"],
    ]);
    expect(answers[0]?.text).toMatch(/^lookup old-bridge-landmark: .+ \(landmark\)/);
    expect(answers[1]?.text).toContain('lookup "lantern": brass-lantern-object (object)');
    const delta = h.director.summaries[1]?.delta ?? "";
    expect(delta).toContain("engine → director result: lookup old-bridge-landmark:");
    expect(delta).toContain('lookup "lantern": brass-lantern-object');
    expect(h.dropped).toEqual([]);
    h.engine.cancel();
    await h.engine.done;
  });

  it("a 0.85 utilisation event halves the throttle: the second order waits on the quota", async () => {
    const control = harness({
      turns: [T_LORE, T_PLAN],
      script: PLAN_SLOW,
      config: { crew: "small" },
      profile: PLAIN,
    });
    await run(control, 3_000);
    expect(gap(control)).toBe(300);
    control.engine.cancel();
    await control.engine.done;

    const h = harness({
      turns: [T_LORE, T_PLAN],
      script: PLAN_SLOW,
      config: { crew: "small" },
      profile: PLAIN,
      onRun: (req) => {
        if (req.order.id === "o-lore") {
          req.onRateLimit?.({ utilization: 0.85, status: "allowed_warning" });
        }
      },
    });
    await run(h, 3_000);
    const wb = h.engine.workbench();
    expect(wb?.orders["o-case"]?.state).toBe("running");
    expect(wb?.orders["o-board"]).toMatchObject({ state: "queued", waitReason: "quota" });
    await run(h, 6_000);
    expect(gap(h)).toBeGreaterThanOrEqual(5_000);
    expect(ofType(h, "crew.paused")).toEqual([]);
    h.engine.cancel();
    await h.engine.done;
  });

  it("a rejected rate event through the hook neither pauses nor throttles (the run's error does)", async () => {
    const h = harness({
      turns: [T_LORE, T_PLAN],
      script: PLAN_SLOW,
      config: { crew: "small" },
      profile: PLAIN,
      onRun: (req) => {
        if (req.order.id === "o-lore") {
          req.onRateLimit?.({ utilization: 1, status: "rejected", resetsAtMs: 60_000 });
        }
      },
    });
    await run(h, 3_000);
    expect(ofType(h, "crew.paused")).toEqual([]);
    expect(gap(h)).toBe(300);
    h.engine.cancel();
    await h.engine.done;
  });

  const hungLore = (profile?: BotExecutor["profile"]) =>
    harness({
      turns: [T_LORE],
      script: {
        "o-lore": [
          { outcome: LORE, delayMs: 10_000_000 },
          { outcome: LORE, delayMs: 10_000_000 },
        ],
      },
      ...(profile ? { profile } : {}),
    });
  const retriedAt = (h: Harness): number[] =>
    ofType(h, "order.retrying")
      .filter((e) => e.kind === "watchdog")
      .map((e) => Date.parse(e.at));

  it("a tool-using profile gets the 300 s watchdog (and so does any role without a profile)", async () => {
    for (const profile of [PLAIN, undefined]) {
      const h = hungLore(profile);
      await run(h, 299_000, 1_000);
      expect(retriedAt(h)).toEqual([]);
      await run(h, 2_000, 1_000);
      expect(retriedAt(h)).toEqual([300_000]);
      h.engine.cancel();
      await h.engine.done;
    }
  });

  it("a no-tool profile gets the 90 s watchdog", async () => {
    const h = hungLore(() => ({ usesTools: false, usesMcp: false }));
    await run(h, 89_000, 1_000);
    expect(retriedAt(h)).toEqual([]);
    await run(h, 2_000, 1_000);
    expect(retriedAt(h)).toEqual([90_000]);
    h.engine.cancel();
    await h.engine.done;
  });

  it("usesMcp orders count toward the MCP memory term", async () => {
    // 1536 MB reserve + 1300 MB: two runs at 600 MB each, but only one at 750 MB.
    const freeMemMb = 2_836;
    const plain = harness({
      turns: [T_LORE, T_PLAN],
      script: PLAN_SLOW,
      freeMemMb,
      profile: PLAIN,
    });
    await run(plain, 3_000);
    expect(plain.engine.workbench()?.orders["o-board"]?.state).toBe("running");
    plain.engine.cancel();
    await plain.engine.done;

    const h = harness({
      turns: [T_LORE, T_PLAN],
      script: PLAN_SLOW,
      freeMemMb,
      profile: () => ({ usesTools: true, usesMcp: true }),
    });
    await run(h, 3_000);
    const wb = h.engine.workbench();
    expect(wb?.orders["o-case"]?.state).toBe("running");
    expect(wb?.orders["o-board"]).toMatchObject({ state: "queued", waitReason: "memory" });
    h.engine.cancel();
    await h.engine.done;
  });

  it("an Archivist completion emits dataset.opened for its card slugs", async () => {
    const cards = lore("old-bridge-landmark", "brass-lantern-object", "old-bridge-landmark");
    const h = harness({ turns: [T_LORE], script: { "o-lore": { outcome: cards } } });
    await run(h, 1_000);
    expect(ofType(h, "dataset.opened").map((e) => [e.botId, e.slug])).toEqual([
      ["archivist-1", "old-bridge-landmark"],
      ["archivist-1", "brass-lantern-object"],
    ]);
    const opened = h.events.findIndex((e) => e.type === "dataset.opened");
    const completed = h.events.findIndex((e) => e.type === "order.completed");
    expect(opened).toBeGreaterThan(completed);
    expect(fold(h.records)).toEqual(h.engine.workbench());
    h.engine.cancel();
    await h.engine.done;
  });
});
