import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DirectorTurn } from "@ce/contracts";
import { afterEach, describe, expect, it } from "vitest";
import {
  type BotRunOutcome,
  type BurrowAction,
  type BurrowEngine,
  type BurrowPins,
  createBurrowEngine,
  encode,
  type FileWrite,
  fold,
  type JournalRecord,
  type OrderRecord,
  type PidLedger,
  type ProcessProbe,
  planResume,
  prepareResume,
  type ReadEntry,
  type ResultMemo,
  readJournal,
  reconcile,
} from "../../src/burrow";
import {
  FakeClock,
  makeBot,
  makeConfig,
  makeOrder,
  makeWb,
  ScriptedDirector,
  ScriptedExecutor,
  type ScriptStep,
} from "./helpers";

const PINS: BurrowPins = {
  promptHashes: { archivist: "a1", planner: "p1", scribe: "s1" },
  cliVersion: "cli 1.0",
};

/** Records for `actions`, seq 1, 2, 3… at 10 ms apart. */
function records(actions: BurrowAction[]): JournalRecord[] {
  return actions.map((a, i) => ({ seq: i + 1, at: (i + 1) * 10, a }));
}

const lorePatch = {
  slot: "lore",
  ops: [{ op: "append" as const, field: "cards", items: [{ id: "card-bridge" }] }],
};
const casePatch = {
  slot: "case",
  ops: [{ op: "set" as const, field: "motive", value: "jealousy" }],
};

const create = (id: string, botType: "archivist" | "planner" | "scribe", slot: string, seq = 0) =>
  ({
    t: "order.create",
    order: makeOrder({ id, botType, slot, createdSeq: seq }),
  }) as const;
const admit = (orderId: string): BurrowAction => ({ t: "order.admit", orderId });
const start = (orderId: string, slot: string): BurrowAction => ({
  t: "order.start",
  orderId,
  attempt: 1,
  readVersions: { [slot]: 0 },
});

/**
 * A mid-build journal: o-lore (archivist) and o-case (planner) completed in that order; o-board
 * running; o-mw admitted; o-fern waiting for input; o-x interrupted (a crash between a pause's
 * `order.end interrupted` and its `order.requeue`); o-later still queued.
 */
function midBuild(pins: BurrowPins = PINS): JournalRecord[] {
  return records([
    { t: "build.start", buildId: "b-1", prompt: "a mystery", config: makeConfig({ pins }) },
    { t: "bot.spawn", bot: makeBot({ type: "archivist" }) },
    { t: "bot.spawn", bot: makeBot({ type: "planner" }) },
    { t: "bot.spawn", bot: makeBot({ type: "scribe" }) },
    create("o-lore", "archivist", "lore", 1),
    admit("o-lore"),
    start("o-lore", "lore"),
    { t: "order.complete", orderId: "o-lore", patch: lorePatch, costUsd: 0.1 },
    create("o-case", "planner", "case", 2),
    create("o-board", "planner", "board", 3),
    create("o-mw", "scribe", "dialogue/moth-warden-character", 4),
    create("o-fern", "scribe", "dialogue/old-fern-character", 5),
    create("o-x", "archivist", "tuning", 6),
    create("o-later", "scribe", "art/bridge", 7),
    admit("o-case"),
    start("o-case", "case"),
    { t: "order.complete", orderId: "o-case", patch: casePatch, costUsd: 0.1 },
    admit("o-board"),
    start("o-board", "board"),
    admit("o-mw"),
    admit("o-fern"),
    start("o-fern", "dialogue/old-fern-character"),
    { t: "order.end", orderId: "o-fern", to: "input-required", reason: "which room?" },
    admit("o-x"),
    start("o-x", "tuning"),
    {
      t: "order.end",
      orderId: "o-x",
      to: "interrupted",
      reason: "paused: the usage limit was hit",
    },
  ]);
}

