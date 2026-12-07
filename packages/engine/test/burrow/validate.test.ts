/**
 * Director-turn validation: the item checks every build shares (orders, crew, cancel, mute, ask, waive). The studio
 * rules (brief gate, writes, readiness) are in validate-studio.test.ts. Before the first brief approval only Archivist
 * orders pass the gate, so the order checks here use archivists.
 */
import type { BotType, DirectorTurn, FindingRecord, OrderSpec } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import {
  type BotRecord,
  type DatasetIndex,
  MAX_ORDERS,
  validateTurn,
  type Workbench,
} from "../../src/burrow";
import { makeBot, makeConfig, makeOrder, makeWb } from "./helpers";

const NOW = 1_000;

const TYPES = [
  "archivist",
  "designer",
  "coder",
  "artist",
  "sound",
  "scribe",
  "tester",
  "critic",
] as const;

/** One live bot of each of eight studio roles, id `<type>-1`. */
const crew = (extra: BotRecord[] = []): Record<string, BotRecord> =>
  Object.fromEntries(
    [...TYPES.map((type) => makeBot({ type, name: `The ${type}` })), ...extra].map((b) => [
      b.id,
      b,
    ]),
  );

const wbWith = (over: Partial<Workbench> = {}): Workbench =>
  makeWb({ config: makeConfig(), bots: crew(), ...over });

const idx: DatasetIndex = {
  bySlug: new Map<string, unknown>([
    ["moth-warden", {}],
    ["owl", {}],
    ["bell-tower", {}],
  ]),
};

const turn = (over: Partial<DirectorTurn> = {}): DirectorTurn => ({
  assessment: { satisfied: false, progressing: true, looping: false, note: "going" },
  ...over,
});

const order = (id: string, to: string, over: Partial<OrderSpec> = {}): OrderSpec => ({
  id,
  to,
  task: `task ${id}`,
  ...over,
});

const finding = (id: string, category: FindingRecord["category"]): FindingRecord => ({
  id,
  severity: "major",
  category,
  claim: "Something is off.",
  evidence: [{ kind: "slug", slug: "owl" }],
  fixHint: "Fix it.",
  quip: "Hm.",
  persona: "speedrunner",
  status: "verified",
  confirmations: 1,
});

const paths = (r: { rejections: { path: string }[] }) => r.rejections.map((x) => x.path);

const completed = (n: number) =>
  Object.fromEntries(
    Array.from({ length: n }, (_, i) => [
      `x-${i}`,
      makeOrder({ id: `x-${i}`, state: "completed" }),
    ]),
  );

// ── validateTurn: orders ────────────────────────────────────────────────────────────────────────

