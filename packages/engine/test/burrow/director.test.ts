import type { DirectorTurn, FindingRecord, MakerBotType } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import {
  type BurrowAction,
  botNameOf,
  type DatasetIndex,
  type DatasetLookup,
  type DirectorTurnDeps,
  fallbackTurn,
  type GateId,
  type GateRecord,
  LOOKUP_LIMIT,
  type LookupCard,
  MIN_CLUES,
  type OrderRecord,
  reduce,
  runDirectorTurn,
  type SlotEntry,
  type TurnRecord,
  type Workbench,
} from "../../src/burrow";
import type { CanonV2Report } from "../../src/checks/canon-v2";
import raw from "../fixtures/two-room-mystery.json";
import { FakeClock, makeBot, makeOrder, makeWb, ScriptedDirector } from "./helpers";

const V = 5;
const idx: DatasetIndex = {
  bySlug: new Map<string, unknown>([
    ["owl", {}],
    ["moth-warden", {}],
    ["cat", {}],
  ]),
};

const entry = (value: Record<string, unknown>, locked?: boolean): SlotEntry => ({
  value,
  version: V,
  fieldVersions: {},
  by: "engine",
  ...(locked === undefined ? {} : { locked }),
});

const pass = (gate: GateId, atVersion = V, passed = true): GateRecord => ({
  gate,
  atVersion,
  passed,
});

const cleanCanon = (): CanonV2Report => ({ errors: [], warnings: [] });
const clues = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `clue-${i + 1}` }));
const CAST = [{ id: "cat", role: "player" }, { id: "owl" }, { id: "moth-warden" }];

/** A workbench where every finish gate holds at v5. */
function ready(over: Partial<Workbench> = {}): Workbench {
  return makeWb({
    version: V,
    appliedWrites: V,
    slots: {
      lore: entry({ cards: [{ id: "owl" }] }),
      case: entry({ cast: CAST, clues: clues(MIN_CLUES) }, true),
      board: entry({ rooms: [{ id: "hall" }] }),
      "dialogue/owl": entry({ nodes: [{ id: "owl-1" }] }),
      "dialogue/moth-warden": entry({ nodes: [{ id: "mw-1" }] }),
      blueprint: entry(structuredClone(raw) as Record<string, unknown>),
    },
    canon: { atVersion: V, report: cleanCanon() },
    gates: {
      inspector: pass("inspector"),
      tester: pass("tester"),
      playtest: pass("playtest"),
      critics: pass("critics"),
    },
    ...over,
  });
}

const deps = (runner: DirectorTurnDeps["runner"], over: Partial<DirectorTurnDeps> = {}) => ({
  runner,
  idx,
  worldSummary: "a small world of owls and moths",
  clock: new FakeClock(1000),
  signal: new AbortController().signal,
  ...over,
});

const assess = (note = "ok"): DirectorTurn["assessment"] => ({
  satisfied: false,
  progressing: true,
  looping: false,
  note,
});

const FINISH = { title: "The Moth Lamp", pitch: "Find who dimmed the lamp." };

/** Reduces every action in order (they must all fit the state); returns the final workbench. */
function applyAll(wb: Workbench, actions: readonly BurrowAction[]): Workbench {
  return actions.reduce((w, a) => reduce(w, a).wb, wb);
}

const kinds = (actions: readonly BurrowAction[]) => actions.map((a) => a.t);
const turnOf = (actions: readonly BurrowAction[]) => {
  const a = actions.find((x) => x.t === "director.turn");
  if (a?.t !== "director.turn") throw new Error("no director.turn");
  return a;
};
const ordersOf = (actions: readonly BurrowAction[]): OrderRecord[] =>
  actions.flatMap((a) => (a.t === "order.create" ? [a.order] : []));

const failing = () => new ScriptedDirector([new Error("boom"), new Error("boom again")]);

const stalled = (n: number, appliedWrites: number): TurnRecord[] =>
  Array.from({ length: n }, (_, i) => ({
    n: i + 1,
    seq: i + 1,
    forced: false,
    appliedWritesBefore: appliedWrites,
    rejections: [],
  }));

