/**
 * WO12.B3a: the reducer leases an order's write globs at admission and releases them on every end (studio), while a
 * mystery build keeps its slot leases exactly as before (Phase N §2.2, §2.6).
 */
import { readFileSync } from "node:fs";
import {
  Brief,
  type BuildResult,
  DesignMeta,
  GameJson,
  type OrderSpec,
  type PathGlob,
} from "@ce/contracts";
import { describe, expect, it } from "vitest";
import {
  type BurrowAction,
  fold,
  IllegalAction,
  type JournalRecord,
  MAX_RERUNS,
  type OrderRecord,
  reduce,
  type Workbench,
} from "../../src/burrow";
import { PathLeaseHeld } from "../../src/burrow/paths-leases";
import { makeBot, makeConfig, makeOrder, makeWb } from "./helpers";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../../../contracts/fixtures/${name}`, import.meta.url), "utf8"));
const design = DesignMeta.parse(
  JSON.parse(
    readFileSync(new URL("../../../contracts/fixtures/design-meta.json", import.meta.url), "utf8"),
  ),
);

const failingTest: BuildResult = {
  mode: "test",
  key: "a".repeat(64),
  ok: false,
  diagnostics: [
    { source: "tsc", severity: "error", file: "src/hud/b.ts", line: 1, message: "Type error" },
  ],
  counts: { errors: 1, warnings: 0 },
  truncated: false,
  durationMs: 5,
};

function deepFreeze<T>(x: T): T {
  if (x !== null && typeof x === "object" && !Object.isFrozen(x)) {
    Object.freeze(x);
    for (const v of Object.values(x as Record<string, unknown>)) deepFreeze(v);
  }
  return x;
}

const run = (wb: Workbench, ...actions: BurrowAction[]): Workbench =>
  actions.reduce((cur, a) => reduce(deepFreeze(cur), deepFreeze(a)).wb, wb);

/** A queued studio order of `botType` with spec `writes` / `module` (none when omitted). */
function queued(
  id: string,
  botType: OrderRecord["botType"],
  spec: Pick<OrderSpec, "writes" | "module"> = {},
): OrderRecord {
  const botId = `${botType}-1`;
  return makeOrder({
    id,
    botType,
    botId,
    slot: null,
    spec: { id, to: botId, task: "work", ...spec },
  });
}

function studio(orders: OrderRecord[], wb: Partial<Workbench> = {}): Workbench {
  return makeWb({
    config: makeConfig({ studio: true }),
    design,
    orders: Object.fromEntries(orders.map((o) => [o.id, o])),
    ...wb,
  });
}

const admit = (orderId: string): BurrowAction => ({ t: "order.admit", orderId });
const start = (orderId: string, attempt = 1): BurrowAction => ({
  t: "order.start",
  orderId,
  attempt,
  readVersions: {},
});
const put = (path: string) => ({ path, hash: "1".repeat(64), bytes: 3 });

describe("glob leases at admission (studio)", () => {
  it("overlapping folded globs block admission until the holder ends", () => {
    const a = queued("o-a", "coder", { module: "game-core", writes: ["src/Game/**"] });
    const b = queued("o-b", "coder", { module: "game-core", writes: ["src/game/a.ts"] });
    const wb = run(studio([a, b]), admit("o-a"));
    expect(wb.leases.held).toEqual([{ glob: "src/Game/**", order: "o-a" }]);
    expect(wb.orders["o-a"]).toMatchObject({ state: "admitted", writes: ["src/Game/**"] });
    expect(() => reduce(wb, admit("o-b"))).toThrow(PathLeaseHeld);
    const after = run(wb, { t: "order.end", orderId: "o-a", to: "canceled" }, admit("o-b"));
    expect(after.leases.held).toEqual([{ glob: "src/game/a.ts", order: "o-b" }]);
  });

  it("disjoint globs run together", () => {
    const a = queued("o-a", "coder", { module: "game-core" });
    const h = queued("o-h", "coder", { module: "hud" });
    const s = queued("o-s", "artist", { module: "sprites" });
    const wb = run(studio([a, h, s]), admit("o-a"), admit("o-h"), admit("o-s"), start("o-a"));
    expect(wb.orders["o-a"]?.state).toBe("running");
    expect(wb.orders["o-h"]?.state).toBe("admitted");
    expect(wb.leases.held?.map((l) => `${l.order}:${l.glob}`)).toEqual([
      "o-a:src/game/**",
      "o-a:src/main.ts",
      "o-h:src/hud/**",
      "o-s:assets/sprites/**",
      "o-s:src/assets/**",
    ]);
    expect(wb.leases.writers).toEqual({});
  });

  it("a module order without writes leases its module's paths", () => {
    const wb = run(studio([queued("o-a", "coder", { module: "game-core" })]), admit("o-a"));
    expect(wb.orders["o-a"]).toMatchObject({
      writes: ["src/game/**", "src/main.ts"],
      module: "game-core",
    });
  });

  it("refuses a coder without a module and a write outside its module", () => {
    const bare = studio([queued("o-a", "coder", { writes: ["src/game/**"] })]);
    expect(() => reduce(bare, admit("o-a"))).toThrow(IllegalAction);
    expect(() => reduce(bare, admit("o-a"))).toThrow(/module-required/);
    const outside = studio([
      queued("o-a", "coder", { module: "game-core", writes: ["src/hud/x.ts"] }),
    ]);
    expect(() => reduce(outside, admit("o-a"))).toThrow(/outside-module/);
  });

  it("refuses a coder and a builder writing src/CE/index.ts (§8)", () => {
    const wide = { ...design, modules: [{ ...design.modules[0], id: "all", paths: ["src/**"] }] };
    const ce = {
      ...failingTest,
      diagnostics: [{ ...failingTest.diagnostics[0], file: "src/CE/index.ts" }],
    };
    const wb = studio(
      [
        queued("o-c", "coder", { module: "all", writes: ["src/CE/index.ts"] }),
        queued("o-b", "builder", { writes: ["src/CE/index.ts"] }),
      ],
      { design: wide as DesignMeta, build: { test: ce as BuildResult } },
    );
    expect(() => reduce(wb, admit("o-c"))).toThrow(/read-only/);
    expect(() => reduce(wb, admit("o-b"))).toThrow(/read-only/);
  });

  it("the designer is exempt from module and leases only design.md", () => {
    const wb = run(studio([queued("o-d", "designer")], { design: undefined }), admit("o-d"));
    expect(wb.orders["o-d"]?.writes).toEqual(["design.md"]);
    expect(wb.leases.held).toEqual([{ glob: "design.md", order: "o-d" }]);
    const wrong = studio([queued("o-d", "designer", { writes: ["src/a.ts"] })]);
    expect(() => reduce(wrong, admit("o-d"))).toThrow(/design-only/);
  });

  it("the Builder is exempt from module and leases the diagnosed files", () => {
    const wb = run(
      studio([queued("o-b", "builder"), queued("o-h", "coder", { module: "hud" })], {
        build: { test: failingTest },
      }),
      admit("o-b"),
    );
    expect(wb.orders["o-b"]?.writes).toEqual(["src/hud/b.ts"]);
    expect(() => reduce(wb, admit("o-h"))).toThrow(PathLeaseHeld);
  });

  it("orders that write nothing lease nothing", () => {
    const wb = run(
      studio([queued("o-t", "tester"), queued("o-l", "archivist")]),
      admit("o-t"),
      admit("o-l"),
    );
    expect(wb.orders["o-t"]?.writes).toBeUndefined();
    expect(wb.leases.held ?? []).toEqual([]);
  });

  it("order.start requires the order's globs held", () => {
    const o = makeOrder({
      id: "o-a",
      botType: "coder",
      slot: null,
      state: "admitted",
      writes: ["src/game/**"],
      module: "game-core",
    });
    expect(() => reduce(studio([o]), start("o-a"))).toThrow(/doesn't hold the lease on src\/game/);
  });
});

describe("glob leases are released on every end", () => {
  const a = () => queued("o-a", "coder", { module: "game-core" });
  const b = () => queued("o-b", "coder", { module: "game-core", writes: ["src/main.ts"] });
  /** `o-a` running with its lease; `o-b` waiting on the same paths. */
  const busy = () => run(studio([a(), b()]), admit("o-a"), start("o-a"));

  const ends: [string, BurrowAction[]][] = [
    [
      "completed",
      [
        {
          t: "order.complete",
          orderId: "o-a",
          writes: [put("src/main.ts")],
          reads: [],
          costUsd: 0,
        },
      ],
    ],
    [
      "failed commit",
      [
        {
          t: "order.complete",
          orderId: "o-a",
          writes: [put("src/hud/x.ts")],
          reads: [],
          costUsd: 0,
        },
      ],
    ],
    ["failed", [{ t: "order.end", orderId: "o-a", to: "failed", reason: "boom" }]],
    ["rejected", [{ t: "order.end", orderId: "o-a", to: "rejected", reason: "no" }]],
    ["canceled", [{ t: "order.end", orderId: "o-a", to: "canceled" }]],
    ["interrupted", [{ t: "order.end", orderId: "o-a", to: "interrupted" }]],
    [
      "input-required, then failed",
      [
        { t: "order.end", orderId: "o-a", to: "input-required" },
        { t: "order.end", orderId: "o-a", to: "failed" },
      ],
    ],
  ];

  for (const [name, actions] of ends) {
    it(`${name}`, () => {
      const wb = run(busy(), ...actions);
      expect(wb.leases.held).toEqual([]);
      expect(run(wb, admit("o-b")).leases.held).toEqual([{ glob: "src/main.ts", order: "o-b" }]);
    });
  }

  it("canceled by the Director", () => {
    const wb = run(busy(), {
      t: "director.turn",
      turn: {
        assessment: { satisfied: false, progressing: true, looping: false, note: "n" },
        cancel: ["o-a"],
      },
      forced: false,
      rejections: [],
    });
    expect(wb.orders["o-a"]?.state).toBe("canceled");
    expect(wb.leases.held).toEqual([]);
  });

  it("a rerun, a retry and input-required keep the lease; escalation past MAX_RERUNS releases it", () => {
    const stale: BurrowAction = {
      t: "order.complete",
      orderId: "o-a",
      writes: [put("src/main.ts")],
      reads: [{ kind: "file", path: "design.md", version: 99 }],
      costUsd: 0,
    };
    let wb = busy();
    wb = run(
      wb,
      { t: "order.retry", orderId: "o-a", kind: "watchdog", delayMs: 0 },
      start("o-a", 2),
    );
    expect(heldOrders(wb)).toEqual(["o-a", "o-a"]);
    wb = run(wb, { t: "order.end", orderId: "o-a", to: "input-required" });
    expect(heldOrders(wb)).toEqual(["o-a", "o-a"]);
    wb = run(wb, start("o-a", 2));
    for (let i = 0; i < MAX_RERUNS; i++) {
      wb = run(wb, stale);
      expect(wb.orders["o-a"]?.state).toBe("admitted");
      expect(heldOrders(wb)).toEqual(["o-a", "o-a"]);
      wb = run(wb, start("o-a", 3 + i));
    }
    wb = run(wb, stale);
    expect(wb.orders["o-a"]?.state).toBe("failed");
    expect(wb.leases.held).toEqual([]);
  });

  it("a requeued (interrupted) order leases again at its next admission", () => {
    const wb = run(
      busy(),
      { t: "order.end", orderId: "o-a", to: "interrupted" },
      { t: "order.requeue", orderId: "o-a" },
      admit("o-a"),
    );
    expect(heldOrders(wb)).toEqual(["o-a", "o-a"]);
  });
});

const heldOrders = (wb: Workbench): string[] => (wb.leases.held ?? []).map((l) => l.order);

describe("replay", () => {
  it("is deterministic: live reduce and fold agree, twice", () => {
    const actions: BurrowAction[] = [
      { t: "build.start", buildId: "b-s", prompt: "a game", config: makeConfig({ studio: true }) },
      // A remix: the parent's approved brief opens the brief gate (WO12.B4-fix) for the coder orders below.
      {
        t: "project.import",
        from: { worldId: "sample-world", gameId: "parent-game" },
        files: [],
        brief: {
          version: 1,
          brief: Brief.parse(fixture("brief.json")),
          status: "approved",
          by: "director",
          at: "2026-12-01T10:00:00.000Z",
        },
        game: GameJson.parse(fixture("game.phaser.json")),
      },
      { t: "bot.spawn", bot: makeBot({ id: "coder-1", type: "coder" }) },
      { t: "design.set", design },
      { t: "order.create", order: queued("o-a", "coder", { module: "game-core" }) },
      { t: "order.create", order: queued("o-h", "coder", { module: "hud" }) },
      admit("o-a"),
      admit("o-h"),
      start("o-a"),
      {
        t: "order.complete",
        orderId: "o-a",
        writes: [put("src/main.ts")],
        reads: [],
        costUsd: 0.1,
      },
      // Created after o-a ended: while o-a was live the same module would attach to it (dupGuard).
      {
        t: "order.create",
        order: queued("o-b", "coder", { module: "game-core", writes: ["src/main.ts"] }),
      },
      admit("o-b"),
      { t: "order.end", orderId: "o-h", to: "canceled" },
    ];
    const records: JournalRecord[] = actions.map((a, i) => ({
      seq: i + 1,
      at: 100 + i,
      a,
      ...(a.t === "project.import" ? { origin: "host" as const } : {}),
    }));
    const live = records.reduce<Workbench | undefined>(
      (wb, r) => ("a" in r ? reduce(wb ?? makeWb(), r.a, r).wb : wb),
      undefined,
    );
    const once = fold(records);
    expect(once).toStrictEqual(live);
    expect(fold(records)).toStrictEqual(once);
    expect(once.leases).toStrictEqual({
      writers: {},
      held: [{ glob: "src/main.ts", order: "o-b" }],
    });
  });
});

describe("mystery slot leases are unchanged", () => {
  it("admission takes the slot only (no held list, no globs), every end releases it", () => {
    const o = makeOrder({
      id: "o-lore",
      slot: "lore",
      writes: ["src/game/**"] as PathGlob[],
    });
    const wb = run(makeWb({ orders: { "o-lore": o } }), admit("o-lore"));
    expect(wb.leases).toStrictEqual({ writers: { lore: "o-lore" } });
    expect(wb.orders["o-lore"]?.writes).toEqual(["src/game/**"]);
    const ended = run(wb, { t: "order.end", orderId: "o-lore", to: "canceled" });
    expect(ended.leases).toStrictEqual({ writers: {} });
  });

  it("a held slot still blocks a second writer", () => {
    const one = makeOrder({ id: "o-1", slot: "lore" });
    const two = makeOrder({ id: "o-2", slot: "lore" });
    const wb = run(makeWb({ orders: { "o-1": one, "o-2": two } }), admit("o-1"));
    expect(() => reduce(wb, admit("o-2"))).toThrow(/held by order o-1/);
  });

  it("a studio order with a slot leases both", () => {
    const o = { ...queued("o-a", "coder", { module: "hud" }), slot: "board" };
    const wb = run(studio([o]), admit("o-a"));
    expect(wb.leases).toStrictEqual({
      writers: { board: "o-a" },
      held: [{ glob: "src/hud/**", order: "o-a" }],
    });
    expect(run(wb, { t: "order.end", orderId: "o-a", to: "canceled" }).leases).toStrictEqual({
      writers: {},
      held: [],
    });
  });
});