describe("validateTurn orders", () => {
  it("turns an accepted order into a queued OrderRecord", () => {
    const wb = wbWith({ seq: 7 });
    const r = validateTurn(
      turn({ orders: [order("o-1", "archivist-1", { refs: ["owl"], priority: 3 })] }),
      wb,
      idx,
      NOW,
    );
    expect(r.rejections).toEqual([]);
    expect(r.orders).toEqual([
      {
        id: "o-1",
        spec: order("o-1", "archivist-1", { refs: ["owl"], priority: 3 }),
        botId: "archivist-1",
        botType: "archivist",
        origin: "director",
        state: "queued",
        attempt: 0,
        createdSeq: 8,
        queuedAt: NOW,
        costUsd: 0,
        prefixKey: "archivist",
      },
    ]);
    expect(r.accepted.orders).toHaveLength(1);
  });

  it("rejects an unknown ref at its index", () => {
    const r = validateTurn(
      turn({ orders: [order("o-1", "archivist-1", { refs: ["owl", "nobody"] })] }),
      wbWith(),
      idx,
      NOW,
    );
    expect(r.rejections).toEqual([
      { path: "orders[0].refs[1]", reason: expect.stringMatching(/nobody/) },
    ]);
    expect(r.orders).toEqual([]);
    expect(r.accepted.orders).toBeUndefined();
  });

  it("rejects a duplicate id, existing or earlier in the same turn", () => {
    const wb = wbWith({ orders: { "o-1": makeOrder({ id: "o-1", state: "completed" }) } });
    const r = validateTurn(
      turn({
        orders: [
          order("o-1", "archivist-1"),
          order("o-2", "archivist-1"),
          order("o-2", "archivist-1"),
        ],
      }),
      wb,
      idx,
      NOW,
    );
    expect(paths(r)).toEqual(["orders[0].id", "orders[2].id"]);
    expect(r.orders.map((o) => o.id)).toEqual(["o-2"]);
  });

  it("rejects a dependency cycle within the turn, and a self-dependency", () => {
    const r = validateTurn(
      turn({
        orders: [
          order("a", "archivist-1", { dependsOn: ["b"] }),
          order("b", "archivist-1", { dependsOn: ["a"] }),
          order("c", "archivist-1", { dependsOn: ["c"] }),
          order("d", "archivist-1"),
        ],
      }),
      wbWith(),
      idx,
      NOW,
    );
    expect(paths(r)).toEqual(["orders[0].dependsOn", "orders[1].dependsOn", "orders[2].dependsOn"]);
    for (const x of r.rejections) expect(x.reason).toMatch(/cycle/);
    expect(r.orders.map((o) => o.id)).toEqual(["d"]);
  });

  it("rejects an order that depends on a cyclic one", () => {
    const r = validateTurn(
      turn({
        orders: [
          order("a", "archivist-1", { dependsOn: ["b"] }),
          order("b", "archivist-1", { dependsOn: ["a"] }),
          order("c", "archivist-1", { dependsOn: ["a"] }),
        ],
      }),
      wbWith(),
      idx,
      NOW,
    );
    expect(paths(r)).toEqual([
      "orders[0].dependsOn",
      "orders[1].dependsOn",
      "orders[2].dependsOn[0]",
    ]);
    expect(r.orders).toEqual([]);
  });

  it("accepts forward and existing dependencies and emits dependencies first", () => {
    const wb = wbWith({ orders: { old: makeOrder({ id: "old", state: "running" }) } });
    const r = validateTurn(
      turn({
        orders: [
          order("late", "archivist-1", { dependsOn: ["early", "old"] }),
          order("early", "archivist-1"),
        ],
      }),
      wb,
      idx,
      NOW,
    );
    expect(r.rejections).toEqual([]);
    expect(r.orders.map((o) => o.id)).toEqual(["early", "late"]);
    expect(r.orders.map((o) => o.createdSeq)).toEqual([1, 2]);
    // The accepted turn keeps the Director's order.
    expect(r.accepted.orders?.map((o) => o.id)).toEqual(["late", "early"]);
  });

  it("rejects an unknown dependency", () => {
    const r = validateTurn(
      turn({ orders: [order("o-1", "archivist-1", { dependsOn: ["ghost"] })] }),
      wbWith(),
      idx,
      NOW,
    );
    expect(r.rejections).toEqual([
      { path: "orders[0].dependsOn[0]", reason: expect.stringMatching(/ghost/) },
    ]);
  });

  it("refuses dead dependencies and cascades to dependents; a completed one is fine", () => {
    const wb = wbWith({
      orders: {
        gone: makeOrder({ id: "gone", state: "failed" }),
        done: makeOrder({ id: "done", state: "completed" }),
      },
    });
    const r = validateTurn(
      turn({
        orders: [
          order("a", "archivist-1", { dependsOn: ["done"] }),
          order("b", "archivist-1", { dependsOn: ["gone"] }),
          order("c", "archivist-1", { dependsOn: ["b"] }),
        ],
      }),
      wb,
      idx,
      NOW,
    );
    expect(r.rejections).toEqual([
      { path: "orders[1].dependsOn[0]", reason: expect.stringMatching(/failed/) },
      { path: "orders[2].dependsOn[0]", reason: expect.stringMatching(/rejected/) },
    ]);
    expect(r.orders.map((o) => o.id)).toEqual(["a"]);
  });

  it("rejects an order to a dead or unknown bot", () => {
    const bots = crew([
      makeBot({ id: "archivist-2", type: "archivist", name: "Gone", alive: false }),
    ]);
    const r = validateTurn(
      turn({ orders: [order("o-1", "archivist-2"), order("o-2", "nobody-1")] }),
      wbWith({ bots }),
      idx,
      NOW,
    );
    expect(paths(r)).toEqual(["orders[0].to", "orders[1].to"]);
    expect(r.rejections[0]?.reason).toMatch(/retired|alive/);
  });

  it("accepts an order to a bot spawned in the same turn (ids are <type>-<n>)", () => {
    const r = validateTurn(
      turn({
        spawn: [
          { type: "archivist", name: "Quill" },
          { type: "archivist", name: "Nib" },
        ],
        orders: [
          order("o-1", "archivist-2", { refs: ["owl"] }),
          order("o-2", "archivist-3", { refs: ["moth-warden"] }),
        ],
      }),
      wbWith(),
      idx,
      NOW,
    );
    expect(r.rejections).toEqual([]);
    expect(r.bots.map((b) => [b.id, b.name, b.variant])).toEqual([
      ["archivist-2", "Quill", 1],
      ["archivist-3", "Nib", 2],
    ]);
    expect(r.orders.map((o) => o.botId)).toEqual(["archivist-2", "archivist-3"]);
  });

  it("requires a styleNote on a lead's first order only", () => {
    const lead = makeBot({ id: "archivist-2", type: "archivist", name: "Ochre", lead: true });
    const seasoned = makeBot({
      id: "archivist-3",
      type: "archivist",
      name: "Umber",
      lead: true,
      ordersIssued: 2,
    });
    const r = validateTurn(
      turn({
        spawn: [{ type: "archivist", name: "Quill", lead: true }],
        orders: [
          order("o-1", "archivist-2", { refs: ["owl"] }),
          order("o-2", "archivist-2", { refs: ["moth-warden"], styleNote: "terse" }),
          order("o-3", "archivist-3", { refs: ["bell-tower"] }),
          order("o-4", "archivist-4", { refs: ["owl"] }),
        ],
      }),
      wbWith({ bots: crew([lead, seasoned]), config: makeConfig({ crew: "large" }) }),
      idx,
      NOW,
    );
    expect(paths(r)).toEqual(["orders[0].styleNote", "orders[3].styleNote"]);
    expect(r.orders.map((o) => o.id)).toEqual(["o-2", "o-3"]);
  });

  it("rejects the order past the build's limit", () => {
    const r = validateTurn(
      turn({ orders: [order("o-last", "archivist-1"), order("o-over", "archivist-1")] }),
      wbWith({ orders: completed(MAX_ORDERS - 1) }),
      idx,
      NOW,
    );
    expect(r.orders.map((o) => o.id)).toEqual(["o-last"]);
    expect(r.rejections).toEqual([
      { path: "orders[1]", reason: expect.stringContaining(String(MAX_ORDERS)) },
    ]);
  });

  it("a continue at the order limit lets the next order through, up to the next step", () => {
    const continued = { hardCapUsd: 10, maxOrders: MAX_ORDERS + 50, maxDirectorTurns: 150 };
    const next = turn({ orders: [order("o-next", "archivist-1")] });
    expect(validateTurn(next, wbWith({ orders: completed(MAX_ORDERS) }), idx, NOW).orders).toEqual(
      [],
    );
    const r = validateTurn(
      next,
      wbWith({ orders: completed(MAX_ORDERS), limits: continued }),
      idx,
      NOW,
    );
    expect(r.rejections).toEqual([]);
    expect(r.orders.map((o) => o.id)).toEqual(["o-next"]);
    const over = validateTurn(
      turn({ orders: [order("o-over", "archivist-1")] }),
      wbWith({ orders: completed(MAX_ORDERS + 50), limits: continued }),
      idx,
      NOW,
    );
    expect(over.orders).toEqual([]);
    expect(over.rejections).toEqual([
      { path: "orders[0]", reason: expect.stringContaining(String(MAX_ORDERS + 50)) },
    ]);
  });

  it("accepts good orders around bad ones", () => {
    const r = validateTurn(
      turn({
        orders: [
          order("o-1", "archivist-1", { refs: ["owl"] }),
          order("o-2", "archivist-1", { refs: ["nope"] }),
          order("o-3", "archivist-1", { refs: ["owl"] }),
          order("o-4", "ghost-1"),
          order("o-5", "archivist-1"),
        ],
      }),
      wbWith(),
      idx,
      NOW,
    );
    expect(paths(r)).toEqual(["orders[1].refs[0]", "orders[3].to"]);
    expect(r.orders.map((o) => o.id)).toEqual(["o-1", "o-3", "o-5"]);
    expect(r.accepted.orders?.map((o) => o.id)).toEqual(["o-1", "o-3", "o-5"]);
  });

  it("is deterministic", () => {
    const t = turn({
      spawn: [{ type: "archivist", name: "Ochre" }],
      orders: [
        order("b", "archivist-2", { refs: ["owl"], dependsOn: ["a"] }),
        order("a", "archivist-1"),
      ],
    });
    expect(validateTurn(t, wbWith(), idx, NOW)).toEqual(validateTurn(t, wbWith(), idx, NOW));
  });
});