describe("runDirectorTurn", () => {
  it("turns an accepted turn into director.turn, bot.spawn and order.create, in that order", async () => {
    const turn: DirectorTurn = {
      assessment: assess(),
      say: "Starting with the lore.",
      spawn: [{ type: "archivist", name: "Dusty" }],
      orders: [{ id: "lore-1", to: "archivist-1", task: "Gather the owl lore.", refs: ["owl"] }],
    };
    const d = new ScriptedDirector([turn]);
    const wb = makeWb();
    const actions = await runDirectorTurn(wb, deps(d.run), false);
    expect(kinds(actions)).toEqual(["director.turn", "bot.spawn", "order.create"]);
    expect(turnOf(actions)).toMatchObject({
      turn,
      rejections: [],
      forced: false,
      consumedCustomer: 0,
    });
    expect(ordersOf(actions)[0]).toMatchObject({
      id: "lore-1",
      botId: "archivist-1",
      slot: "lore",
    });
    const after = applyAll(wb, actions);
    expect(after.turns).toHaveLength(1);
    expect(after.orders["lore-1"]?.state).toBe("queued");
    expect(d.summaries[0]?.static).toContain("a small world of owls and moths");
  });

  it("lists rejected items and keeps the rest", async () => {
    const d = new ScriptedDirector([
      {
        assessment: assess(),
        orders: [{ id: "x-1", to: "nobody-1", task: "Do it." }],
      },
    ]);
    const actions = await runDirectorTurn(makeWb(), deps(d.run), false);
    expect(kinds(actions)).toEqual(["director.turn"]);
    expect(turnOf(actions).rejections).toEqual([
      { path: "orders[0].to", reason: "there is no bot nobody-1" },
    ]);
  });

  it("consumedCustomer counts only the messages present when the summary was built", async () => {
    let live = makeWb({ pendingCustomer: ["make it spooky", "add a cat"] });
    const snapshot = live;
    const d = new ScriptedDirector([{ assessment: assess() }]);
    const runner: DirectorTurnDeps["runner"] = (s, signal) => {
      // A message arrives while the turn runs.
      live = reduce(live, { t: "customer.message", text: "no, a dog" }).wb;
      return d.run(s, signal);
    };
    const actions = await runDirectorTurn(snapshot, deps(runner), false);
    expect(turnOf(actions).consumedCustomer).toBe(2);
    expect(d.summaries[0]?.delta).toContain("make it spooky");
    expect(d.summaries[0]?.delta).toContain("add a cat");
    expect(d.summaries[0]?.delta).not.toContain("no, a dog");
    expect(applyAll(live, actions).pendingCustomer).toEqual(["no, a dog"]);
  });

  it("the summary's delta starts after the last turn the Director saw", async () => {
    const d = new ScriptedDirector([{ assessment: assess() }]);
    const wb = makeWb({ seq: 9, turns: stalled(1, 0).map((t) => ({ ...t, seq: 7 })) });
    await runDirectorTurn(wb, deps(d.run), false);
    expect(d.summaries[0]?.delta).toContain("since seq 7");
  });

  it("retries once when the runner throws, then uses the retry's turn", async () => {
    const d = new ScriptedDirector([new Error("overloaded"), { assessment: assess("second try") }]);
    const actions = await runDirectorTurn(makeWb(), deps(d.run), false);
    expect(kinds(actions)).toEqual(["director.turn"]);
    expect(turnOf(actions).turn.assessment.note).toBe("second try");
    expect(d.summaries).toHaveLength(2);
    expect(d.summaries[1]).toEqual(d.summaries[0]);
  });

  it("retries once when the result doesn't match the DirectorTurn schema", async () => {
    const d = new ScriptedDirector([
      { assessment: { satisfied: "yes" } } as unknown as DirectorTurn,
      { assessment: assess("valid now") },
    ]);
    const actions = await runDirectorTurn(makeWb(), deps(d.run), false);
    expect(kinds(actions)).toEqual(["director.turn"]);
    expect(turnOf(actions).turn.assessment.note).toBe("valid now");
  });

  it("fails twice → director.failed + the fallback: hire an archivist and order the lore", async () => {
    const d = failing();
    const wb = makeWb({ pendingCustomer: ["hello"] });
    const actions = await runDirectorTurn(wb, deps(d.run), false);
    expect(kinds(actions)).toEqual([
      "director.failed",
      "director.turn",
      "bot.spawn",
      "order.create",
    ]);
    expect(actions[0]).toEqual({
      t: "director.failed",
      reason: "the Director failed twice: boom; then boom again",
    });
    expect(turnOf(actions)).toMatchObject({ forced: false, consumedCustomer: 0, rejections: [] });
    const spawn = actions[2];
    expect(spawn?.t === "bot.spawn" && spawn.bot).toMatchObject({
      id: "archivist-1",
      type: "archivist",
    });
    expect(ordersOf(actions)[0]).toMatchObject({
      botId: "archivist-1",
      slot: "lore",
      origin: "director",
    });
    const after = applyAll(wb, actions);
    expect(after.pendingCustomer).toEqual(["hello"]); // the fallback saw no customer message
    expect(Object.keys(after.orders)).toEqual(["fb1-lore"]);
  });

  it("an abort rejects and produces no actions (no retry, no fallback)", async () => {
    const ac = new AbortController();
    ac.abort(new Error("canceled by the customer"));
    const d = failing();
    await expect(
      runDirectorTurn(makeWb(), deps(d.run, { signal: ac.signal }), false),
    ).rejects.toThrow("canceled by the customer");
    expect(d.remaining).toBe(2);
  });

  it("finish refused → no build.finish; the finish is dropped and each missing gate is a rejection", async () => {
    const wb = ready({
      canon: undefined,
      gates: { tester: pass("tester"), playtest: pass("playtest"), critics: pass("critics") },
    });
    const d = new ScriptedDirector([{ assessment: assess(), finish: FINISH }]);
    const actions = await runDirectorTurn(wb, deps(d.run), false);
    expect(kinds(actions)).toEqual(["director.turn"]);
    const t = turnOf(actions);
    expect(t.turn.finish).toBeUndefined();
    expect(t.rejections).toEqual([
      { path: "finish", reason: "canon v2 has not run yet" },
      {
        path: "finish",
        reason:
          "the Inspector has not ruled yet; it must run at least once and adjudicate the canon warnings",
      },
    ]);
    expect(applyAll(wb, actions).status).toBe("running");
  });

  it("a valid finish → build.finish last", async () => {
    const wb = ready();
    const d = new ScriptedDirector([{ assessment: assess(), say: "Done!", finish: FINISH }]);
    const actions = await runDirectorTurn(wb, deps(d.run), false);
    expect(kinds(actions)).toEqual(["director.turn", "build.finish"]);
    expect(actions[1]).toEqual({ t: "build.finish", ...FINISH });
    expect(turnOf(actions).turn.finish).toEqual(FINISH);
    expect(applyAll(wb, actions).status).toBe("finished");
  });

  it("gates see the turn's own waivers: waive a blocker and finish in one turn", async () => {
    const blocker: FindingRecord = {
      id: "f-1",
      persona: "speedrunner",
      status: "verified",
      confirmations: 2,
      severity: "blocker",
      category: "difficulty",
      claim: "Too easy.",
      evidence: [{ kind: "step", stepId: "s-1" }],
      fixHint: "Harder.",
      quip: "Yawn.",
    };
    const wb = ready({ findings: [blocker] });
    const d = new ScriptedDirector([
      {
        assessment: assess(),
        waive: [{ findingId: "f-1", reason: "kids play this" }],
        finish: FINISH,
      },
    ]);
    const actions = await runDirectorTurn(wb, deps(d.run), false);
    expect(kinds(actions)).toEqual(["director.turn", "build.finish"]);
  });

  it("a turn that ends the build issues no new bots or orders", async () => {
    const wb = ready();
    const d = new ScriptedDirector([
      {
        assessment: assess(),
        spawn: [{ type: "tuner", name: "Knobs" }],
        orders: [{ id: "tune-1", to: "tuner-1", task: "Tune it." }],
        finish: FINISH,
      },
    ]);
    const actions = await runDirectorTurn(wb, deps(d.run), false);
    expect(kinds(actions)).toEqual(["director.turn", "build.finish"]);
    const t = turnOf(actions);
    expect(t.turn.spawn).toBeUndefined();
    expect(t.turn.orders).toBeUndefined();
    expect(t.rejections.map((r) => r.path)).toEqual(["spawn", "orders"]);
    expect(applyAll(wb, actions).status).toBe("finished");
  });

  it("forced final with an invalid finish → build.fail with a plain reason, never another loop", async () => {
    const wb = ready({ canon: undefined });
    const d = new ScriptedDirector([{ assessment: assess(), finish: FINISH }]);
    const actions = await runDirectorTurn(wb, deps(d.run), true);
    expect(kinds(actions)).toEqual(["director.turn", "build.fail"]);
    expect(turnOf(actions).forced).toBe(true);
    const fail = actions[1];
    expect(fail?.t === "build.fail" && fail.reason).toBe(
      "the forced final turn's finish was refused: canon v2 has not run yet",
    );
    expect(applyAll(wb, actions).status).toBe("failed");
  });

  it("forced final without a finish → build.fail; its orders are not issued", async () => {
    const wb = makeWb({ bots: { "archivist-1": makeBot() } });
    const d = new ScriptedDirector([
      {
        assessment: assess(),
        orders: [{ id: "more-lore", to: "archivist-1", task: "More lore." }],
      },
    ]);
    const actions = await runDirectorTurn(wb, deps(d.run), true);
    expect(kinds(actions)).toEqual(["director.turn", "build.fail"]);
    expect(actions[1]).toEqual({
      t: "build.fail",
      reason: "the forced final turn did not finish the game",
    });
    expect(turnOf(actions).rejections).toEqual([
      { path: "orders", reason: "order more-lore not issued: the build ends with this turn" },
    ]);
    expect(applyAll(wb, actions).status).toBe("failed");
  });

  it("forced final with a valid finish → build.finish", async () => {
    const wb = ready();
    const d = new ScriptedDirector([{ assessment: assess(), finish: FINISH }]);
    const actions = await runDirectorTurn(wb, deps(d.run), true);
    expect(kinds(actions)).toEqual(["director.turn", "build.finish"]);
    expect(turnOf(actions).forced).toBe(true);
    expect(applyAll(wb, actions).status).toBe("finished");
  });

  it("Director failure on a forced turn → the forced-final path (a deterministic finish attempt)", async () => {
    const ok = await runDirectorTurn(ready(), deps(failing().run), true);
    expect(kinds(ok)).toEqual(["director.failed", "director.turn", "build.finish"]);
    expect(ok[2]).toEqual({
      t: "build.finish",


    });
    const bad = await runDirectorTurn(makeWb(), deps(failing().run), true);
    expect(kinds(bad)).toEqual(["director.failed", "director.turn", "build.fail"]);
    expect(turnOf(bad).forced).toBe(true);
  });

  it("Director failure when budgets say forceFinal (stall 3) → the forced-final path", async () => {
    const wb = makeWb({ turns: stalled(3, 0), seq: 3 });
    const actions = await runDirectorTurn(wb, deps(failing().run), false);
    expect(kinds(actions)).toEqual(["director.failed", "director.turn", "build.fail"]);
    expect(turnOf(actions).forced).toBe(true);
    expect(applyAll(wb, actions).status).toBe("failed");
  });

  it("is deterministic with the scripted Director", async () => {
    const script = (): (DirectorTurn | Error)[] => [
      new Error("flaky"),
      {
        assessment: assess(),
        spawn: [
          { type: "archivist", name: "Dusty" },
          { type: "planner", name: "Plot" },
        ],
        orders: [
          { id: "lore-1", to: "archivist-1", task: "Lore.", refs: ["owl"] },
          { id: "case-1", to: "planner-1", task: "Case.", dependsOn: ["lore-1"] },
        ],
      },
    ];
    const wb = makeWb({ pendingCustomer: ["hi"] });
    const a = await runDirectorTurn(
      structuredClone(wb),
      deps(new ScriptedDirector(script()).run),
      false,
    );
    const b = await runDirectorTurn(
      structuredClone(wb),
      deps(new ScriptedDirector(script()).run),
      false,
    );
    expect(a).toEqual(b);
    expect(kinds(a)).toEqual([
      "director.turn",
      "bot.spawn",
      "bot.spawn",
      "order.create",
      "order.create",
    ]);
    const f1 = await runDirectorTurn(structuredClone(wb), deps(failing().run), false);
    const f2 = await runDirectorTurn(structuredClone(wb), deps(failing().run), false);
    expect(f1).toEqual(f2);
  });
});

