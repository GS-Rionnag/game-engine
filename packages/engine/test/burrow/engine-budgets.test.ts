/**
 * WO12.B9: budgets pause the crew and never fail a build; time never stops one; the CLI versions are
 * pinned at start. The order and turn limits are mocked per test (`limits`) so the engine reaches
 * them in a scripted turn or two.
 */
import { fileURLToPath } from "node:url";
import type { DatasetWorld, DirectorTurn, EngineEvent, OrderSpec } from "@ce/contracts";
import { loadDataset } from "@ce/world";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type BotExecutor,
  type BotRunOutcome,
  type BurrowConfig,
  type BurrowEngine,
  createBurrowEngine,
  createChecksRunner,
  fold,
  type JournalRecord,
  type Patch,
  type ResultMemo,
} from "../../src/burrow";
import { indexDataset } from "../../src/checks";
import {
  FakeClock,
  makeConfig,
  ScriptedDirector,
  ScriptedExecutor,
  type ScriptStep,
} from "./helpers";

const limits = vi.hoisted(() => ({ orders: 1000, turns: 1000 }));
vi.mock("../../src/burrow/constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/burrow/constants")>()),
  get MAX_ORDERS() {
    return limits.orders;
  },
  get MAX_DIRECTOR_TURNS() {
    return limits.turns;
  },
}));
beforeEach(() => {
  limits.orders = 1000;
  limits.turns = 1000;
});

const FIXTURE = fileURLToPath(
  new URL("../../../world/test/fixtures/mini-dataset", import.meta.url),
);
let mini: DatasetWorld;
beforeAll(async () => {
  mini = (await loadDataset(FIXTURE)).world;
});

interface Harness {
  engine: BurrowEngine;
  clock: FakeClock;
  director: ScriptedDirector;
  events: EngineEvent[];
  records: JournalRecord[];
}

function harness(opts: {
  turns: DirectorTurn[];
  script: Record<string, ScriptStep | ScriptStep[]>;
  config?: Partial<BurrowConfig>;
  /** Resume from this journal instead of starting a build. */
  resumeFrom?: readonly JournalRecord[];
}): Harness {
  const clock = new FakeClock(0);
  const scripted = new ScriptedExecutor(opts.script, clock);
  const executor: BotExecutor = {
    run(req) {
      req.onActivity();
      return scripted.run(req);
    },
  };
  const director = new ScriptedDirector(opts.turns);
  const records: JournalRecord[] = [];
  const events: EngineEvent[] = [];
  const store = new Map<string, BotRunOutcome>();
  const memo: ResultMemo = {
    get: async (k) => store.get(k),
    put: async (k, o) => {
      store.set(k, o);
    },
  };
  const engine = createBurrowEngine({
    executor,
    director: director.run,
    journal: { append: async (r) => void records.push(r) },
    clock,
    resources: { snapshot: () => ({ at: clock.now(), freeMemMb: 16_000, cpus: 8 }) },
    memo,
    pidLedger: { record: async () => {}, remove: async () => {} },
    checks: createChecksRunner({
      dataset: mini,
      clock,
      canon: () => ({ errors: [], warnings: [] }),
      tester: () => ({ ok: true, reasons: [] }),
      playtest: async () => ({ passed: true, failures: [] }),
    }),
    dataset: { index: indexDataset(mini), worldSummary: "The mini world." },
    onEvent: (e) => events.push(e),
    config: { newBuildId: () => "b-1" },
  });
  if (opts.resumeFrom) {
    records.push(...opts.resumeFrom);
    engine.resume(opts.resumeFrom);
  } else {
    // The mystery path (C4 made studio the default; the D-wave deletes it).
    engine.start(
      "a mystery at the old bridge",
      makeConfig({ critics: "off", studio: false, ...opts.config }),
    );
  }
  return { engine, clock, director, events, records };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 4; i++) await new Promise<void>((r) => setImmediate(r));
}
async function run(h: Harness, ms: number, step = 50): Promise<void> {
  await flush();
  for (let t = 0; t < ms; t += step) {
    h.clock.advance(Math.min(step, ms - t));
    await flush();
  }
}

