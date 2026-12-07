import { fileURLToPath } from "node:url";
import {
  type DatasetWorld,
  type DirectorTurn,
  type EngineEvent,
  type OrderSpec,
  type PlaytestResult,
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
  type Patch,
  type ResultMemo,
} from "../../src/burrow";
import { indexDataset } from "../../src/checks";
import type { CanonV2Report } from "../../src/checks/canon-v2";
import raw from "../fixtures/two-room-mystery.json";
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

const EMPTY: CanonV2Report = { errors: [], warnings: [] };
const PLAYTEST_OK: PlaytestResult = { passed: true, failures: [] };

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
 * An engine with a scripted executor (scripts by order id, else by bot type) that reports activity at
 * once, a scripted Director, an in-memory journal and memo, and the real checks runner over the mini
 * dataset with canon, tester and playtest stubbed to pass.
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
  const checks = createChecksRunner({
    dataset: mini,
    clock,
    canon: () => EMPTY,
    tester: () => ({ ok: true, reasons: [] }),
    playtest: async () => PLAYTEST_OK,
  });
  const engine = createBurrowEngine({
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
    onEvent: (e) => events.push(e),
    config: { newBuildId: () => "b-1", onDropped: (a, error) => dropped.push({ a, error }) },
  });
  // The mystery path (C4 made studio the default; the D-wave deletes these tests with it).
  engine.start(
    "a mystery at the old bridge",
    makeConfig({ critics: "off", studio: false, ...opts.config }),
  );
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
const order = (
  id: string,
  to: string,
  slot: string,
  extra: Partial<OrderSpec> = {},
): OrderSpec => ({
  id,
  to,
  task: `Write ${slot}.`,
  slot,
  ...extra,
});
const done = (patch: Patch): BotRunOutcome => ({ kind: "done", patch, costUsd: 0.05 });

const LORE = done({
  slot: "lore",
  ops: [{ op: "append", field: "cards", items: [{ id: "card-bridge" }] }],
});
const CASE = done({
  slot: "case",
  ops: [
    {
      op: "append",
      field: "cast",
      items: [
        { id: "pip-character", role: "player" },
        { id: "moth-warden-character" },
        { id: "old-fern-character" },
      ] as unknown as { id: string }[],
    },
    {
      op: "append",
      field: "clues",
      items: [
        {
          id: "c1",
          text: "Moth dust on the lantern.",
          implies: "moth-warden-character",
          foundAt: { objectId: "brass-lantern-object" },
        },
        { id: "c2", text: "A key by the bridge.", implies: "old-bridge-landmark" },
        {
          id: "c3",
          text: "Old Fern saw a shadow.",
          implies: "moth-warden-character",
          foundAt: { characterId: "old-fern-character" },
        },
      ] as unknown as { id: string }[],
    },
    { op: "set", field: "culprit", value: "moth-warden-character" },
    { op: "set", field: "motive", value: "guards the bridge jealously" },
  ],
});
const BOARD = done({
  slot: "board",
  ops: [
    { op: "append", field: "rooms", items: [{ id: "bridge" }, { id: "hollow" }] },
    { op: "set", field: "layout", value: "bridge-hollow" },
  ],
});
const lines = (slot: string): BotRunOutcome =>
  done({ slot, ops: [{ op: "append", field: "nodes", items: [{ id: `${slot}-n1` }] }] });
const BLUEPRINT = done({
  slot: "blueprint",
  ops: Object.entries(raw).map(([field, value]) => ({ op: "set" as const, field, value })),
});
const REPORT = done({
  slot: "report",
  ops: [
    { op: "set", field: "verdict", value: "pass" },
    { op: "set", field: "summary", value: "All lore holds." },
  ],
});

const T_LORE = turn({
  spawn: [{ type: "archivist", name: "Ash" }],
  orders: [order("o-lore", "archivist-1", "lore")],
});
const T_PLAN = turn({
  spawn: [{ type: "planner", name: "Pia" }],
  orders: [order("o-case", "planner-1", "case"), order("o-board", "planner-1", "board")],
});
const T_SCRIBES = turn({
  spawn: [{ type: "scribe", name: "Sol" }],
  orders: [
    order("o-mw", "scribe-1", "dialogue/moth-warden-character"),
    order("o-fern", "scribe-1", "dialogue/old-fern-character"),
  ],
});
const T_TINKER = turn({
  spawn: [{ type: "tinker", name: "Tik" }],
  orders: [order("o-bp", "tinker-1", "blueprint")],
});
const T_INSPECT = turn({
  spawn: [{ type: "inspector", name: "Ida" }],
  orders: [order("o-inspect", "inspector-1", "report")],
});
const T_FINISH = turn({
  assessment: { ...ASSESS, satisfied: true },
  finish: { title: "The Moth Warden", pitch: "Who dimmed the lantern on the old bridge?" },
});

const CONTENT = {
  "o-lore": { outcome: LORE },
  "o-case": { outcome: CASE },
  "o-board": { outcome: BOARD },
  "o-mw": { outcome: lines("dialogue/moth-warden-character") },
  "o-fern": { outcome: lines("dialogue/old-fern-character") },
  "o-bp": { outcome: BLUEPRINT },
  "o-inspect": { outcome: REPORT },
};