describe("fallbackTurn", () => {
  const live = (id: string, slot: string, botType: OrderRecord["botType"]) =>
    makeOrder({ id, slot, botType, botId: `${botType}-1`, state: "running" });

  /** Runs the fallback through the same validation and returns the order slots it issues. */
  async function fallbackSlots(
    wb: Workbench,
  ): Promise<{ slots: (string | null)[]; actions: BurrowAction[] }> {
    const actions = await runDirectorTurn(wb, deps(failing().run), false);
    expect(turnOf(actions).rejections.filter((r) => r.path !== "finish")).toEqual([]);
    applyAll(wb, actions); // every action fits the state
    return { slots: ordersOf(actions).map((o) => o.slot), actions };
  }

  it("progresses through the playbook on successive states", async () => {
    const lore = { lore: entry({ cards: [{ id: "owl" }] }) };
    const unlocked = { ...lore, case: entry({ cast: CAST, clues: clues(3) }), board: entry({}) };
    const locked = { ...unlocked, case: entry({ cast: CAST, clues: clues(3) }, true) };
    const talked = {
      ...locked,
      "dialogue/owl": entry({ nodes: [{ id: "n" }] }),
      "dialogue/moth-warden": entry({ nodes: [{ id: "n" }] }),
    };
    const built = { ...talked, blueprint: entry(structuredClone(raw) as Record<string, unknown>) };

    // 1. lore
    expect((await fallbackSlots(makeWb())).slots).toEqual(["lore"]);
    // 2. plan: case + board, on a planner hired for it
    const plan = await fallbackSlots(makeWb({ slots: lore }));
    expect(plan.slots).toEqual(["case", "board"]);
    expect(kinds(plan.actions)).toContain("bot.spawn");
    // only the missing one
    expect((await fallbackSlots(makeWb({ slots: { ...lore, case: entry({}) } }))).slots).toEqual([
      "board",
    ]);
    // 3. the engine locks the case: wait
    expect((await fallbackSlots(makeWb({ slots: unlocked }))).slots).toEqual([]);
    // 4. scribes: one per non-player cast member still without dialogue
    expect((await fallbackSlots(makeWb({ slots: locked }))).slots).toEqual([
      "dialogue/owl",
      "dialogue/moth-warden",
    ]);
    expect(
      (await fallbackSlots(makeWb({ slots: { ...locked, "dialogue/owl": entry({ nodes: [] }) } })))
        .slots,
    ).toEqual(["dialogue/moth-warden"]);
    // 5. artist only when the case file asks for art
    const wantsArt = {
      ...talked,
      case: entry({ cast: CAST, clues: clues(3), art: [{ id: "lamp" }] }, true),
    };
    expect((await fallbackSlots(makeWb({ slots: wantsArt }))).slots).toEqual(["art/lamp"]);
    // 6. tinker (no art asked for: the artist is skipped)
    expect((await fallbackSlots(makeWb({ slots: talked }))).slots).toEqual(["blueprint"]);
    // 7. inspector
    expect((await fallbackSlots(makeWb({ version: V, slots: built }))).slots).toEqual(["report"]);
    // 8. finish attempt (refused here: the gates don't hold)
    const ruled = makeWb({
      version: V,
      slots: built,
      gates: { inspector: pass("inspector", V, false) },
    });
    const fin = await fallbackSlots(ruled);
    expect(fin.slots).toEqual([]);
    expect(turnOf(fin.actions).rejections.length).toBeGreaterThan(0);
    expect(kinds(fin.actions)).not.toContain("build.finish");
    // … and accepted when they do
    const done = await runDirectorTurn(ready(), deps(failing().run), false);
    expect(kinds(done)).toEqual(["director.failed", "director.turn", "build.finish"]);
  });

  it("waits while the step's slot is already being written", () => {
    const wb = makeWb({
      bots: { "archivist-1": makeBot() },
      orders: { "lore-1": live("lore-1", "lore", "archivist") },
    });
    const t = fallbackTurn(wb);
    expect(t.orders).toBeUndefined();
    expect(t.spawn).toBeUndefined();
    expect(t.assessment.note).toContain("lore");
  });

  it("reuses a live bot of the type and hires none", () => {
    const wb = makeWb({ bots: { "archivist-2": makeBot({ id: "archivist-2", name: "Dusty" }) } });
    const t = fallbackTurn(wb);
    expect(t.spawn).toBeUndefined();
    expect(t.orders).toEqual([
      expect.objectContaining({ id: "fb1-lore", to: "archivist-2", slot: "lore" }),
    ]);
  });

  it("predicts the hired bot's id and keeps its name unique", async () => {
    const wb = makeWb({
      bots: {
        "archivist-1": makeBot({ alive: false }),
        "planner-1": makeBot({ id: "planner-1", type: "planner", name: "Archivist" }),
      },
    });
    const t = fallbackTurn(wb);
    expect(t.spawn).toEqual([{ type: "archivist", name: "Archivist 2" }]);
    expect(t.orders?.[0]?.to).toBe("archivist-2");
    const actions = await runDirectorTurn(wb, deps(failing().run), false);
    expect(turnOf(actions).rejections).toEqual([]);
    expect(ordersOf(actions)[0]?.botId).toBe("archivist-2");
  });

  it("gives a lead's order a style note", async () => {
    const wb = makeWb({ bots: { "archivist-1": makeBot({ lead: true }) } });
    expect(fallbackTurn(wb).orders?.[0]?.styleNote).toBeTruthy();
    const actions = await runDirectorTurn(wb, deps(failing().run), false);
    expect(turnOf(actions).rejections).toEqual([]);
  });

  it("is pure and deterministic", () => {
    const wb = makeWb({ slots: { lore: entry({ cards: [{ id: "owl" }] }) } });
    const before = structuredClone(wb);
    expect(fallbackTurn(wb)).toEqual(fallbackTurn(structuredClone(wb)));
    expect(wb).toEqual(before);
  });
});