describe("reconcile", () => {
  it("folds the journal and lists every in-flight order for re-queueing, oldest first", () => {
    const recs = midBuild();
    const r = reconcile(recs, PINS);
    expect(r.wb).toEqual(fold(recs));
    expect(
      Object.fromEntries(Object.values(r.wb.orders).map((o) => [o.id, o.state])),
    ).toMatchObject({
      "o-lore": "completed",
      "o-case": "completed",
      "o-board": "running",
      "o-mw": "admitted",
      "o-fern": "input-required",
      "o-x": "interrupted",
      "o-later": "queued",
    });
    expect(r.requeue).toEqual(["o-board", "o-mw", "o-fern", "o-x"]);
    expect(r.replayFrom).toBeUndefined();
  });

  it("re-queues nothing in a build that already ended", () => {
    const recs = midBuild();
    const ended = [
      ...recs,
      ...records([{ t: "build.fail", reason: "cancelled" }]).map((r, i) => ({
        ...r,
        seq: recs.length + 1 + i,
      })),
    ];
    // The engine cancels live orders before an ending; a raw fail still must not resurrect them.
    expect(reconcile(ended, PINS).requeue).toEqual([]);
  });

  it("the interrupted/requeue actions it implies fold back to a queued order", () => {
    const recs = midBuild();
    const { wb, requeue } = reconcile(recs, PINS);
    let seq = recs.length;
    const more: JournalRecord[] = [];
    for (const id of requeue) {
      if (wb.orders[id]?.state !== "interrupted") {
        more.push({ seq: ++seq, at: 1000, a: { t: "order.end", orderId: id, to: "interrupted" } });
      }
      more.push({ seq: ++seq, at: 1000, a: { t: "order.requeue", orderId: id } });
    }
    const after = fold([...recs, ...more]);
    for (const id of requeue) expect(after.orders[id]?.state).toBe("queued");
    // Leases of the interrupted orders were released, so they can be admitted again.
    expect(after.leases.writers).toEqual({});
  });

  it("tolerates a torn journal tail", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ce-resume-"));
    try {
      const recs = midBuild();
      const path = join(dir, "journal.jsonl");
      const torn = encode({ seq: recs.length + 1, at: 999, a: admit("o-later") }).slice(0, 17);
      await writeFile(path, `${recs.map((r) => encode(r)).join("\n")}\n${torn}`);
      const read = await readJournal(path);
      expect(read.tornTail).toBe(true);
      expect(read.records).toHaveLength(recs.length);
      const r = reconcile(read.records, PINS);
      expect(r.requeue).toEqual(["o-board", "o-mw", "o-fern", "o-x"]);
      expect(r.wb.orders["o-later"]?.state).toBe("queued");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("replays from the first completed order whose bot type's prompt changed", () => {
    const recs = midBuild();
    const planner = { ...PINS, promptHashes: { ...PINS.promptHashes, planner: "p2" } };
    expect(reconcile(recs, planner).replayFrom).toBe("o-case");
    const archivist = { ...PINS, promptHashes: { ...PINS.promptHashes, archivist: "a2" } };
    expect(reconcile(recs, archivist).replayFrom).toBe("o-lore");
    // A type whose prompt changed but has no completed order replays nothing.
    const scribe = { ...PINS, promptHashes: { ...PINS.promptHashes, scribe: "s2" } };
    expect(reconcile(recs, scribe).replayFrom).toBeUndefined();
    // A hash that appeared (or vanished) is a change.
    const { planner: _p, ...noPlanner } = PINS.promptHashes;
    expect(reconcile(recs, { ...PINS, promptHashes: noPlanner }).replayFrom).toBe("o-case");
    // A new CLI version invalidates every result: replay from the first completion.
    expect(reconcile(recs, { ...PINS, cliVersion: "cli 2.0" }).replayFrom).toBe("o-lore");
    // The in-flight orders are re-queued either way.
    expect(reconcile(recs, planner).requeue).toEqual(["o-board", "o-mw", "o-fern", "o-x"]);
  });

  it("skips completions that failed (a patch conflict leaves no result)", () => {
    const recs = records([
      { t: "build.start", buildId: "b-1", prompt: "p", config: makeConfig({ pins: PINS }) },
      { t: "bot.spawn", bot: makeBot({ type: "archivist" }) },
      { t: "bot.spawn", bot: makeBot({ type: "planner" }) },
      create("o-empty", "archivist", "lore", 1),
      admit("o-empty"),
      start("o-empty", "lore"),
      { t: "order.complete", orderId: "o-empty", costUsd: 0 }, // no patch, no noop → failed
      create("o-case", "planner", "case", 2),
      admit("o-case"),
      start("o-case", "case"),
      { t: "order.complete", orderId: "o-case", patch: casePatch, costUsd: 0 },
    ]);
    expect(fold(recs).orders["o-empty"]?.state).toBe("failed");
    expect(reconcile(recs, { ...PINS, cliVersion: "cli 2.0" }).replayFrom).toBe("o-case");
  });
});

describe("prepareResume", () => {
  it("sweeps the PID ledger before reading the journal", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ce-resume-"));
    try {
      const recs = midBuild();
      const path = join(dir, "journal.jsonl");
      await writeFile(path, `${recs.map((r) => encode(r)).join("\n")}\n`);
      const order: string[] = [];
      const probe: ProcessProbe = {
        startTimeOf: async () => undefined,
        killTree: async () => {},
      };
      const ledger: Pick<PidLedger, "sweep"> = {
        sweep: async (p) => {
          expect(p).toBe(probe);
          order.push("sweep");
          return { killed: [7], skipped: [] };
        },
      };
      const r = await prepareResume({ journalPath: path, pidLedger: ledger, probe, pins: PINS });
      order.push("done");
      expect(order).toEqual(["sweep", "done"]);
      expect(r.swept).toEqual({ killed: [7], skipped: [] });
      expect(r.records).toEqual(recs);
      expect(r.tornTail).toBe(false);
      expect(r.requeue).toEqual(["o-board", "o-mw", "o-fern", "o-x"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

// ── The engine's resume path ────────────────────────────────────────────────────────────────────

const ASSESS = { satisfied: false, progressing: true, looping: false, note: "on track" };
const turn = (over: Partial<DirectorTurn> = {}): DirectorTurn => ({ assessment: ASSESS, ...over });
const LORE: BotRunOutcome = { kind: "done", patch: lorePatch, costUsd: 0.05 };

interface Rig {
  engine: BurrowEngine;
  clock: FakeClock;
  records: JournalRecord[];
  calls: ScriptedExecutor["calls"];
}

const engines: BurrowEngine[] = [];
afterEach(() => {
  for (const e of engines.splice(0)) e.cancel();
});

function rig(opts: {
  turns: DirectorTurn[];
  script?: Record<string, ScriptStep | ScriptStep[]>;
  memo: ResultMemo;
  clockStart?: number;
}): Rig {
  const clock = new FakeClock(opts.clockStart ?? 0);
  const executor = new ScriptedExecutor(opts.script ?? {}, clock);
  const recs: JournalRecord[] = [];
  const engine = createBurrowEngine({
    executor: {
      run(req) {
        req.onActivity();
        return executor.run(req);
      },
    },
    director: new ScriptedDirector(opts.turns).run,
    journal: { append: async (r) => void recs.push(r) },
    clock,
    resources: { snapshot: () => ({ at: clock.now(), freeMemMb: 16_000, cpus: 8 }) },
    memo: opts.memo,
    pidLedger: { record: async () => {}, remove: async () => {} },
    checks: { afterWrite: async () => [], onFinishRefused: async () => [] },
    dataset: { index: { bySlug: new Map() }, worldSummary: "A bridge." },
    onEvent: () => {},
    config: { newBuildId: () => "b-1" },
  });
  engines.push(engine);
  return { engine, clock, records: recs, calls: executor.calls };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 4; i++) await new Promise<void>((r) => setImmediate(r));
}

async function advance(r: Rig, ms: number, step = 50): Promise<void> {
  await flush();
  for (let t = 0; t < ms; t += step) {
    r.clock.advance(Math.min(step, ms - t));
    await flush();
  }
}

function memoStore(): ResultMemo & { puts: string[] } {
  const store = new Map<string, BotRunOutcome>();
  const puts: string[] = [];
  return {
    puts,
    get: async (k) => store.get(k),
    put: async (k, o) => {
      puts.push(k);
      store.set(k, o);
    },
  };
}

const T_LORE = turn({
  spawn: [{ type: "archivist", name: "Ash" }],
  orders: [{ id: "o-lore", to: "archivist-1", task: "Write the lore.", slot: "lore" }],
});

describe("engine.resume", () => {
  it("interrupts and re-queues in-flight orders once; an interrupted one only needs the requeue", () => {
    const recs = midBuild();
    const r = rig({ turns: [], memo: memoStore(), clockStart: 10_000 });
    const plan = r.engine.resume(recs, PINS);
    expect(plan).toEqual({ requeue: ["o-board", "o-mw", "o-fern", "o-x"] });
    const added = r.records.flatMap((x) =>
      "a" in x && (x.a.t === "order.end" || x.a.t === "order.requeue")
        ? [`${x.a.t}:${x.a.orderId}`]
        : [],
    );
    expect(added).toEqual([
      "order.end:o-board",
      "order.requeue:o-board",
      "order.end:o-mw",
      "order.requeue:o-mw",
      "order.end:o-fern",
      "order.requeue:o-fern",
      "order.requeue:o-x",
    ]);
    // The appended records continue the journal's seq, and the whole journal folds to the live state.
    expect(r.records[0]?.seq).toBe(recs.length + 1);
    expect(fold([...recs, ...r.records])).toEqual(r.engine.workbench());
  });

  it("reports where to replay from when the app's pins differ from the build's", () => {
    const r = rig({ turns: [], memo: memoStore(), clockStart: 10_000 });
    const plan = r.engine.resume(midBuild(), { ...PINS, cliVersion: "cli 2.0" });
    expect(plan.replayFrom).toBe("o-lore");
  });

  it("completes a re-queued order from the memo without running it again", async () => {
    const memo = memoStore();
    // The first process: o-lore is running when the "crash" snapshot is taken…
    const a = rig({
      turns: [T_LORE],
      script: { "o-lore": { outcome: LORE, delayMs: 1000 } },
      memo,
    });
    a.engine.start(
      "a mystery at the old bridge",
      makeConfig({ critics: "off", studio: false, pins: PINS }),
    );
    await advance(a, 400);
    expect(fold(a.records).orders["o-lore"]?.state).toBe("running");
    const snapshot = [...a.records];
    // …and its run finishes and memoises the result before the journal records the completion.
    await advance(a, 1000);
    expect(a.calls.map((c) => c.order.id)).toEqual(["o-lore"]);
    expect(memo.puts).toHaveLength(1);

    // The restarted process resumes from the snapshot with an executor that has no script at all.
    const b = rig({ turns: [turn(), turn(), turn()], memo, clockStart: 5_000 });
    const plan = b.engine.resume(snapshot, PINS);
    expect(plan.requeue).toEqual(["o-lore"]);
    await advance(b, 1500);
    expect(b.calls).toEqual([]);
    const wb = b.engine.workbench();
    expect(wb?.orders["o-lore"]?.state).toBe("completed");
    expect(wb?.slots.lore?.value).toEqual({ cards: [{ id: "card-bridge" }] });
    const ends = b.records.flatMap((x) =>
      "a" in x && "orderId" in x.a && x.a.orderId === "o-lore" ? [x.a.t] : [],
    );
    expect(ends).toEqual([
      "order.end",
      "order.requeue",
      "order.admit",
      "order.start",
      "order.complete",
    ]);
    expect(fold([...snapshot, ...b.records])).toEqual(wb);
  });
});

// ── Studio replay by path (WO12.B8) ─────────────────────────────────────────────────────────────

describe("planResume: studio replay by path", () => {
  const SPINS: BurrowPins = {
    promptHashes: { designer: "d1", coder: "c1", artist: "a1", sound: "s1" },
    cliVersion: "2.0.0",
    cliVersions: { claude: "2.0.0" },
  };

  const file = (path: string, version: number): ReadEntry => ({ kind: "file", path, version });
  const tree = (glob: string): ReadEntry => ({ kind: "tree", glob, maxVersion: 9, count: 1 });
  const put = (path: string) => ({ path, hash: "1".repeat(64), bytes: 1 });

  /** A completed studio order with its read set, and the journal record that committed it. */
  function done(
    seq: number,
    id: string,
    botType: "designer" | "coder" | "artist" | "sound",
    readSet: ReadEntry[],
    writes: FileWrite[],
  ): { order: OrderRecord; rec: JournalRecord } {
    return {
      order: makeOrder({
        id,
        botType,
        botId: `${botType}-1`,
        state: "completed",
        createdSeq: seq,
        readSet,
      }),
      rec: { seq, at: seq, a: { t: "order.complete", orderId: id, writes, costUsd: 0 } },
    };
  }

  function studioBuild(
    orders: { order: OrderRecord; rec: JournalRecord }[],
    pins: BurrowPins = SPINS,
  ) {
    const wb = makeWb({
      config: makeConfig({ studio: true, pins }),
      orders: Object.fromEntries(orders.map((o) => [o.order.id, o.order])),
    });
    return { wb, records: orders.map((o) => o.rec) };
  }

  const design = () => done(1, "o-design", "designer", [], [put("design.md")]);
  const core = () =>
    done(2, "o-core", "coder", [file("design.md", 1)], [put("src/core.ts"), put("src/util.ts")]);
  const ui = () => done(3, "o-ui", "coder", [tree("src/**")], [put("src/ui.ts")]);
  const art = () => done(4, "o-art", "artist", [file("lore/bridge.md", 1)], [put("assets/a.png")]);
  const snd = () => done(5, "o-snd", "sound", [tree("sounds/**")], [put("sounds/a.ogg")]);

  it("re-runs the changed role's orders and everything whose read set touches a path they wrote", () => {
    const { wb, records } = studioBuild([design(), core(), ui(), art(), snd()]);
    const now = { ...SPINS, promptHashes: { ...SPINS.promptHashes, designer: "d2" } };
    const plan = planResume(wb, records, now);
    expect(plan.replayFrom).toBe("o-design");
    // o-core read design.md; o-ui's tree over src/** covers what o-core re-wrote; art and sound read neither.
    expect(plan.replay).toEqual(["o-design", "o-core", "o-ui"]);
  });

  it("counts a tree read over a rewritten path, in any case", () => {
    const only = [
      design(),
      done(2, "o-core", "coder", [file("DESIGN.md", 1)], [put("src/Core.ts")]),
      done(3, "o-ui", "coder", [tree("src/**")], [put("src/ui.ts")]),
    ];
    const { wb, records } = studioBuild(only);
    const now = { ...SPINS, promptHashes: { ...SPINS.promptHashes, designer: "d2" } };
    expect(planResume(wb, records, now).replay).toEqual(["o-design", "o-core", "o-ui"]);
  });

  it("counts a deleted path as written, and a read of a missing file the re-run creates", () => {
    const orders = [
      design(),
      done(2, "o-clean", "coder", [file("design.md", 1)], [{ path: "src/old.ts", deleted: true }]),
      done(3, "o-user", "coder", [file("src/old.ts", 4)], [put("src/user.ts")]),
      done(4, "o-new", "coder", [file("src/user.ts", 0)], [put("src/new.ts")]),
    ];
    const { wb, records } = studioBuild(orders);
    const now = { ...SPINS, promptHashes: { ...SPINS.promptHashes, designer: "d2" } };
    expect(planResume(wb, records, now).replay).toEqual(["o-design", "o-clean", "o-user", "o-new"]);
  });

  it("ignores an order that completed before the re-run order, and the writes of a stale attempt", () => {
    const early = done(0, "o-early", "coder", [tree("design.md")], [put("src/early.ts")]);
    const art2 = done(3, "o-art", "artist", [file("design.md", 1)], [put("assets/a.png")]);
    const reader = done(4, "o-reader", "coder", [file("src/stale.ts", 0)], [put("src/r.ts")]);
    const orders = [early, design(), art2, reader];
    const { wb } = studioBuild(orders);
    // o-art's first attempt went stale (a rerun) after writing src/stale.ts; its accepted commit is the last record.
    const staleTry: JournalRecord = {
      seq: 2,
      at: 2,
      a: { t: "order.complete", orderId: "o-art", writes: [put("src/stale.ts")], costUsd: 0 },
    };
    const records = [early.rec, design().rec, staleTry, art2.rec, reader.rec];
    const now = { ...SPINS, promptHashes: { ...SPINS.promptHashes, designer: "d2" } };
    // o-early read design.md but completed before o-design; o-reader read only what the stale attempt wrote.
    expect(planResume(wb, records, now).replay).toEqual(["o-design", "o-art"]);
  });

  it("replays everything when the CLI version changed (per provider; the old pin counts as claude's)", () => {
    const { wb, records } = studioBuild([design(), core(), art()]);
    const plan = planResume(wb, records, { ...SPINS, cliVersions: { claude: "2.1.0" } });
    expect(plan.replayFrom).toBe("o-design");
    expect(plan.replay).toEqual(["o-design", "o-core", "o-art"]);
    // The same version, spelled only through the legacy field, is no change.
    const legacy = studioBuild([design()], { ...SPINS });
    expect(planResume(legacy.wb, legacy.records, { ...SPINS }).replayFrom).toBeUndefined();
    const { cliVersions: _c, ...old } = SPINS;
    expect(planResume(legacy.wb, legacy.records, old).replayFrom).toBeUndefined();
  });

  it("changes nothing when no pin changed, and replays nothing for a role with no completed order", () => {
    const { wb, records } = studioBuild([design(), core()]);
    expect(planResume(wb, records, SPINS).replay).toBeUndefined();
    const now = { ...SPINS, promptHashes: { ...SPINS.promptHashes, sound: "s2" } };
    expect(planResume(wb, records, now).replay).toBeUndefined();
  });

  it("leaves mystery plans exactly as they were: no replay list, the CLI pin is cliVersion", () => {
    const recs = midBuild();
    const plan = reconcile(recs, {
      ...PINS,
      promptHashes: { ...PINS.promptHashes, planner: "p2" },
    });
    expect(plan.replayFrom).toBe("o-case");
    expect("replay" in plan).toBe(false);
    // `cliVersions` is ignored on a mystery build.
    const same = reconcile(recs, { ...PINS, cliVersions: { claude: "other" } });
    expect(same.replayFrom).toBeUndefined();
  });
});