/** A compact trace of the milestones of a build. */
function trace(h: Harness): string[] {
  return h.events.flatMap((e): string[] => {
    switch (e.type) {
      case "build.started":
      case "build.completed":
        return [e.type];
      case "build.failed":
        return [`build.failed:${e.reason}`];
      case "bot.spawned":
        return [`spawn:${e.botType}`];
      case "order.completed":
        return [`done:${e.orderId}`];
      case "test.result":
      case "playtest.result":
        return [e.type];
      default:
        return [];
    }
  });
}

// ── Tests ───────────────────────────────────────────────────────────────────────────────────────

describe("createBurrowEngine", () => {
  it("runs a small build end to end: archivist → planner → scribes → tinker → inspector → finish", async () => {
    const h = harness({
      turns: [T_LORE, T_PLAN, T_SCRIBES, T_TINKER, T_INSPECT, T_FINISH],
      script: CONTENT,
    });
    await run(h, 20_000);
    const result = await h.engine.done;

    expect(h.dropped).toEqual([]);
    expect(result).toEqual({
      status: "finished",
      gameId: "b-1",
      title: "The Moth Warden",
      pitch: "Who dimmed the lantern on the old bridge?",
    });
    expect(h.director.remaining).toBe(0);
    expect(trace(h)).toEqual([
      "build.started",
      "spawn:archivist",
      "done:o-lore",
      "spawn:planner",
      "done:o-case",
      "done:o-board",
      "spawn:scribe",
      "done:o-mw",
      "done:o-fern",
      "spawn:tinker",
      "done:o-bp",
      "test.result",
      "playtest.result",
      "spawn:inspector",
      "done:o-inspect",
      "build.completed",
    ]);

    // One order's life, in order.
    const life = h.events
      .filter((e) => "orderId" in e && e.orderId === "o-lore")
      .map((e) => e.type);
    expect(life).toEqual(["order.queued", "order.admitted", "order.started", "order.completed"]);

    // The engine locked the case file; the Inspector's verdict became the gate at the version it read.
    const wb = h.engine.workbench();
    expect(wb?.slots.case?.locked).toBe(true);
    expect(wb?.gates.inspector).toMatchObject({ passed: true, atVersion: wb?.version });
    expect(wb?.status).toBe("finished");

    // Events: stamped, contiguous seq from 0, the completion last.
    expect(h.events.map((e) => e.seq)).toEqual(h.events.map((_, i) => i));
    expect(h.events.every((e) => e.buildId === "b-1")).toBe(true);
    expect(h.events.at(-1)).toMatchObject({
      type: "build.completed",
      gameId: "b-1",
      title: "The Moth Warden",
      pitch: "Who dimmed the lantern on the old bridge?",
    });

    // The journal folds to the engine's final state; order and build boundaries were fsynced.
    expect(fold(h.records)).toEqual(wb);
    const syncedTypes = new Set(
      h.records.filter((r) => h.synced.includes(r.seq)).map((r) => ("a" in r ? r.a.t : "")),
    );
    expect(syncedTypes).toEqual(
      new Set(["build.start", "director.turn", "order.admit", "order.complete", "build.finish"]),
    );
  });

  it("starts at most one order per stagger window", async () => {
    const h = harness({
      turns: [T_LORE, T_PLAN, T_SCRIBES, T_TINKER, T_INSPECT, T_FINISH],
      script: CONTENT,
    });
    await run(h, 20_000);
    await h.engine.done;
    const starts = ofType(h, "order.started").map((e) => Date.parse(e.at));
    expect(starts).toHaveLength(7);
    for (let i = 1; i < starts.length; i++) {
      expect((starts[i] as number) - (starts[i - 1] as number)).toBeGreaterThanOrEqual(300);
    }
    // The two scribes were ready together: the second waited exactly one stagger window.
    const scribes = ofType(h, "order.started")
      .filter((e) => e.orderId === "o-mw" || e.orderId === "o-fern")
      .map((e) => Date.parse(e.at));
    expect((scribes[1] as number) - (scribes[0] as number)).toBe(300);
  });

  it("refuses a finish without the Inspector and schedules an engine-origin Inspector order", async () => {
    const h = harness({
      turns: [T_LORE, T_PLAN, T_SCRIBES, T_TINKER, T_FINISH, T_FINISH],
      script: CONTENT,
      byType: { inspector: REPORT },
    });
    await run(h, 20_000);
    const result = await h.engine.done;

    expect(h.dropped).toEqual([]);
    const turns = h.engine.workbench()?.turns ?? [];
    expect(turns[4]?.rejections.some((r) => r.path === "finish")).toBe(true);
    const inspect = Object.values(h.engine.workbench()?.orders ?? {}).filter(
      (o) => o.botType === "inspector",
    );
    expect(inspect).toHaveLength(1);
    expect(inspect[0]).toMatchObject({ origin: "engine", state: "completed", slot: "report" });
    // The refused finish woke the Director again; the second finish passed.
    expect(h.director.remaining).toBe(0);
    expect(result.status).toBe("finished");
    expect(trace(h).slice(-3)).toEqual([
      "spawn:inspector",
      `done:${inspect[0]?.id}`,
      "build.completed",
    ]);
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

  it("queues chat sent while a question card is open until the card is answered", async () => {
    const ask = turn({
      ask: {
        questions: [
          { id: "tone", text: "Which tone?", options: ["cozy", "spooky"], default: "cozy" },
        ],
      },
      spawn: [{ type: "archivist", name: "Ash" }],
      orders: [order("o-lore", "archivist-1", "lore")],
    });
    const h = harness({
      turns: [ask, turn({ say: "Spooky it is." })],
      script: { "o-lore": { outcome: LORE, delayMs: 1_000 } },
    });
    await run(h, 200);
    expect(ofType(h, "build.awaiting-answers")).toHaveLength(1);
    h.engine.message("hello there");
    await run(h, 10_000);

    // The order finished and the crew drained, but no turn runs while the card is open.
    expect(h.engine.workbench()?.orders["o-lore"]?.state).toBe("completed");
    expect(h.director.summaries).toHaveLength(1);
    expect(h.engine.workbench()?.request.answers).toEqual([]);
    expect(h.engine.workbench()?.pendingCustomer).toEqual(["hello there"]);

    h.engine.answer([{ questionId: "tone", answer: "spooky" }]);
    await run(h, 200);
    expect(h.director.summaries).toHaveLength(2);
    const seen = JSON.stringify(h.director.summaries[1]);
    expect(seen).toContain("hello there");
    expect(seen).toContain("spooky");
    expect(h.engine.workbench()?.questionCards).toEqual({ used: 1, open: false });

    h.engine.cancel();
    await h.engine.done;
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
    expect(h.engine.workbench()?.failuresBySlot).toEqual({ lore: 1 });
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
    expect(h.engine.workbench()?.failuresBySlot).toEqual({});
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
            { type: "planner", name: "Pia" },
          ],
          orders: [
            order("o-lore", "archivist-1", "lore"),
            order("o-case", "planner-1", "case", { dependsOn: ["o-lore"] }),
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
    "o-case": { outcome: CASE, delayMs: 5_000 },
    "o-board": { outcome: BOARD, delayMs: 5_000 },
  };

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

  it("a 0.85 utilisation event halves the throttle: the second planner waits on the quota", async () => {
    const control = harness({
      turns: [T_LORE, T_PLAN],
      script: PLAN_SLOW,
      config: { crew: "small" },
    });
    await run(control, 3_000);
    expect(gap(control)).toBe(300);
    control.engine.cancel();
    await control.engine.done;

    const h = harness({
      turns: [T_LORE, T_PLAN],
      script: PLAN_SLOW,
      config: { crew: "small" },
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

  it("a tool-using profile gets the 300 s watchdog", async () => {
    const h = hungLore(() => ({ usesTools: true, usesMcp: false }));
    await run(h, 299_000, 1_000);
    expect(retriedAt(h)).toEqual([]);
    await run(h, 2_000, 1_000);
    expect(retriedAt(h)).toEqual([300_000]);
    h.engine.cancel();
    await h.engine.done;
  });

  it("a no-tool profile gets the 90 s watchdog (and so does an archivist without a profile)", async () => {
    for (const profile of [() => ({ usesTools: false, usesMcp: false }), undefined]) {
      const h = hungLore(profile);
      await run(h, 89_000, 1_000);
      expect(retriedAt(h)).toEqual([]);
      await run(h, 2_000, 1_000);
      expect(retriedAt(h)).toEqual([90_000]);
      h.engine.cancel();
      await h.engine.done;
    }
  });

  it("usesMcp orders count toward the MCP memory term", async () => {
    // 1536 MB reserve + 1300 MB: two runs at 600 MB each, but only one at 750 MB.
    const freeMemMb = 2_836;
    const plain = harness({ turns: [T_LORE, T_PLAN], script: PLAN_SLOW, freeMemMb });
    await run(plain, 3_000);
    expect(plain.engine.workbench()?.orders["o-board"]?.state).toBe("running");
    plain.engine.cancel();
    await plain.engine.done;

    const h = harness({
      turns: [T_LORE, T_PLAN],
      script: PLAN_SLOW,
      freeMemMb,
      profile: (type) => ({ usesTools: true, usesMcp: type === "planner" }),
    });
    await run(h, 3_000);
    const wb = h.engine.workbench();
    expect(wb?.orders["o-case"]?.state).toBe("running");
    expect(wb?.orders["o-board"]).toMatchObject({ state: "queued", waitReason: "memory" });
    h.engine.cancel();
    await h.engine.done;
  });

  it("an Archivist completion emits dataset.opened for its card slugs", async () => {
    const cards = done({
      slot: "lore",
      ops: [
        {
          op: "append",
          field: "cards",
          items: [
            { id: "old-bridge-landmark" },
            { id: "brass-lantern-object" },
            { id: "old-bridge-landmark" },
            { id: "Not A Slug" },
          ],
        },
      ],
    });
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
