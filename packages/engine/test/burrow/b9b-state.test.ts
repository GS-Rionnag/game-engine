/**
 * WO12.B9b — the budget limits live in the workbench (a "continue" and a host `budget.raise` lift them), the engine
 * write table is narrowed (world → the world data file; template → create-only under `src/**`, never in a remix),
 * and the reducer runs the studio duplicate guard by work key (Phase N §2.5, §8 B9 / B1b / B3b).
 */
import { readFileSync } from "node:fs";
import { Brief, type BriefRecord, type Sha256 } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import {
  type BurrowAction,
  budgetLimits,
  buildDirectorSummary,
  decideBudget,
  type FileWrite,
  fold,
  IllegalAction,
  type JournalRecord,
  MAX_DIRECTOR_TURNS,
  MAX_ORDERS,
  type OrderRecord,
  reduce,
  type Workbench,
} from "../../src/burrow";
import { makeBot, makeConfig, makeOrder, makeWb } from "./helpers";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../../../contracts/fixtures/${name}`, import.meta.url), "utf8"));

const h = (n: number): Sha256 => n.toString(16).padStart(64, "0");
const put = (path: string): FileWrite => ({ path, hash: h(900), bytes: 12 });
const del = (path: string): FileWrite => ({ path, deleted: true });

const orders = (n: number): Record<string, OrderRecord> =>
  Object.fromEntries(
    Array.from({ length: n }, (_, i) => [
      `x-${i}`,
      makeOrder({ id: `x-${i}`, state: "completed" }),
    ]),
  );

const DEFAULTS = { hardCapUsd: 10, maxOrders: MAX_ORDERS, maxDirectorTurns: MAX_DIRECTOR_TURNS };

describe("a continue lifts the paused limit in the workbench", () => {
  const paused = (over: Partial<Workbench> = {}, studio = false): Workbench =>
    makeWb({
      config: makeConfig({ softCapUsd: 5, hardCapUsd: 10, studio }),
      costUsd: 16,
      crew: { paused: { reason: "budget", waits: 1 } },
      ...over,
    });

  it.each([false, true])(
    "crew.resume from a budget pause stores the step from max(used, limit) (studio %s)",
    (studio) => {
      const r = reduce(paused({}, studio), { t: "crew.resume" }, { origin: "host" });
      expect(r.wb.limits).toEqual({ ...DEFAULTS, hardCapUsd: 21 });
      expect(budgetLimits(r.wb).hardCapUsd).toBe(21);
      expect(decideBudget(r.wb)).not.toHaveProperty("pause");
      expect(r.events).toEqual([{ type: "crew.resumed" }]);
    },
  );

  it("steps stack: each continue lifts from the limit the one before stored", () => {
    let wb = reduce(paused({ costUsd: 10 }), { t: "crew.resume" }).wb;
    expect(wb.limits?.hardCapUsd).toBe(15);
    wb = reduce(
      { ...wb, costUsd: 15, crew: { paused: { reason: "budget", waits: 1 } } },
      {
        t: "crew.resume",
      },
    ).wb;
    expect(wb.limits?.hardCapUsd).toBe(20);
  });

  it("a resume from another pause, or with nothing at its limit, changes no limit", () => {
    const customer = reduce(paused({ crew: { paused: { reason: "customer", waits: 1 } } }), {
      t: "crew.resume",
    });
    expect(customer.wb.limits).toBeUndefined();
    const under = reduce(paused({ costUsd: 1 }), { t: "crew.resume" });
    expect(under.wb.limits).toBeUndefined();
  });

  it("the engine's heads-up is display text: only the resume lifts the limit", () => {
    const wb = paused({
      messages: [
        {
          seq: 1,
          from: "engine",
          to: "director",
          kind: "heads-up",
          text: "Budget limit cost: 999.00. The player continued the build.",
        },
      ],
    });
    expect(budgetLimits(wb)).toEqual(DEFAULTS);
  });

  it("an old B9 journal (heads-up, then crew.resume) replays to the same limits", () => {
    const config = makeConfig({ softCapUsd: 0.05, hardCapUsd: 0.2 });
    const actions: BurrowAction[] = [
      { t: "build.start", buildId: "b-1", prompt: "p", config },
      { t: "bot.spawn", bot: makeBot() },
      { t: "order.create", order: makeOrder({ id: "o-lore", queuedAt: 1 }) },
      { t: "order.admit", orderId: "o-lore" },
      { t: "order.start", orderId: "o-lore", attempt: 1, readVersions: { lore: 0 } },
      {
        t: "order.complete",
        orderId: "o-lore",
        patch: { slot: "lore", ops: [{ op: "append", field: "cards", items: [{ id: "c1" }] }] },
        costUsd: 0.25,
      },
      { t: "crew.pause", reason: "budget" },
      {
        t: "message",
        msg: {
          from: "engine",
          to: "director",
          kind: "heads-up",
          text: "Budget limit cost: 0.35. The player continued the build; the crew pauses again there.",
        },
      },
      { t: "crew.resume" },
    ];
    const records: JournalRecord[] = actions.map((a, i) => ({ seq: i + 1, at: 100, a }));
    const wb = fold(records);
    expect(wb.limits).toEqual({ ...DEFAULTS, hardCapUsd: 0.35 });
    expect(decideBudget(wb)).toEqual(expect.objectContaining({ notice: "soft" }));
  });

  it("the ledger shows the limits in force", () => {
    const wb = makeWb({
      orders: orders(3),
      limits: { hardCapUsd: 21, maxOrders: MAX_ORDERS + 50, maxDirectorTurns: 180 },
    });
    const { ledger } = buildDirectorSummary(wb, { sinceSeq: 0, worldSummary: "w" });
    expect(ledger).toContain(`- turns: 0/180 used`);
    expect(ledger).toContain(`- orders: 3/${MAX_ORDERS + 50} used`);
    expect(ledger).toContain("hard $21.00");
  });
});

describe("budget.raise (host origin) goes through applyRaise into wb.limits", () => {
  const studio = (over: Partial<Workbench> = {}): Workbench =>
    makeWb({ config: makeConfig({ studio: true, hardCapUsd: 10 }), ...over });

  it("stores the raised limits and keeps the others", () => {
    const r = reduce(
      studio(),
      { t: "budget.raise", hardCapUsd: 40, maxOrders: 300 },
      {
        origin: "host",
      },
    );
    expect(r.wb.limits).toEqual({ ...DEFAULTS, hardCapUsd: 40, maxOrders: 300 });
    const again = reduce(r.wb, { t: "budget.raise", maxDirectorTurns: 200 }, { origin: "host" });
    expect(again.wb.limits).toEqual({
      hardCapUsd: 40,
      maxOrders: 300,
      maxDirectorTurns: 200,
    });
  });

  it("refuses a raise applyRaise refuses, and any raise not from the host", () => {
    expect(() => reduce(studio(), { t: "budget.raise" }, { origin: "host" })).toThrow(
      /raise at least one limit/,
    );
    expect(() =>
      reduce(studio(), { t: "budget.raise", hardCapUsd: 5 }, { origin: "host" }),
    ).toThrow(/above the current/);
    const raised = studio({ limits: { ...DEFAULTS, maxOrders: 300 } });
    expect(() => reduce(raised, { t: "budget.raise", maxOrders: 250 }, { origin: "host" })).toThrow(
      IllegalAction,
    );
    expect(() => reduce(studio(), { t: "budget.raise", hardCapUsd: 40 })).toThrow(/host/);
  });

  it("a raise lifts the pause's limit: the following resume adds no step", () => {
    const wb = studio({ costUsd: 12, crew: { paused: { reason: "budget", waits: 1 } } });
    const raised = reduce(wb, { t: "budget.raise", hardCapUsd: 50 }, { origin: "host" }).wb;
    const resumed = reduce(raised, { t: "crew.resume" }, { origin: "host" }).wb;
    expect(resumed.limits).toEqual({ ...DEFAULTS, hardCapUsd: 50 });
  });
});

describe("files.engine: the narrowed reason table", () => {
  const idle = (over: Partial<Workbench> = {}): Workbench =>
    makeWb({ config: makeConfig({ studio: true }), ...over });
  const engine = (
    reason: Extract<BurrowAction, { t: "files.engine" }>["reason"],
    ...files: FileWrite[]
  ): BurrowAction => ({ t: "files.engine", reason, files });

  it("world writes exactly src/ce/world-data.ts", () => {
    expect(() => reduce(idle(), engine("world", put("src/ce/world-data.ts")))).not.toThrow();
    expect(() => reduce(idle(), engine("world", put("src/ce/index.ts")))).toThrow(IllegalAction);
    expect(() => reduce(idle(), engine("world", put("src/game/world.ts")))).toThrow(IllegalAction);
  });

  it("template creates bot-writable files only under src/**", () => {
    expect(() => reduce(idle(), engine("template", put("src/game/main.ts")))).not.toThrow();
    for (const p of ["design.md", "assets/hero.png", "sounds/hit.json"]) {
      expect(() => reduce(idle(), engine("template", put(p)))).toThrow(/may not touch/);
    }
  });

  it("in a remix a template may still seed the kit but creates nothing else", () => {

    expect(() => reduce(remix, engine("template", put("src/game/fresh.ts")))).toThrow(
      /remix keeps its parent's code/,
    );
    const seeded = reduce(remix, engine("template", put("src/ce/index.ts"))).wb;
    expect(() => reduce(seeded, engine("template", del("src/ce/index.ts")))).not.toThrow();
  });
});

describe("order.create runs the studio duplicate guard by work key", () => {
  const BRIEF = Brief.parse(fixture("brief.json"));
  const approved: BriefRecord = {
    version: 1,
    brief: BRIEF,
    status: "approved",
    by: "director",
    at: "2026-12-06T00:00:00.000Z",
  };
  const wbOf = (over: Partial<Workbench> = {}): Workbench =>
    makeWb({
      config: makeConfig({ studio: true }),
      bots: { "coder-1": makeBot({ id: "coder-1", type: "coder" }) },
      brief: { records: [approved], approved: 1, nextVersion: 2 },
      ...over,
    });
  const coder = (id: string, module: string, over: Partial<OrderRecord> = {}): OrderRecord =>
    makeOrder({
      id,
      botId: "coder-1",
      botType: "coder",
      slot: null,
      reads: [],
      spec: { id, to: "coder-1", task: "code", module },
      module,
      ...over,
    });

  it("a second order on a live module attaches to the first", () => {
    const first = reduce(wbOf(), { t: "order.create", order: coder("o-a", "game-core") }).wb;
    const second = reduce(first, { t: "order.create", order: coder("o-b", "game-core") }).wb;
    expect(second.orders["o-b"]).toMatchObject({ state: "queued", attachedTo: "o-a" });
    const other = reduce(first, { t: "order.create", order: coder("o-c", "hud") }).wb;
    expect(other.orders["o-c"]?.attachedTo).toBeUndefined();
  });

  it("a module with 2 failures escalates without counting another, naming the work", () => {
    const wb = wbOf({ failuresByWork: { "game-core": 2 } });
    const r = reduce(wb, { t: "order.create", order: coder("o-a", "game-core") });
    expect(r.wb.orders["o-a"]).toMatchObject({ state: "failed" });
    expect(r.wb.orders["o-a"]?.reason).toMatch(/^escalated: work game-core has failed 2 times/);
    expect(r.wb.failuresByWork).toEqual({ "game-core": 2 });
  });

  it("a failure bounces the order's work key, as dupGuard reads it", () => {
    const wb = reduce(wbOf(), { t: "order.create", order: coder("o-a", "game-core") }).wb;
    const r = reduce(wb, { t: "order.end", orderId: "o-a", to: "failed", reason: "x" });
    expect(r.wb.failuresByWork).toEqual({ "game-core": 1 });
  });
});
