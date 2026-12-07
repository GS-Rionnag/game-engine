/**
 * WO12.B1b: the studio reducer — commits through the file store, read-set staleness and reruns, the role / read-only /
 * lease checks, `files.engine` and its reason table, the records and their events, gate keys, host-only
 * `budget.raise`, and mystery builds left exactly as they were (Phase N §2.2, §2.4, §8).
 */
import { readFileSync } from "node:fs";
import {
  BuildResult,
  DesignMeta,
  FuzzResult,
  GameJson,
  type PathGlob,
  ProofResult,
  type Sha256,
  StringsReport,
} from "@ce/contracts";
import { describe, expect, it } from "vitest";
import {
  type BurrowAction,
  type EventBody,
  type FileRecord,
  type FileWrite,
  fold,
  IllegalAction,
  type JournalRecord,
  MAX_RERUNS,
  type OrderRecord,
  type ReadEntry,
  reduce,
  type TesterReport,
  type Workbench,
} from "../../src/burrow";
import { emptyOverlay, stage } from "../../src/burrow/files";
import { makeBot, makeConfig, makeOrder, makeWb } from "./helpers";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../../../contracts/fixtures/${name}`, import.meta.url), "utf8"));

const h = (n: number): Sha256 => n.toString(16).padStart(64, "0");
const KEY = "a".repeat(64);
const KEY2 = "b".repeat(64);

function deepFreeze<T>(x: T): T {
  if (x !== null && typeof x === "object" && !Object.isFrozen(x)) {
    Object.freeze(x);
    for (const v of Object.values(x as Record<string, unknown>)) deepFreeze(v);
  }
  return x;
}

function run(wb: Workbench, ...actions: BurrowAction[]): { wb: Workbench; events: EventBody[] } {
  const events: EventBody[] = [];
  let cur = wb;
  for (const a of actions) {
    const r = reduce(deepFreeze(cur), deepFreeze(a));
    events.push(...r.events);
    cur = r.wb;
  }
  return { wb: cur, events };
}

const types = (events: EventBody[]) => events.map((e) => e.type);

function rec(path: string, version: number, extra: Partial<FileRecord> = {}): FileRecord {
  return { path, hash: h(version), bytes: 10, version, by: "engine", ...extra };
}

const table = (...rs: FileRecord[]): Record<string, FileRecord> =>
  Object.fromEntries(rs.map((r) => [r.path.toLowerCase(), r]));

const put = (path: string, hash = h(900), bytes = 12): FileWrite => ({ path, hash, bytes });
const del = (path: string): FileWrite => ({ path, deleted: true });

/** A running coder order leasing `writes`. */
function coder(o: Partial<OrderRecord> = {}): OrderRecord {
  return makeOrder({
    id: "o-code",
    botType: "coder",
    slot: null,
    state: "running",
    attempt: 1,
    readVersions: {},
    writes: ["src/game/**"],
    module: "game-core",
    ...o,
  });
}

/** A studio workbench at version 6 with a few files and the given orders. */
function studio(orders: OrderRecord[] = [coder()], wb: Partial<Workbench> = {}): Workbench {
  return makeWb({
    config: makeConfig({ studio: true }),
    version: 6,
    files: table(
      rec("src/game/main.ts", 3),
      rec("src/game/old.ts", 4),
      rec("src/ce/index.ts", 1),
      rec("design.md", 5),
      rec("game.json", 2),
      rec("src/text/strings.ts", 6),
    ),
    orders: Object.fromEntries(orders.map((o) => [o.id, o])),
    bots: { "coder-1": makeBot({ type: "coder" }) },
    ...wb,
  });
}

const complete = (
  writes: FileWrite[],
  reads: ReadEntry[] = [],
  extra: Partial<Extract<BurrowAction, { t: "order.complete" }>> = {},
): BurrowAction => ({
  t: "order.complete",
  orderId: "o-code",
  writes,
  reads,
  costUsd: 0.1,
  ...extra,
});

describe("order.complete commits files (studio)", () => {
  it("commits all writes at one version, emits file events, keeps the read set and report", () => {
    const reads: ReadEntry[] = [{ kind: "file", path: "design.md", version: 5 }];
    const { wb, events } = run(
      studio(),
      complete([put("src/game/main.ts"), put("src/game/new.ts"), del("src/game/old.ts")], reads, {
        report: { summary: "Wrote the loop." },
      }),
    );
    expect(wb.version).toBe(7);
    expect(wb.files?.["src/game/main.ts"]).toMatchObject({
      version: 7,
      by: "o-code",
      hash: h(900),
    });
    expect(wb.files?.["src/game/new.ts"]).toMatchObject({ version: 7, by: "o-code" });
    expect(wb.files?.["src/game/old.ts"]).toMatchObject({ version: 7, deleted: true });
    expect(wb.appliedWrites).toBe(1);
    expect(wb.costUsd).toBeCloseTo(0.1);
    expect(wb.orders["o-code"]).toMatchObject({
      state: "completed",
      readSet: reads,
      report: { summary: "Wrote the loop." },
      costUsd: 0.1,
    });
    expect(events).toEqual([
      {
        type: "file.written",
        path: "src/game/main.ts",
        by: "o-code",
        botId: "coder-1",
        bytes: 12,
        hash: h(900),
        version: 7,
        created: false,
      },
      {
        type: "file.written",
        path: "src/game/new.ts",
        by: "o-code",
        botId: "coder-1",
        bytes: 12,
        hash: h(900),
        version: 7,
        created: true,
      },
      { type: "file.deleted", path: "src/game/old.ts", by: "o-code", botId: "coder-1", version: 7 },
      {
        type: "workbench.versioned",
        version: 7,
        paths: ["src/game/main.ts", "src/game/new.ts", "src/game/old.ts"],
      },
      { type: "order.completed", orderId: "o-code", version: 7 },
    ]);
  });

  it("a refused commit applies nothing: one bad write fails the whole order", () => {
    const before = studio();
    const { wb, events } = run(
      before,
      complete([put("src/game/a.ts"), put("src/game/b.js")]), // .js is not allowed under src
    );
    expect(wb.files).toBe(before.files);
    expect(wb.version).toBe(6);
    expect(wb.appliedWrites).toBe(0);
    expect(wb.orders["o-code"]?.state).toBe("failed");
    expect(wb.orders["o-code"]?.reason).toMatch(/^extension-not-allowed: /);
    expect(wb.failuresByWork).toEqual({ "game-core": 1 });
    expect(types(events)).toEqual(["order.failed"]);
  });

  it("refuses a role writing outside its roots", () => {
    const scribe = coder({
      id: "o-code",
      botType: "scribe",
      botId: "scribe-1",
      writes: ["src/**"],
      module: "hud",
    });
    const { wb } = run(studio([scribe]), complete([put("src/game/main.ts")]));
    expect(wb.orders["o-code"]?.state).toBe("failed");
    expect(wb.orders["o-code"]?.reason).toMatch(/^outside-role: /);
    expect(wb.version).toBe(6);
  });

  it("refuses a role with no write roots any write (and a legacy role)", () => {
    for (const botType of ["tester", "planner"] as const) {
      const o = coder({ botType, writes: ["src/game/**"] });
      const { wb } = run(studio([o]), complete([put("src/game/x.ts")]));
      expect(wb.orders["o-code"]?.reason).toMatch(/^outside-role: /);
    }
  });

  it("refuses a bot writing ENGINE_OWNED, even a builder leasing src/**", () => {
    for (const botType of ["coder", "builder"] as const) {
      const o = coder({ botType, writes: ["src/**"] });
      for (const path of ["src/CE/index.ts", "src/ce/new.ts"]) {
        const { wb } = run(studio([o]), complete([put(path)]));
        expect(wb.orders["o-code"]?.reason).toMatch(/^read-only: /);
        expect(wb.files?.["src/ce/index.ts"]?.version).toBe(1);
      }
    }
  });

  it("refuses a write outside the order's lease", () => {
    const { wb } = run(studio(), complete([put("src/render/view.ts")]));
    expect(wb.orders["o-code"]?.reason).toMatch(/^not-leased: /);
  });

  it("a maker that changed nothing must say why; reviewers need not", () => {
    expect(run(studio(), complete([])).wb.orders["o-code"]?.reason).toMatch(/^empty-without-noop/);
    const noop = run(studio(), complete([], [], { noop: "already done" })).wb;
    expect(noop.orders["o-code"]).toMatchObject({ state: "completed", noop: "already done" });
    expect(noop.version).toBe(6);
    const critic = coder({ botType: "critic", writes: undefined, module: undefined });
    const r = run(studio([critic]), complete([], [], { report: { summary: "Fun." } }));
    expect(r.wb.orders["o-code"]).toMatchObject({
      state: "completed",
      report: { summary: "Fun." },
    });
    expect(types(r.events)).toEqual(["order.completed"]);
  });

  it("a late result of an ended run throws and applies nothing", () => {
    const done = coder({ state: "completed" });
    expect(() => reduce(studio([done]), complete([put("src/game/x.ts")]))).toThrow();
  });
});

describe("read-set staleness and order.rerun", () => {
  const staleRead: ReadEntry[] = [{ kind: "file", path: "design.md", version: 4 }];

  it("a stale read set re-runs the order (lease kept, not a failure) and commits nothing", () => {
    const before = studio();
    const { wb, events } = run(before, complete([put("src/game/main.ts")], staleRead));
    expect(wb.files).toBe(before.files);
    expect(wb.version).toBe(6);
    expect(wb.orders["o-code"]).toMatchObject({ state: "admitted", reruns: 1, costUsd: 0.1 });
    expect(wb.failuresByWork).toBeUndefined();
    expect(events).toEqual([{ type: "order.rerun", orderId: "o-code", stalePaths: ["design.md"] }]);
  });

  it("the stale run's memo key does not survive on the re-run order (B10)", () => {
    const { wb } = run(
      studio(),
      complete([put("src/game/main.ts")], staleRead, { memoKey: "a".repeat(64) }),
    );
    expect(wb.orders["o-code"]?.state).toBe("admitted");
    expect(wb.orders["o-code"]?.memoKey).toBeUndefined();
  });

  it("a tree read goes stale when a file under it was created or deleted since", () => {
    const tree: ReadEntry[] = [{ kind: "tree", glob: "src/text/**", maxVersion: 5, count: 0 }];
    const { events } = run(studio(), complete([put("src/game/main.ts")], tree));
    expect(events).toEqual([
      { type: "order.rerun", orderId: "o-code", stalePaths: ["src/text/strings.ts"] },
    ]);
  });

  it(`fails and escalates on the stale commit after ${MAX_RERUNS} reruns`, () => {
    // The order holds its glob lease (taken at admission, WO12.B3a): a re-start checks it.
    let wb = studio([coder()], {
      leases: { writers: {}, held: [{ glob: "src/game/**" as PathGlob, order: "o-code" }] },
    });
    const start: BurrowAction = {
      t: "order.start",
      orderId: "o-code",
      attempt: 1,
      readVersions: {},
    };
    for (let i = 1; i <= MAX_RERUNS; i++) {
      wb = run(wb, complete([put("src/game/main.ts")], staleRead)).wb;
      expect(wb.orders["o-code"]).toMatchObject({ state: "admitted", reruns: i });
      wb = run(wb, start).wb;
    }
    const last = run(wb, complete([put("src/game/main.ts")], staleRead));
    expect(last.wb.orders["o-code"]?.state).toBe("failed");
    expect(last.wb.orders["o-code"]?.reason).toMatch(/^escalated: /);
    expect(last.wb.failuresByWork).toEqual({ "game-core": 1 });
    expect(types(last.events)).toEqual(["order.failed"]);
  });

  it("a fresh read set commits", () => {
    const fresh: ReadEntry[] = [
      { kind: "file", path: "design.md", version: 5 },
      { kind: "file", path: "src/game/missing.ts", version: 0 },
      { kind: "tree", glob: "src/game/**", maxVersion: 4, count: 2 },
    ];
    const { wb } = run(studio(), complete([put("src/game/main.ts")], fresh));
    expect(wb.orders["o-code"]?.state).toBe("completed");
  });

  it("order.rerun (early staleness) re-runs a running order; refuses one that isn't", () => {
    const a: BurrowAction = { t: "order.rerun", orderId: "o-code", stalePaths: ["design.md"] };
    const { wb, events } = run(studio(), a);
    expect(wb.orders["o-code"]).toMatchObject({ state: "admitted", reruns: 1 });
    expect(events).toEqual([{ type: "order.rerun", orderId: "o-code", stalePaths: ["design.md"] }]);
    expect(() => reduce(wb, a)).toThrow(IllegalAction);
    expect(() => reduce(studio(), { ...a, stalePaths: [] })).toThrow(IllegalAction);
  });

  it("an engine write stales a live reader of that path", () => {
    const reads: ReadEntry[] = [{ kind: "file", path: "game.json", version: 2 }];
    const { wb, events } = run(
      studio(),
      { t: "files.engine", reason: "brief", files: [put("game.json", h(77), 300)] },
      complete([put("src/game/main.ts")], reads),
    );
    expect(wb.orders["o-code"]?.state).toBe("admitted");
    expect(events.at(-1)).toEqual({
      type: "order.rerun",
      orderId: "o-code",
      stalePaths: ["game.json"],
    });
  });
});

describe("files.engine", () => {
  const idle = (): Workbench => studio([]);

  it("bumps versions once and emits file.written { by: engine } without a botId", () => {
    const { wb, events } = run(idle(), {
      t: "files.engine",
      reason: "brief",
      files: [put("brief.md", h(5), 40), put("game.json", h(6), 50)],
    });
    expect(wb.version).toBe(7);
    expect(wb.files?.["brief.md"]).toMatchObject({ version: 7, by: "engine" });
    expect(wb.appliedWrites).toBe(0);
    expect(events).toEqual([
      {
        type: "file.written",
        path: "brief.md",
        by: "engine",
        bytes: 40,
        hash: h(5),
        version: 7,
        created: true,
      },
      {
        type: "file.written",
        path: "game.json",
        by: "engine",
        bytes: 50,
        hash: h(6),
        version: 7,
        created: false,
      },
      { type: "workbench.versioned", version: 7, paths: ["brief.md", "game.json"] },
    ]);
  });

  it.each([
    ["brief", put("design.md")],
    ["brief", del("brief.md")],
    ["lore", put("src/ce/index.ts")],
    ["world", put("lore/a.md")],
    ["credits", put("assets/other.json")],
    ["template", put("game.json")],
    ["template", put("lore/a.md")],
    ["template", put("assets/uploads/a.png")],
  ] as const)("the %s reason may not write %o", (reason, w) => {
    expect(() => reduce(idle(), { t: "files.engine", reason, files: [w] })).toThrow(IllegalAction);
  });

  it("follows the reason table for allowed paths", () => {
    const ok: [Extract<BurrowAction, { t: "files.engine" }>["reason"], FileWrite][] = [
      ["lore", put("lore/hero.md")],
      ["world", put("src/ce/world-data.ts")],
      ["credits", put("sounds/CREDITS.json")],
      ["template", put("src/ce/index.ts")],
      ["template", del("src/ce/index.ts")],
      ["template", put("src/game/fresh.ts")],
      ["template", put("src/render/view.ts")],
    ];
    for (const [reason, w] of ok) {
      expect(() => reduce(idle(), { t: "files.engine", reason, files: [w] })).not.toThrow();
    }
  });

  it("a template never overwrites or deletes a live bot file, but may recreate a deleted one", () => {
    const wb = idle();
    for (const w of [put("src/game/main.ts"), put("src/GAME/Main.ts"), del("src/game/main.ts")]) {
      expect(() => reduce(wb, { t: "files.engine", reason: "template", files: [w] })).toThrow(
        /template may not/,
      );
    }
    const gone = studio([], { files: table(rec("src/game/main.ts", 3, { deleted: true })) });
    const r = reduce(gone, {
      t: "files.engine",
      reason: "template",
      files: [put("src/game/main.ts")],
    });
    expect(r.wb.files?.["src/game/main.ts"]).toMatchObject({ version: 7, by: "engine" });
  });

  it("refuses a path a live order has leased (by its writes or a held lease)", () => {
    const busy = studio([coder({ writes: ["src/**"], module: undefined })]);
    expect(() =>
      reduce(busy, { t: "files.engine", reason: "template", files: [put("src/ce/kit.ts")] }),
    ).toThrow(/leased/);
    const held = studio([], {
      leases: { writers: {}, held: [{ glob: "lore/**" as PathGlob, order: "o-x" }] },
    });
    expect(() =>
      reduce(held, { t: "files.engine", reason: "lore", files: [put("lore/a.md")] }),
    ).toThrow(/leased/);
    const ended = studio([coder({ writes: ["src/**"], state: "completed" })]);
    expect(() =>
      reduce(ended, { t: "files.engine", reason: "template", files: [put("src/ce/kit.ts")] }),
    ).not.toThrow();
  });

  it("still runs refusePath and the folded-duplicate guard", () => {
    expect(() =>
      reduce(idle(), {
        t: "files.engine",
        reason: "lore",
        files: [put("lore/A.md"), put("lore/a.md")],
      }),
    ).toThrow(/folded-duplicate/);
    expect(() =>
      reduce(idle(), { t: "files.engine", reason: "lore", files: [put("lore/a.txt")] }),
    ).toThrow(IllegalAction);
  });
});

describe("records and their events", () => {
  const game = GameJson.parse(fixture("game.phaser.json"));
  const design = DesignMeta.parse(fixture("design-meta.json"));
  const build = BuildResult.parse(fixture("build-result.json"));
  const proof = ProofResult.parse(fixture("proof-passed.json"));
  const strings = StringsReport.parse({ key: KEY, strings: [], truncated: false });
  const fuzz = FuzzResult.parse({
    key: KEY,
    runs: 4,
    frames: 600,
    crashes: [],
    stuck: [],
    wins: [],
    passed: true,
  });
  const report: TesterReport = {
    verdict: "won",
    reason: "Reached the goal.",
    evidence: [{ kind: "route", routeId: "r-1" }],
    findings: [],
  };

  it("stores each record and emits its event", () => {
    const tester = coder({ id: "o-test", botType: "tester", writes: undefined });
    const { wb, events } = run(
      studio([coder(), tester]),
      { t: "design.set", design, orderId: "o-code" },
      { t: "game.write", game },
      { t: "build.result", result: build },
      { t: "build.result", result: { ...build, mode: "play" } },
      { t: "build.result", result: { ...build, mode: "export" } },
      { t: "proof.result", result: proof },
      { t: "strings.result", report: strings, capturedHash: KEY2 },
      { t: "fuzz.result", result: fuzz },
      { t: "tester.report", orderId: "o-test", report },
    );
    expect(wb.design).toEqual(design);
    expect(wb.game).toEqual(game);
    expect(wb.build).toEqual({ test: build, play: { ...build, mode: "play" } });
    expect(wb.proof).toEqual(proof);
    expect(wb.strings).toEqual({ key: KEY, extracted: strings, capturedHash: KEY2 });
    expect(wb.fuzz).toEqual(fuzz);
    expect(wb.testerReports).toEqual({ "o-test": report });
    expect(wb.version).toBe(6); // records are not file content
    expect(types(events)).toEqual([
      "design.updated",
      "game.updated",
      "build.result",
      "build.result",
      "build.result",
      "proof.result",
      "strings.checked",
      "fuzz.result",
    ]);
    expect(events[0]).toEqual({
      type: "design.updated",
      modules: design.modules.map((m) => ({ id: m.id, owner: m.owner, paths: m.paths })),
    });
    expect(events[6]).toMatchObject({ type: "strings.checked", key: KEY, extracted: 0 });
  });

  it("strings.checked counts captured entries only when the hash matches the latest proof", () => {
    const captured = { ...proof, capturedText: { hash: KEY2, entries: 42 } };
    const { events } = run(
      studio(),
      { t: "proof.result", result: captured },
      { t: "strings.result", report: strings, capturedHash: KEY2 },
      { t: "strings.result", report: strings, capturedHash: KEY },
    );
    expect(events[1]).toEqual({ type: "strings.checked", key: KEY, extracted: 0, captured: 42 });
    expect(events[2]).toEqual({ type: "strings.checked", key: KEY, extracted: 0, captured: 0 });
  });

  it("design.set and tester.report refuse unknown orders", () => {
    expect(() => reduce(studio(), { t: "design.set", design, orderId: "o-nope" })).toThrow(
      IllegalAction,
    );
    expect(() => reduce(studio(), { t: "tester.report", orderId: "o-nope", report })).toThrow(
      IllegalAction,
    );
  });

  it("stores the input key on gate and canon records", () => {
    const canonReport = { errors: [], warnings: [] } as unknown as Extract<
      BurrowAction,
      { t: "canon.result" }
    >["report"];
    const { wb } = run(
      studio(),
      { t: "gate.result", gate: "build", atVersion: 6, passed: true, key: KEY },
      { t: "gate.result", gate: "proof", atVersion: 6, passed: false, detail: "no win" },
      { t: "canon.result", atVersion: 6, key: KEY2, report: canonReport },
    );
    expect(wb.gates.build).toEqual({ gate: "build", atVersion: 6, passed: true, key: KEY });
    expect(wb.gates.proof).toEqual({
      gate: "proof",
      atVersion: 6,
      passed: false,
      detail: "no win",
    });
    // A studio canon record also stamps the seq it arrived at (WO12.B7a-fix).
    expect(wb.canon).toEqual({ atVersion: 6, key: KEY2, seq: wb.seq, report: canonReport });
  });
});

describe("budget.raise", () => {
  const raise: BurrowAction = { t: "budget.raise", hardCapUsd: 40 };

  it("is refused unless the record's origin is host", () => {
    expect(() => reduce(studio(), raise)).toThrow(IllegalAction);
    expect(() => reduce(studio(), raise, { origin: "engine" })).toThrow(IllegalAction);
    const r = reduce(studio(), raise, { origin: "host" });
    expect(r.events).toEqual([]);
  });

  it("fold passes each record's origin", () => {
    const start: BurrowAction = {
      t: "build.start",
      buildId: "b-1",
      prompt: "p",
      config: makeConfig({ studio: true }),
    };
    expect(() =>
      fold([
        { seq: 1, at: 0, a: start },
        { seq: 2, at: 1, a: raise, origin: "host" },
      ]),
    ).not.toThrow();
    expect(() =>
      fold([
        { seq: 1, at: 0, a: start },
        { seq: 2, at: 1, a: raise },
      ]),
    ).toThrow(IllegalAction);
  });
});

describe("files.ts carry-forwards (B1a review)", () => {
  it("stage() caps deletes at 200 changes too", () => {
    const files = table(...Array.from({ length: 201 }, (_, i) => rec(`src/f${i}.ts`, 1)));
    let o = emptyOverlay("o-1");
    for (let i = 0; i < 200; i++) {
      const r = stage(files, o, put(`src/n${i}.ts`));
      if (!r.ok) throw new Error(r.refusal.message);
      o = r.overlay;
    }
    const r = stage(files, o, del("src/f0.ts"));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.refusal.code).toBe("too-many-writes");
    // Deleting a path already staged replaces that change and fits.
    expect(stage(files, o, del("src/n0.ts")).ok).toBe(true);
  });
});

describe("mystery builds are unchanged", () => {
  /** A mystery journal that also carries studio actions (which a mystery build ignores). */
  function journal(withStudio: boolean): JournalRecord[] {
    const config = makeConfig();
    const actions: BurrowAction[] = [
      { t: "build.start", buildId: "b-m", prompt: "a mystery", config },
      { t: "bot.spawn", bot: makeBot() },
      { t: "order.create", order: makeOrder({ id: "o-lore", queuedAt: 1 }) },
      { t: "order.admit", orderId: "o-lore" },
      { t: "order.start", orderId: "o-lore", attempt: 1, readVersions: { lore: 0 } },
      ...(withStudio
        ? ([
            { t: "files.engine", reason: "lore", files: [put("lore/a.md")] },
            { t: "order.rerun", orderId: "o-lore", stalePaths: ["lore/a.md"] },
            { t: "game.write", game: GameJson.parse(fixture("game.phaser.json")) },
            { t: "budget.raise", hardCapUsd: 99 },
          ] satisfies BurrowAction[])
        : []),
      {
        t: "order.complete",
        orderId: "o-lore",
        patch: {
          slot: "lore",
          ops: [{ op: "append", field: "cards", items: [{ id: "c1" }] }],
        },
        writes: [put("src/x.ts")],
        reads: [{ kind: "file", path: "design.md", version: 9 }],
        costUsd: 0.2,
      },
      {
        t: "gate.result",
        gate: "tester",
        atVersion: 1,
        passed: true,
        detail: { ok: true, reasons: [] },
      },
      { t: "build.finish", title: "T", pitch: "P" },
    ];
    return actions.map((a, i) => ({ seq: i + 1, at: 100, a }));
  }

  it("an old mystery journal replays identically; studio actions are ignored", () => {
    const plain = journal(false);
    const live = plain.reduce<Workbench | undefined>(
      (wb, r) => ("a" in r ? reduce(wb ?? makeWb(), r.a, r).wb : wb),
      undefined,
    );
    const folded = fold(plain);
    expect(folded).toStrictEqual(live);
    expect(folded.version).toBe(1);
    expect(folded.files).toBeUndefined();
    expect(folded.orders["o-lore"]).toMatchObject({ state: "completed", costUsd: 0.2 });
    expect(folded.orders["o-lore"]?.readSet).toBeUndefined();

    const mixed = fold(journal(true));
    const { seq: _a, ...m } = mixed;
    const { seq: _b, ...f } = folded;
    expect(m).toStrictEqual(f);
  });
});