// ── validateTurn: crew ──────────────────────────────────────────────────────────────────────────

describe("validateTurn crew", () => {
  it("enforces the alive cap of the crew size", () => {
    const wb = wbWith({ config: makeConfig({ crew: "small" }) });
    // 8 alive; small allows 6. Retiring 3 frees room for exactly one spawn.
    const r = validateTurn(
      turn({
        retire: ["sound-1", "critic-1", "artist-1"],
        spawn: [
          { type: "scribe", name: "Quill" },
          { type: "scribe", name: "Nib" },
        ],
      }),
      wb,
      idx,
      NOW,
    );
    expect(paths(r)).toEqual(["spawn[1]"]);
    expect(r.rejections[0]?.reason).toMatch(/6/);
    expect(r.bots.map((b) => b.name)).toEqual(["Quill"]);
  });

  it("rejects a duplicate name among alive bots, case-insensitively", () => {
    const bots = crew([
      makeBot({ id: "scribe-2", type: "scribe", name: "Old Quill", alive: false }),
    ]);
    const r = validateTurn(
      turn({
        spawn: [
          { type: "artist", name: "the ARTIST" },
          { type: "scribe", name: "Old Quill" },
          { type: "scribe", name: "Nib" },
          { type: "artist", name: " nib " },
        ],
      }),
      wbWith({ bots, config: makeConfig({ crew: "large" }) }),
      idx,
      NOW,
    );
    expect(paths(r)).toEqual(["spawn[0].name", "spawn[3].name"]);
    // The retired scribe-2 keeps its id: the new scribe is scribe-3.
    expect(r.bots.map((b) => [b.id, b.name])).toEqual([
      ["scribe-3", "Old Quill"],
      ["scribe-4", "Nib"],
    ]);
  });

  it("rejects a director spawn, a role outside the studio and an over-long name", () => {
    const r = validateTurn(
      turn({
        spawn: [
          { type: "director" as "archivist", name: "Boss" },
          { type: "planner", name: "Plotz" },
          { type: "artist", name: "x".repeat(33) },
        ],
      }),
      wbWith(),
      idx,
      NOW,
    );
    expect(paths(r)).toEqual(["spawn[0].type", "spawn[1].type", "spawn[2].name"]);
    expect(r.rejections[1]?.reason).toMatch(/not a studio role/);
  });

  it("refuses an order to a bot of a role outside the studio", () => {
    const planner = makeBot({ id: "planner-1", type: "planner" as BotType, name: "Plotz" });
    const r = validateTurn(
      turn({ orders: [order("o-1", "planner-1")] }),
      wbWith({ bots: crew([planner]) }),
      idx,
      NOW,
    );
    expect(r.rejections).toEqual([
      { path: "orders[0].to", reason: expect.stringMatching(/not a studio role/) },
    ]);
  });

  it("retires an idle bot, refuses one with a running order, and an unknown one", () => {
    const wb = wbWith({
      orders: {
        run: makeOrder({ id: "run", botId: "scribe-1", botType: "scribe", state: "running" }),
        q: makeOrder({ id: "q", botId: "artist-1", botType: "artist", state: "queued" }),
        done: makeOrder({ id: "done", botId: "sound-1", botType: "sound", state: "completed" }),
      },
    });
    const r = validateTurn(
      turn({ retire: ["scribe-1", "artist-1", "sound-1", "ghost-1"] }),
      wb,
      idx,
      NOW,
    );
    expect(paths(r)).toEqual(["retire[0]", "retire[1]", "retire[3]"]);
    expect(r.rejections[0]?.reason).toMatch(/running/);
    expect(r.accepted.retire).toEqual(["sound-1"]);
  });

  it("retires a bot whose queued order is canceled in the same turn; orders to it are refused", () => {
    const wb = wbWith({
      orders: { q: makeOrder({ id: "q", botId: "archivist-1", state: "queued" }) },
    });
    const r = validateTurn(
      turn({
        cancel: ["q"],
        retire: ["archivist-1"],
        orders: [order("o-1", "archivist-1", { refs: ["owl"] })],
      }),
      wb,
      idx,
      NOW,
    );
    expect(paths(r)).toEqual(["orders[0].to"]);
    expect(r.accepted.retire).toEqual(["archivist-1"]);
    expect(r.accepted.cancel).toEqual(["q"]);
  });
});