const ofType = <T extends EngineEvent["type"]>(h: Harness, type: T) =>
  h.events.filter((e): e is Extract<EngineEvent, { type: T }> => e.type === type);
const turn = (over: Partial<DirectorTurn> = {}): DirectorTurn => ({
  assessment: { satisfied: false, progressing: true, looping: false, note: "on track" },
  ...over,
});
const order = (id: string, to: string, slot: string): OrderSpec => ({
  id,
  to,
  task: `Write ${slot}.`,
  slot,
});
const done = (patch: Patch, costUsd = 0.05): BotRunOutcome => ({ kind: "done", patch, costUsd });

const LORE_PATCH: Patch = {
  slot: "lore",
  ops: [{ op: "append", field: "cards", items: [{ id: "card-bridge" }] }],
};
const LORE = done(LORE_PATCH);

const T_LORE = turn({
  spawn: [{ type: "archivist", name: "Ash" }],
  orders: [order("o-lore", "archivist-1", "lore")],
});
const T_SAY = turn({ say: "Carrying on." });

const failedOrEnded = (h: Harness) =>
  h.events.filter((e) => e.type === "build.failed" || e.type === "build.completed");

describe("budgets pause instead of failing (WO12.B9)", () => {
  it("the hard $ cap pauses once with reason budget, runs no Director turn, and fails nothing", async () => {
    const h = harness({
      turns: [T_LORE, T_SAY],
      script: { "o-lore": { outcome: done(LORE_PATCH, 0.3) } },
      config: { softCapUsd: 0.05, hardCapUsd: 0.2 },
    });
    await run(h, 30_000);

    expect(ofType(h, "crew.paused")).toEqual([expect.objectContaining({ reason: "budget" })]);
    expect(h.engine.workbench()).toMatchObject({
      status: "running",
      crew: { paused: { reason: "budget" } },
    });
    expect(failedOrEnded(h)).toEqual([]);
    // The second scripted turn did not run while the pause held the Director.
    expect(h.director.remaining).toBe(1);

    // Time passing changes nothing: still one pause, still running.
    await run(h, 60_000, 1000);
    expect(ofType(h, "crew.paused")).toHaveLength(1);
    expect(failedOrEnded(h)).toEqual([]);

    // The journal folds to the live state.
    expect(fold(h.records)).toEqual(h.engine.workbench());
    h.engine.cancel();
    await h.engine.done;
  });

  it("'continue' lifts the pause, wakes the Director, and does not pause again for the same limit", async () => {
    const h = harness({
      turns: [T_LORE, T_SAY],
      script: { "o-lore": { outcome: done(LORE_PATCH, 0.25) } },
      config: { softCapUsd: 0.05, hardCapUsd: 0.2 },
    });
    await run(h, 30_000);
    expect(ofType(h, "crew.paused")).toHaveLength(1);
    expect(h.director.remaining).toBe(1);

    h.engine.resumeCrew();
    await run(h, 3_000);
    expect(ofType(h, "crew.resumed")).toHaveLength(1);
    expect(ofType(h, "crew.paused")).toHaveLength(1);
    expect(h.director.remaining).toBe(0);
    expect(failedOrEnded(h)).toEqual([]);
    h.engine.cancel();
    await h.engine.done;
  });

  it("a continue at the cost cap does not switch off the other limits: the order limit still pauses", async () => {
    limits.orders = 2;
    const T_LORE_2 = turn({ orders: [order("o-lore2", "archivist-1", "lore")] });
    const h = harness({
      turns: [T_LORE, T_LORE_2, T_SAY],
      script: {
        "o-lore": { outcome: done(LORE_PATCH, 0.25) },
        "o-lore2": { outcome: done(LORE_PATCH, 0.01) },
      },
      config: { softCapUsd: 0.05, hardCapUsd: 0.2 },
    });
    await run(h, 30_000);
    expect(ofType(h, "crew.paused")).toHaveLength(1); // cost

    h.engine.resumeCrew();
    await run(h, 30_000);
    expect(Object.keys(h.engine.workbench()?.orders ?? {})).toHaveLength(2);
    expect(ofType(h, "crew.paused")).toHaveLength(2); // orders
    expect(h.engine.workbench()?.crew.paused?.reason).toBe("budget");
    expect(failedOrEnded(h)).toEqual([]);

    // Continuing lifts the order limit by 50: no third pause for it.
    h.engine.resumeCrew();
    await run(h, 3_000);
    expect(ofType(h, "crew.paused")).toHaveLength(2);
    expect(h.director.remaining).toBe(0);
    expect(fold(h.records)).toEqual(h.engine.workbench());
    h.engine.cancel();
    await h.engine.done;
  });

  it("a continue at the cost cap without a raise pauses again at +50% of the hard cap, once per step", async () => {
    const T_LORE_2 = turn({ orders: [order("o-lore2", "archivist-1", "lore")] });
    const h = harness({
      turns: [T_LORE, T_LORE_2, T_SAY],
      script: {
        "o-lore": { outcome: done(LORE_PATCH, 0.25) },
        "o-lore2": { outcome: done(LORE_PATCH, 0.1) }, // 0.35 ≥ 0.2 + 0.5 × 0.2
      },
      config: { softCapUsd: 0.05, hardCapUsd: 0.2 },
    });
    await run(h, 30_000);
    expect(ofType(h, "crew.paused")).toHaveLength(1);

    h.engine.resumeCrew();
    await run(h, 30_000);
    expect(ofType(h, "crew.paused")).toHaveLength(2);
    await run(h, 60_000, 1000); // still paused: no repeat
    expect(ofType(h, "crew.paused")).toHaveLength(2);

    h.engine.resumeCrew(); // next step: 0.4 > 0.35
    await run(h, 3_000);
    expect(ofType(h, "crew.paused")).toHaveLength(2);
    expect(ofType(h, "crew.resumed")).toHaveLength(2);
    expect(failedOrEnded(h)).toEqual([]);
    h.engine.cancel();
    await h.engine.done;
  });

  it("an engine resumed from the journal after a continue keeps the lifted limit (WO12.B9b)", async () => {
    const h = harness({
      turns: [T_LORE, T_SAY],
      script: { "o-lore": { outcome: done(LORE_PATCH, 0.25) } },
      config: { softCapUsd: 0.05, hardCapUsd: 0.2 },
    });
    await run(h, 30_000);
    expect(ofType(h, "crew.paused")).toHaveLength(1);
    h.engine.resumeCrew();
    await run(h, 3_000);
    const live = h.engine.workbench();
    expect(live?.limits?.hardCapUsd).toBe(0.35); // max(0.25 spent, 0.2 cap) + 0.1
    expect(live?.crew.paused).toBeUndefined();
    const journal = h.records.slice();
    h.engine.cancel();
    await h.engine.done;

    // A fresh engine (the app restarted) replays the journal: the limit is state, not a parsed message.
    const again = harness({ turns: [T_SAY], script: {}, resumeFrom: journal });
    await run(again, 3_000);
    expect(again.engine.workbench()?.limits).toEqual(live?.limits);
    expect(again.engine.workbench()?.crew.paused).toBeUndefined();
    // Replay re-emits the old pause; the engine journals no new one (the cost stays under the lifted limit).
    expect(ofType(again, "crew.paused")).toHaveLength(1);
    const pauses = (rs: readonly JournalRecord[]) =>
      rs.filter((r) => "a" in r && r.a.t === "crew.pause").length;
    expect(pauses(again.records)).toBe(pauses(journal));
    expect(fold(again.records)).toEqual(again.engine.workbench());
    again.engine.cancel();
    await again.engine.done;
  });

  it("the soft cap sends the Director exactly one notice", async () => {
    const h = harness({
      turns: [T_LORE, T_SAY, T_SAY],
      script: { "o-lore": { outcome: LORE } },
      config: { softCapUsd: 0.04, hardCapUsd: 100 },
    });
    await run(h, 3_000);
    const notices = h.engine
      .workbench()
      ?.messages.filter((m) => m.from === "engine" && m.text.startsWith("Budget notice:"));
    expect(notices).toHaveLength(1);
    expect(notices?.[0]).toMatchObject({ kind: "heads-up" });
    expect(ofType(h, "crew.paused")).toEqual([]);
    expect(failedOrEnded(h)).toEqual([]);
    h.engine.cancel();
    await h.engine.done;
  });

  it("the order limit pauses with reason budget and fails nothing", async () => {
    limits.orders = 1;
    const h = harness({ turns: [T_LORE, T_SAY], script: { "o-lore": { outcome: LORE } } });
    await run(h, 30_000);

    expect(ofType(h, "crew.paused")).toEqual([expect.objectContaining({ reason: "budget" })]);
    expect(h.engine.workbench()?.status).toBe("running");
    expect(failedOrEnded(h)).toEqual([]);
    expect(h.director.remaining).toBe(1);
    h.engine.cancel();
    await h.engine.done;
  });

  it("the Director turn limit pauses with reason budget and fails nothing", async () => {
    limits.turns = 2;
    const h = harness({
      turns: [T_LORE, T_SAY, T_SAY],
      script: { "o-lore": { outcome: LORE } },
    });
    await run(h, 30_000);

    expect(h.engine.workbench()?.turns).toHaveLength(2);
    expect(ofType(h, "crew.paused")).toEqual([expect.objectContaining({ reason: "budget" })]);
    expect(h.engine.workbench()?.status).toBe("running");
    expect(failedOrEnded(h)).toEqual([]);
    expect(h.director.remaining).toBe(1);
    h.engine.cancel();
    await h.engine.done;
  });

  it("a long-running build is not stopped by time, whatever wallClockMs says", async () => {
    // The order runs 50 s, five times the configured wall clock (which the old engine enforced).
    const h = harness({
      turns: [T_LORE, T_SAY],
      script: { "o-lore": { outcome: LORE, delayMs: 50_000 } },
      config: { wallClockMs: 10_000 },
    });
    await run(h, 45_000, 1000);
    expect(failedOrEnded(h)).toEqual([]);
    expect(h.engine.workbench()?.orders["o-lore"]?.state).toBe("running");

    await run(h, 8_000, 1000);
    expect(h.engine.workbench()?.orders["o-lore"]?.state).toBe("completed");
    expect(failedOrEnded(h)).toEqual([]);
    expect(ofType(h, "crew.paused")).toEqual([]);
    h.engine.cancel();
    await h.engine.done;
  });
});

