import type { DirectorTurn, FindingRecord, MakerBotType, OrderSpec } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import {
  type BotRecord,
  type DatasetIndex,
  isKnownRole,
  MAX_ORDERS,
  NEEDS,
  PRECONDITIONS,
  preconditionOf,
  READ_SLOTS,
  type SlotEntry,
  UnknownRoleError,
  validateTurn,
  type Workbench,
  WRITE_SLOTS,
} from "../../src/burrow";
import { makeBot, makeConfig, makeOrder, makeWb } from "./helpers";

const NOW = 1_000;

const entry = (value: Record<string, unknown> = {}, locked?: boolean): SlotEntry => ({
  value,
  version: 1,
  fieldVersions: {},
  by: "engine",
  ...(locked === undefined ? {} : { locked }),
});

const CAST = [{ id: "cat", role: "player" }, { id: "moth-warden" }, { id: "owl" }];

/** Every content slot filled; the case is locked. */
const fullSlots = (): Record<string, SlotEntry> => ({
  lore: entry({ cards: [{ id: "moth-warden" }] }),
  case: entry({ cast: CAST }, true),
  board: entry({ rooms: [] }),
  "dialogue/moth-warden": entry({ lines: [] }),
  "dialogue/owl": entry({ lines: [] }),
  blueprint: entry({ ok: true }),
});

const TYPES = [
  "archivist",
  "planner",
  "scribe",
  "artist",
  "tinker",
  "tuner",
  "inspector",
  "critic",
] as const;

/** One live bot of each maker type, id `<type>-1`. */
const crew = (extra: BotRecord[] = []): Record<string, BotRecord> =>
  Object.fromEntries(
    [...TYPES.map((type) => makeBot({ type, name: `The ${type}` })), ...extra].map((b) => [
      b.id,
      b,
    ]),
  );

const wbWith = (over: Partial<Workbench> = {}): Workbench =>
  makeWb({ slots: fullSlots(), bots: crew(), ...over });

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

// ── PRECONDITIONS ──────────────────────────────────────────────────────────────────────────────

describe("PRECONDITIONS", () => {
  const s = order("o-1", "x-1");

  it("archivist: none", () => {
    expect(preconditionOf("archivist")(s, makeWb(), "lore")).toBeNull();
  });

  it("planner: a lore slot with at least one card", () => {
    expect(preconditionOf("planner")(s, makeWb(), "case")).toMatch(/lore/);
    expect(
      preconditionOf("planner")(s, makeWb({ slots: { lore: entry({ cards: [] }) } }), "case"),
    ).toMatch(/lore/);
    expect(preconditionOf("planner")(s, wbWith(), "case")).toBeNull();
  });

  it("scribe: a locked case whose cast has the slug", () => {
    expect(preconditionOf("scribe")(s, makeWb(), "dialogue/owl")).toMatch(/case/);
    const unlocked = makeWb({ slots: { case: entry({ cast: CAST }) } });
    expect(preconditionOf("scribe")(s, unlocked, "dialogue/owl")).toMatch(/locked/);
    expect(preconditionOf("scribe")(s, wbWith(), "dialogue/stranger")).toMatch(/cast/);
    expect(preconditionOf("scribe")(s, wbWith(), "dialogue/owl")).toBeNull();
  });

  it("artist: a case", () => {
    expect(preconditionOf("artist")(s, makeWb(), "art/owl")).toMatch(/case/);
    expect(preconditionOf("artist")(s, wbWith(), "art/owl")).toBeNull();
  });

  it("tinker: case, board and dialogue for every non-player cast member", () => {
    expect(preconditionOf("tinker")(s, makeWb(), "blueprint")).toMatch(/case/);
    const noBoard = fullSlots();
    delete noBoard.board;
    expect(preconditionOf("tinker")(s, makeWb({ slots: noBoard }), "blueprint")).toMatch(/board/);
    const noOwl = fullSlots();
    delete noOwl["dialogue/owl"];
    expect(preconditionOf("tinker")(s, makeWb({ slots: noOwl }), "blueprint")).toMatch(
      /dialogue\/owl/,
    );
    // The player character (cat) needs no dialogue.
    expect(preconditionOf("tinker")(s, wbWith(), "blueprint")).toBeNull();
  });

  it("tuner: a blueprint", () => {
    expect(preconditionOf("tuner")(s, makeWb(), "tuning")).toMatch(/blueprint/);
    expect(preconditionOf("tuner")(s, wbWith(), "tuning")).toBeNull();
  });

  it("inspector: at least one content slot", () => {
    expect(preconditionOf("inspector")(s, makeWb(), "report")).toMatch(/content/);
    expect(
      preconditionOf("inspector")(s, makeWb({ slots: { report: entry() } }), "report"),
    ).toMatch(/content/);
    expect(
      preconditionOf("inspector")(s, makeWb({ slots: { lore: entry({ cards: [] }) } }), "report"),
    ).toBeNull();
  });

  it("critic: a blueprint", () => {
    expect(preconditionOf("critic")(s, makeWb(), null)).toMatch(/blueprint/);
    expect(preconditionOf("critic")(s, wbWith(), null)).toBeNull();
  });
});