// ── validateTurn: cancel, mute, ask, waive, finish ─────────────────────────────────────────────

describe("validateTurn other items", () => {
  it("cancels only known, non-terminal orders", () => {
    const wb = wbWith({
      orders: {
        q: makeOrder({ id: "q", state: "queued" }),
        done: makeOrder({ id: "done", state: "completed" }),
      },
    });
    const r = validateTurn(turn({ cancel: ["q", "done", "ghost", "q"] }), wb, idx, NOW);
    expect(paths(r)).toEqual(["cancel[1]", "cancel[2]", "cancel[3]"]);
    expect(r.rejections[0]?.reason).toMatch(/completed/);
    expect(r.accepted.cancel).toEqual(["q"]);
  });

  it("mutes only existing targets", () => {
    const wb = wbWith({
      messages: [
        { seq: 1, from: "scribe-1", to: "artist-1", kind: "say", text: "hi", threadId: "t-1" },
      ],
    });
    const r = validateTurn(
      turn({
        spawn: [{ type: "critic", name: "Gremlin" }],
        mute: [
          { thread: "t-1" },
          { thread: "t-9" },
          { bot: "critic-2" },
          { pair: ["scribe-1", "ghost-1"] },
        ],
      }),
      wbWith({ ...wb, config: makeConfig({ crew: "large" }) }),
      idx,
      NOW,
    );
    expect(paths(r)).toEqual(["mute[1].thread", "mute[3].pair[1]"]);
    expect(r.accepted.mute).toEqual([{ thread: "t-1" }, { bot: "critic-2" }]);
  });

  it("refuses a legacy question list (a build asks through a studio round)", () => {
    const ask = {
      questions: [{ id: "q1", text: "Which?", options: ["a", "b"], default: "a" }],
    } as unknown as NonNullable<DirectorTurn["ask"]>;
    const r = validateTurn(turn({ ask }), wbWith(), idx, NOW);
    expect(r.rejections).toEqual([
      { path: "ask.questions", reason: expect.stringMatching(/studio round/) },
    ]);
    expect(r.accepted.ask).toBeUndefined();
  });

  it("refuses a lore waiver and an unknown finding, accepts a non-lore waiver", () => {
    const wb = wbWith({ findings: [finding("f-1", "lore"), finding("f-2", "layout")] });
    const r = validateTurn(
      turn({
        waive: [
          { findingId: "f-1", reason: "fine" },
          { findingId: "f-2", reason: "the maze is the joke" },
          { findingId: "f-9", reason: "?" },
        ],
      }),
      wb,
      idx,
      NOW,
    );
    expect(paths(r)).toEqual(["waive[0]", "waive[2]"]);
    expect(r.rejections[0]?.reason).toMatch(/lore/);
    expect(r.accepted.waive).toEqual([{ findingId: "f-2", reason: "the maze is the joke" }]);
  });

  it("passes finish, say, lookup and the assessment through", () => {
    const t = turn({
      say: "Nearly there.",
      lookup: [{ slug: "owl" }],
      finish: { title: "Moth Hunt", pitch: "Find the moth." },
    });
    const r = validateTurn(t, wbWith(), idx, NOW);
    expect(r.rejections).toEqual([]);
    expect(r.accepted).toEqual(t);
  });
});