describe("CLI version pins (WO12.B9)", () => {
  const startRecord = (h: Harness) => {
    const rec = h.records.find((r) => "a" in r && r.a.t === "build.start");
    return rec && "a" in rec && rec.a.t === "build.start" ? rec.a.config : undefined;
  };

  it("freezes cliVersions at start from the legacy cliVersion and journals it", async () => {
    const h = harness({
      turns: [],
      script: {},
      config: { pins: { promptHashes: { a: "h" }, cliVersion: "2.1.0" } },
    });
    await flush();
    expect(h.engine.workbench()?.config.pins).toEqual({
      promptHashes: { a: "h" },
      cliVersion: "2.1.0",
      cliVersions: { claude: "2.1.0" },
    });
    expect(startRecord(h)?.pins.cliVersions).toEqual({ claude: "2.1.0" });
    h.engine.cancel();
    await h.engine.done;
  });

  it("keeps a given cliVersions.claude and any other entries", async () => {
    const h = harness({
      turns: [],
      script: {},
      config: {
        pins: {
          promptHashes: {},
          cliVersion: "2.1.0",
          cliVersions: { claude: "2.2.0", codex: "0.9.0" },
        },
      },
    });
    await flush();
    expect(h.engine.workbench()?.config.pins).toMatchObject({
      cliVersion: "2.1.0",
      cliVersions: { claude: "2.2.0", codex: "0.9.0" },
    });
    h.engine.cancel();
    await h.engine.done;
  });

  it("does not touch the caller's config", async () => {
    const config = makeConfig({ pins: { promptHashes: {}, cliVersion: "2.1.0" } });
    const copy = structuredClone(config);
    const h = harness({ turns: [], script: {}, config });
    await flush();
    expect(config).toEqual(copy);
    h.engine.cancel();
    await h.engine.done;
  });
});