// ── validateTurn: orders ────────────────────────────────────────────────────────────────────────

describe("validateTurn orders", () => {
  it("turns an accepted order into a queued OrderRecord", () => {
    const wb = wbWith({ seq: 7 });
    const r = validateTurn(
      turn({ orders: [order("o-1", "scribe-1", { refs: ["owl"], priority: 3 })] }),
      wb,
      idx,
      NOW,
    );
    expect(r.rejections).toEqual([]);
    expect(r.orders).toEqual([
      {
        id: "o-1",
        spec: order("o-1", "scribe-1", { refs: ["owl"], priority: 3 }),
        botId: "scribe-1",
        botType: "scribe",
        origin: "director",
        slot: "dialogue/owl",
        reads: ["lore", "case", "board"],
        state: "queued",
        attempt: 0,
        createdSeq: 8,
        queuedAt: NOW,
        costUsd: 0,
        prefixKey: "scribe",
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
          order("o-2", "inspector-1"),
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
          order("a", "inspector-1", { dependsOn: ["b"] }),
          order("b", "inspector-1", { dependsOn: ["a"] }),
          order("c", "inspector-1", { dependsOn: ["c"] }),
          order("d", "inspector-1"),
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
          order("a", "inspector-1", { dependsOn: ["b"] }),
          order("b", "inspector-1", { dependsOn: ["a"] }),
          order("c", "inspector-1", { dependsOn: ["a"] }),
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
          order("late", "inspector-1", { dependsOn: ["early", "old"] }),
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
      turn({ orders: [order("o-1", "inspector-1", { dependsOn: ["ghost"] })] }),
      wbWith(),
      idx,
      NOW,
    );
    expect(r.rejections).toEqual([
      { path: "orders[0].dependsOn[0]", reason: expect.stringMatching(/ghost/) },
    ]);
  });

  it("rejects an order to a dead or unknown bot", () => {
    const bots = crew([makeBot({ id: "scribe-2", type: "scribe", name: "Gone", alive: false })]);
    const r = validateTurn(
      turn({
        orders: [order("o-1", "scribe-2", { refs: ["owl"] }), order("o-2", "nobody-1")],
      }),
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
          { type: "scribe", name: "Quill" },
          { type: "scribe", name: "Nib" },
        ],
        orders: [
          order("o-1", "scribe-2", { refs: ["owl"] }),
          order("o-2", "scribe-3", { refs: ["moth-warden"] }),
        ],
      }),
      wbWith(),
      idx,
      NOW,
    );
    expect(r.rejections).toEqual([]);
    expect(r.bots.map((b) => [b.id, b.name, b.variant])).toEqual([
      ["scribe-2", "Quill", 1],
      ["scribe-3", "Nib", 2],
    ]);
    expect(r.orders.map((o) => [o.botId, o.slot])).toEqual([
      ["scribe-2", "dialogue/owl"],
      ["scribe-3", "dialogue/moth-warden"],
    ]);
  });

  it("requires a styleNote on a lead's first order only", () => {
    const lead = makeBot({ id: "artist-2", type: "artist", name: "Ochre", lead: true });
    const seasoned = makeBot({
      id: "artist-3",
      type: "artist",
      name: "Umber",
      lead: true,
      ordersIssued: 2,
    });
    const r = validateTurn(
      turn({
        spawn: [{ type: "scribe", name: "Quill", lead: true }],
        orders: [
          order("o-1", "artist-2", { refs: ["owl"] }),
          order("o-2", "artist-2", { refs: ["moth-warden"], styleNote: "ink and wash" }),
          order("o-3", "artist-3", { refs: ["bell-tower"] }),
          order("o-4", "scribe-2", { refs: ["owl"] }),
        ],
      }),
      wbWith({ bots: crew([lead, seasoned]) }),
      idx,
      NOW,
    );
    expect(paths(r)).toEqual(["orders[0].styleNote", "orders[3].styleNote"]);
    expect(r.orders.map((o) => o.id)).toEqual(["o-2", "o-3"]);
  });

  it("rejects the order past the build's limit", () => {
    const orders = Object.fromEntries(
      Array.from({ length: MAX_ORDERS - 1 }, (_, i) => [
        `x-${i}`,
        makeOrder({ id: `x-${i}`, state: "completed" }),
      ]),
    );
    const r = validateTurn(
      turn({ orders: [order("o-last", "archivist-1"), order("o-over", "inspector-1")] }),
      wbWith({ orders }),
      idx,
      NOW,
    );
    expect(r.orders.map((o) => o.id)).toEqual(["o-last"]);
    expect(r.rejections).toEqual([
      { path: "orders[1]", reason: expect.stringContaining(String(MAX_ORDERS)) },
    ]);
  });

  it("a continue at the order limit lets the next order through, up to the next step", () => {
    const existing = Object.fromEntries(
      Array.from({ length: MAX_ORDERS }, (_, i) => [
        `x-${i}`,
        makeOrder({ id: `x-${i}`, state: "completed" }),
      ]),
    );
    const continued = {
      seq: 1,
      from: "engine" as const,
      to: "director",
      kind: "heads-up" as const,
      text: `Budget limit orders: ${MAX_ORDERS + 50}. The player continued the build.`,
    };
    const blocked = validateTurn(
      turn({ orders: [order("o-next", "archivist-1")] }),
      wbWith({ orders: existing }),
      idx,
      NOW,
    );
    expect(blocked.orders).toEqual([]);

    const r = validateTurn(
      turn({ orders: [order("o-next", "archivist-1")] }),
      wbWith({ orders: existing, messages: [continued] }),
      idx,
      NOW,
    );
    expect(r.rejections).toEqual([]);
    expect(r.orders.map((o) => o.id)).toEqual(["o-next"]);

    const atStep = Object.fromEntries(
      Array.from({ length: MAX_ORDERS + 50 }, (_, i) => [
        `x-${i}`,
        makeOrder({ id: `x-${i}`, state: "completed" }),
      ]),
    );
    const over = validateTurn(
      turn({ orders: [order("o-over", "archivist-1")] }),
      wbWith({ orders: atStep, messages: [continued] }),
      idx,
      NOW,
    );
    expect(over.orders).toEqual([]);
    expect(over.rejections).toEqual([
      { path: "orders[0]", reason: expect.stringContaining(String(MAX_ORDERS + 50)) },
    ]);
  });

  it("rejects a slot hint the engine can't agree with", () => {
    const r = validateTurn(
      turn({ orders: [order("o-1", "tuner-1", { slot: "blueprint" })] }),
      wbWith(),
      idx,
      NOW,
    );
    expect(paths(r)).toEqual(["orders[0].slot"]);
  });

  it("rejects an unmet precondition", () => {
    const r = validateTurn(
      turn({ orders: [order("o-1", "planner-1")] }),
      wbWith({ slots: {} }),
      idx,
      NOW,
    );
    expect(r.rejections).toEqual([{ path: "orders[0]", reason: expect.stringMatching(/lore/) }]);
  });

  it("lets a dependency that will write the missing slot satisfy a precondition", () => {
    const wb = wbWith({
      slots: {},
      orders: { lore1: makeOrder({ id: "lore1", state: "queued" }) },
    });
    const r = validateTurn(
      turn({
        orders: [
          // Transitively: tinker ← scribe ← planner ← existing archivist order.
          order("plan", "planner-1", { dependsOn: ["lore1"] }),
          order("board", "planner-1", { slot: "board", dependsOn: ["lore1"] }),
          order("owl", "scribe-1", { refs: ["owl"], dependsOn: ["plan"] }),
          order("build", "tinker-1", { dependsOn: ["owl", "board"] }),
          order("tune", "tuner-1", { dependsOn: ["build"] }),
        ],
      }),
      wb,
      idx,
      NOW,
    );
    expect(r.rejections).toEqual([]);
    expect(r.orders.map((o) => o.id)).toEqual(["plan", "board", "owl", "build", "tune"]);
  });

  it("refuses dead dependencies, doesn't count completed ones, and cascades to dependents", () => {
    const wb = wbWith({
      slots: {},
      orders: {
        lore1: makeOrder({ id: "lore1", state: "failed" }),
        lore2: makeOrder({ id: "lore2", state: "completed" }),
      },
    });
    const r = validateTurn(
      turn({
        orders: [
          // lore2 completed without leaving lore cards: it can't produce them any more.
          order("plan", "planner-1", { dependsOn: ["lore2"] }),
          order("plan2", "planner-1", { slot: "board", dependsOn: ["lore1"] }),
          order("owl", "scribe-1", { refs: ["owl"], dependsOn: ["plan"] }),
          order("solo", "archivist-1"),
        ],
      }),
      wb,
      idx,
      NOW,
    );
    expect(r.rejections).toEqual([
      { path: "orders[0]", reason: expect.stringMatching(/lore/) },
      { path: "orders[1].dependsOn[0]", reason: expect.stringMatching(/failed/) },
      { path: "orders[2].dependsOn[0]", reason: expect.stringMatching(/plan/) },
    ]);
    expect(r.orders.map((o) => o.id)).toEqual(["solo"]);
  });

  it("accepts good orders around bad ones", () => {
    const r = validateTurn(
      turn({
        orders: [
          order("o-1", "archivist-1", { refs: ["owl"] }),
          order("o-2", "archivist-1", { refs: ["nope"] }),
          order("o-3", "scribe-1", { refs: ["owl"] }),
          order("o-4", "ghost-1"),
          order("o-5", "critic-1"),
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
      spawn: [{ type: "artist", name: "Ochre" }],
      orders: [
        order("b", "artist-2", { refs: ["owl"], dependsOn: ["a"] }),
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
        retire: ["tuner-1", "critic-1", "artist-1"],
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
      wbWith({ bots }),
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

  it("rejects a director spawn and an over-long name", () => {
    const r = validateTurn(
      turn({
        spawn: [
          { type: "director" as "archivist", name: "Boss" },
          { type: "artist", name: "x".repeat(33) },
        ],
      }),
      wbWith(),
      idx,
      NOW,
    );
    expect(paths(r)).toEqual(["spawn[0].type", "spawn[1].name"]);
  });

  it("retires an idle bot, refuses one with a running order, and an unknown one", () => {
    const wb = wbWith({
      orders: {
        run: makeOrder({ id: "run", botId: "scribe-1", botType: "scribe", state: "running" }),
        q: makeOrder({ id: "q", botId: "artist-1", botType: "artist", state: "queued" }),
        done: makeOrder({ id: "done", botId: "tuner-1", botType: "tuner", state: "completed" }),
      },
    });
    const r = validateTurn(
      turn({ retire: ["scribe-1", "artist-1", "tuner-1", "ghost-1"] }),
      wb,
      idx,
      NOW,
    );
    expect(paths(r)).toEqual(["retire[0]", "retire[1]", "retire[3]"]);
    expect(r.rejections[0]?.reason).toMatch(/running/);
    expect(r.accepted.retire).toEqual(["tuner-1"]);
  });

  it("retires a bot whose queued order is canceled in the same turn; orders to it are refused", () => {
    const wb = wbWith({
      orders: { q: makeOrder({ id: "q", botId: "artist-1", botType: "artist", state: "queued" }) },
    });
    const r = validateTurn(
      turn({
        cancel: ["q"],
        retire: ["artist-1"],
        orders: [order("o-1", "artist-1", { refs: ["owl"] })],
      }),
      wb,
      idx,
      NOW,
    );
    expect(paths(r)).toEqual(["orders[0].to"]);
    expect(r.accepted.retire).toEqual(["artist-1"]);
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
      wb,
      idx,
      NOW,
    );
    expect(paths(r)).toEqual(["mute[1].thread", "mute[3].pair[1]"]);
    expect(r.accepted.mute).toEqual([{ thread: "t-1" }, { bot: "critic-2" }]);
  });

  const ask = {
    questions: [{ id: "q1", text: "Which?", options: ["a", "b"], default: "a" }],
  } as unknown as NonNullable<DirectorTurn["ask"]>;

  it("allows the second question card and refuses the third", () => {
    const second = validateTurn(
      turn({ ask }),
      wbWith({ questionCards: { used: 1, open: false } }),
      idx,
      NOW,
    );
    expect(second.rejections).toEqual([]);
    expect(second.accepted.ask).toEqual(ask);
    const third = validateTurn(
      turn({ ask }),
      wbWith({ questionCards: { used: 2, open: false } }),
      idx,
      NOW,
    );
    expect(third.rejections).toEqual([{ path: "ask", reason: expect.stringMatching(/2/) }]);
    expect(third.accepted.ask).toBeUndefined();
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

// ── roles with no table entry yet ───────────────────────────────────────────────────────────────

describe("a role the engine has no entry for yet", () => {
  const coder = "coder" as MakerBotType;
  const withCoder = () =>
    wbWith({ bots: crew([makeBot({ id: "coder-1", type: coder, name: "The coder" })]) });

  it("rejects an order to such a bot: role not available yet", () => {
    const r = validateTurn(
      turn({ orders: [order("o-1", "coder-1"), order("o-2", "archivist-1")] }),
      withCoder(),
      idx,
      NOW,
    );
    expect(r.rejections).toEqual([
      { path: "orders[0].to", reason: expect.stringMatching(/role not available yet/) },
    ]);
    expect(r.orders.map((o) => o.id)).toEqual(["o-2"]);
  });

  it("rejects spawning one", () => {
    const r = validateTurn(turn({ spawn: [{ type: coder, name: "Cody" }] }), wbWith(), idx, NOW);
    expect(r.rejections).toEqual([
      { path: "spawn[0].type", reason: expect.stringMatching(/role not available yet/) },
    ]);
    expect(r.bots).toEqual([]);
  });

  it("the four role tables have identical key sets, so isKnownRole can't pass a half-wired role", () => {
    const keys = (o: object) => Object.keys(o).sort();
    expect(keys(NEEDS)).toEqual(keys(WRITE_SLOTS));
    expect(keys(READ_SLOTS)).toEqual(keys(WRITE_SLOTS));
    expect(keys(PRECONDITIONS)).toEqual(keys(WRITE_SLOTS));
    for (const t of keys(WRITE_SLOTS)) expect(isKnownRole(t)).toBe(true);
    expect(isKnownRole("coder")).toBe(false);
  });

  it("preconditionOf refuses it with a typed error; PRECONDITIONS has no entry", () => {
    expect(() => preconditionOf(coder)).toThrow(UnknownRoleError);
    expect(Object.hasOwn(PRECONDITIONS, coder)).toBe(false);
  });
});