describe("Director lookups (WO11.B4-1)", () => {
  const CARDS: LookupCard[] = [
    { slug: "owl", name: "Owl", type: "character", summary: "The night watch of the wood." },
    { slug: "moth-warden", name: "Moth Warden", type: "character" },
    { slug: "cat", name: "Cat", type: "character" },
  ];
  const fakeLookup = () => {
    const calls: string[] = [];
    const lookup: DatasetLookup = {
      bySlug: (slug) => {
        calls.push(`slug:${slug}`);
        return CARDS.find((c) => c.slug === slug);
      },
      search: (query, limit) => {
        calls.push(`query:${query}:${limit}`);
        return query.includes("night") ? CARDS : [];
      },
    };
    return { lookup, calls };
  };
  const messagesOf = (actions: readonly BurrowAction[]) =>
    actions.flatMap((a) => (a.t === "message" ? [a.msg] : []));

  it("answers a slug lookup and a query lookup with engine results to the Director", async () => {
    const { lookup, calls } = fakeLookup();
    const d = new ScriptedDirector([
      {
        assessment: assess(),
        lookup: [{ slug: "owl" }, { query: "who keeps the night watch" }, { slug: "fox" }],
      },
    ]);
    const wb = makeWb();
    const actions = await runDirectorTurn(wb, deps(d.run, { lookup }), false);
    expect(kinds(actions)).toEqual(["director.turn", "message", "message", "message"]);
    expect(messagesOf(actions)).toEqual([
      {
        from: "engine",
        to: "director",
        kind: "result",
        text: "lookup owl: Owl (character) — The night watch of the wood.",
      },
      {
        from: "engine",
        to: "director",
        kind: "result",
        text: 'lookup "who keeps the night watch": owl (character), moth-warden (character), cat (character)',
      },
      {
        from: "engine",
        to: "director",
        kind: "result",
        text: "lookup fox: no such card in the dataset",
      },
    ]);
    expect(calls).toEqual([
      "slug:owl",
      `query:who keeps the night watch:${LOOKUP_LIMIT}`,
      "slug:fox",
    ]);
    // The answers land after the turn, so the next summary's delta carries them; nothing runs, nothing costs.
    const after = applyAll(wb, actions);
    expect(Object.keys(after.orders)).toHaveLength(0);
    expect(after.costUsd).toBe(0);
    const d2 = new ScriptedDirector([{ assessment: assess() }]);
    await runDirectorTurn(after, deps(d2.run), false);
    expect(d2.summaries[0]?.delta).toContain(
      "engine → director result: lookup owl: Owl (character)",
    );
    expect(d2.summaries[0]?.delta).toContain('lookup "who keeps the night watch": owl (character)');
  });

  it("addresses the live Director bot and caps a query at LOOKUP_LIMIT cards", async () => {
    const many: LookupCard[] = Array.from({ length: 9 }, (_, i) => ({
      slug: `c-${i}`,
      name: `C ${i}`,
      type: "object",
    }));
    const lookup: DatasetLookup = { bySlug: () => undefined, search: () => many };
    const d = new ScriptedDirector([{ assessment: assess(), lookup: [{ query: "c" }] }]);
    const wb = makeWb({ bots: { "director-1": makeBot({ id: "director-1", type: "director" }) } });
    const [msg] = messagesOf(await runDirectorTurn(wb, deps(d.run, { lookup }), false));
    expect(msg?.to).toBe("director-1");
    expect(msg?.text).toBe(
      'lookup "c": c-0 (object), c-1 (object), c-2 (object), c-3 (object), c-4 (object)',
    );
  });

  it("answers nothing without a DatasetLookup or on a turn that ends the build", async () => {
    const plain = new ScriptedDirector([{ assessment: assess(), lookup: [{ slug: "owl" }] }]);
    expect(kinds(await runDirectorTurn(makeWb(), deps(plain.run), false))).toEqual([
      "director.turn",
    ]);
    const { lookup, calls } = fakeLookup();
    const d = new ScriptedDirector([
      { assessment: assess(), lookup: [{ slug: "owl" }], finish: FINISH },
    ]);
    const actions = await runDirectorTurn(ready(), deps(d.run, { lookup }), false);
    expect(kinds(actions)).toEqual(["director.turn", "build.finish"]);
    expect(calls).toEqual([]);
  });
});

describe("botNameOf", () => {
  it("keeps the fallback names of the current roles", () => {
    expect(botNameOf("archivist")).toBe("Archivist");
    expect(botNameOf("inspector")).toBe("Inspector");
  });

  it("falls back to the title-cased type for a role with no name yet", () => {
    expect(botNameOf("coder" as MakerBotType)).toBe("Coder");
    expect(botNameOf("level-designer" as MakerBotType)).toBe("Level Designer");
    expect(botNameOf("toString" as MakerBotType)).toBe("ToString");
  });
});
