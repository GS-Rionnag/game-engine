import type { EngineEvent } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import {
  type BurrowAction,
  type BurrowState,
  burrowReducer,
  initialBurrowState,
} from "../src/renderer/burrow/model/burrow-state";
import {
  chatMessages,
  costView,
  criticsView,
  crowdBots,
  crowdStrip,
  directorView,
  drawerOpened,
  needsYouCount,
  notesAfter,
  openQuestion,
  pauseView,
  peekFor,
  phaseOrders,
} from "../src/renderer/burrow/model/selectors";

/* ---------- scripted events ---------- */

let seq = 0;
const AT = "2026-12-06T00:00:00.000Z";
/** An engine event with the next seq (or an explicit one). */
function ev(partial: Record<string, unknown>, at?: number): EngineEvent {
  return { buildId: "b1", at: AT, seq: at ?? seq++, ...partial } as EngineEvent;
}
const run = (
  events: readonly (EngineEvent | BurrowAction)[],
  from: BurrowState = initialBurrowState,
) => events.reduce(burrowReducer, from);

const spawn = (botId: string, botType: string, name: string, extra: Record<string, unknown> = {}) =>
  ev({ type: "bot.spawned", botId, botType, name, variant: 0, ...extra });
const queued = (orderId: string, botId: string, extra: Record<string, unknown> = {}) =>
  ev({ type: "order.queued", orderId, botId, ...extra });
const progress = (orderId: string, fieldPath: string, textDelta: string) =>
  ev({ type: "order.progress", orderId, fieldPath, textDelta });

const QUESTIONS = [
  { id: "tone", text: "Which tone?", options: ["cosy", "eerie"], default: "cosy" },
  { id: "len", text: "How long?", options: ["short", "long"], default: "short" },
  { id: "who", text: "Who dunnit?", options: ["a", "b"], default: "a" },
];
const FINDING = {
  id: "f-1",
  severity: "major",
  category: "dialogue",
  claim: "The butler repeats himself.",
  evidence: [{ kind: "line", lineId: "l-1" }],
  fixHint: "Vary the lines.",
  quip: "Again?! Truly?",
  persona: "completionist",
  status: "verified",
  confirmations: 1,
};

/* A mini build, built up in checkpoints so each test starts from a known state. */
function cp1(): EngineEvent[] {
  return [


    spawn("planner-1", "planner", "Quill Thorneby"),

    ev({ type: "director.said", text: "Hello! Let's build." }),
    ev({
      type: "message.sent",
      from: "director",
      to: "archivist-1",
      kind: "task",
      text: "Fetch the lore",
      orderId: "o-lore",
    }),
    queued("o-lore", "archivist-1", { slot: "lore" }),
    queued("o-case", "planner-1", { slot: "case", waitReason: "dependency" }),

  ];
}
function cp2(): EngineEvent[] {
  return [
    ev({ type: "order.admitted", orderId: "o-lore" }),
    ev({ type: "order.started", orderId: "o-lore", attempt: 1 }),


    progress("o-lore", "summary", "A tale"),

  ];
}

/** Checkpoint 1 then 2, reduced in order (the events are minted in call order, so seqs increase). */
function s2(): BurrowState {
  const s = run(cp1());
  return run(cp2(), s);
}

describe("burrow reducer: the mini build", () => {
  it("starts empty and idle", () => {
    expect(initialBurrowState.buildId).toBeNull();
    expect(crowdBots(initialBurrowState)).toEqual([]);
    expect(crowdStrip(initialBurrowState).segments).toEqual([]);
    expect(chatMessages(initialBurrowState)).toEqual([]);
    expect(openQuestion(initialBurrowState)).toBeNull();
    expect(drawerOpened(initialBurrowState)).toBeUndefined();
    expect(pauseView(initialBurrowState)).toBeNull();
  });

  it("spawns three bots; queued orders show their wait reasons", () => {
    const s = run(cp1());
    const bots = crowdBots(s);
    expect(bots.map((b) => [b.id, b.type, b.name, b.variant, b.lead])).toEqual([

      ["planner-1", "planner", "Quill Thorneby", 0, false],

    ]);
    expect(bots.every((b) => b.state === "queued")).toBe(true);
    expect(bots.map((b) => b.waitReason)).toEqual([undefined, "waiting on others", "quota"]);
    expect(bots.map((b) => b.retiring)).toEqual([false, false, false]);
    expect(crowdStrip(s).segments.map((x) => x.text)).toEqual(["queued 3 (quota)"]);
    expect(chatMessages(s).map((m) => [m.from, m.text])).toEqual([
      ["director", "Hello! Let's build."],
    ]);
  });

  it("a running order makes its bot work, with the typed text as its bubble", () => {
    const s = s2();
    const [pip, quill] = crowdBots(s);
    expect(pip?.state).toBe("working");
    expect(pip?.waitReason).toBeUndefined();
    expect(pip?.bubble).toBe("A tale"); // the newest field is the one being typed
    expect(quill?.state).toBe("queued");
    expect(crowdStrip(s).segments.map((x) => x.text)).toEqual(["working 1", "queued 2 (quota)"]);
  });

  it("order.progress appends to the right field, in first-seen order, provisionally", () => {
    const s = s2();
    const peek = peekFor(s, "archivist-1");
    expect(peek?.output).toEqual([

      { fieldPath: "summary", text: "A tale", provisional: true },
    ]);
    expect(peek?.order?.task).toBe("Fetch the lore");
    expect(peek?.order?.state).toBe("running");
  });

  it("dataset.opened publishes one drawer sequence and records the card on the bot", () => {
    const s = s2();
    const opened = drawerOpened(s);

    const again = run([ev({ type: "dataset.opened", botId: "archivist-1", slug: "queen" })], s);
    expect(drawerOpened(again)?.seq).toBeGreaterThan(opened?.seq ?? Number.POSITIVE_INFINITY);

    // reading the same card twice does not list it twice


  });

  it("order.completed settles the live text when it carries no output", () => {
    const live = s2();
    const s = run([ev({ type: "order.completed", orderId: "o-lore", version: 1 })], live);
    expect(peekFor(s, "archivist-1")?.output).toEqual([

      { fieldPath: "summary", text: "A tale", provisional: false },
    ]);
  });

  it("order.completed reconciles the provisional text to the validated output", () => {
    const live = s2();
    const s = run(
      [
        ev({
          type: "order.completed",
          orderId: "o-lore",
          version: 1,

        }),
      ],
      live,
    );
    expect(peekFor(s, "archivist-1")?.output).toEqual([

      { fieldPath: "extra", text: "only in the output", provisional: false },
    ]);
    expect(peekFor(s, "archivist-1")?.order?.state).toBe("completed");
  });

  it("a restarted attempt clears the previous attempt's live text", () => {
    let s = s2();
    s = run(
      [
        ev({ type: "order.retrying", orderId: "o-lore", kind: "schema", delayMs: 0 }),
        ev({ type: "order.started", orderId: "o-lore", attempt: 2 }),
        progress("o-lore", "cards", "second try"),
      ],
      s,
    );
    expect(peekFor(s, "archivist-1")?.output).toEqual([
      { fieldPath: "cards", text: "second try", provisional: true },
    ]);
    expect(peekFor(s, "archivist-1")?.order?.attempt).toBe(2);
  });

  it("an open question card makes the Director need you; the strip says so first", () => {
    let s = s2();
    s = run([ev({ type: "build.awaiting-answers", questions: QUESTIONS })], s);
    expect(openQuestion(s)?.questions).toHaveLength(3);
    expect(directorView(s).state).toBe("needs-you");
    expect(needsYouCount(s)).toBe(1);
    expect(crowdStrip(s).segments[0]?.text).toBe("waiting on you 1");
  });

  it("a customer message sent while the card is open waits, then is released with the answer", () => {
    let s = run(cp1());
    s = run(
      [
        ev({ type: "build.awaiting-answers", questions: QUESTIONS }),
        ev({ type: "customer.message", text: "make it shorter", botId: "scribe-1" }),
      ],
      s,
    );
    expect(chatMessages(s).at(-1)).toMatchObject({
      from: "customer",
      text: "make it shorter",
      queued: true,
    });
    s = run([{ type: "ui.answered" }], s);
    expect(openQuestion(s)).toBeNull();
    expect(needsYouCount(s)).toBe(0);
    expect(chatMessages(s).at(-1)?.queued).toBeFalsy();
    // with no card open a message is simply sent
    s = run([ev({ type: "customer.message", text: "thanks" })], s);
    expect(chatMessages(s).at(-1)?.queued).toBeFalsy();
  });

  it("a quota pause needs you and holds the queue; a customer pause is not a needs-you", () => {
    let s = s2();
    s = run([ev({ type: "crew.paused", reason: "quota", resumesAt: 1_800_000_000_000 })], s);
    expect(pauseView(s)).toEqual({ reason: "quota", resumesAt: 1_800_000_000_000 });
    expect(directorView(s).state).toBe("needs-you");
    expect(crowdBots(s).map((b) => b.waitReason)).toEqual([undefined, "quota", "quota"]);
    s = run([ev({ type: "crew.resumed" })], s);
    expect(pauseView(s)).toBeNull();
    expect(directorView(s).state).not.toBe("needs-you");
    expect(crowdBots(s).map((b) => b.waitReason)).toEqual([
      undefined,
      "waiting on others",
      "quota",
    ]);
    s = run([ev({ type: "crew.paused", reason: "customer" })], s);
    expect(needsYouCount(s)).toBe(0);
    expect(crowdBots(s)[1]?.waitReason).toBe("crew paused");
  });

  it("a budget pause needs you, holds the queue and says what you can do", () => {
    let s = s2();
    s = run([ev({ type: "crew.paused", reason: "budget" })], s);
    expect(pauseView(s)).toEqual({ reason: "budget" });
    expect(directorView(s).state).toBe("needs-you");
    expect(needsYouCount(s)).toBe(1);
    expect(crowdBots(s).map((b) => b.waitReason)).toEqual([undefined, "at budget", "at budget"]);
    expect(crowdBots(s)[1]?.waitKind).toBeUndefined();
    s = run([ev({ type: "crew.resumed" })], s);
    expect(pauseView(s)).toBeNull();
    expect(directorView(s).state).not.toBe("needs-you");
  });

  it("ignores the studio events for now (C1 wires them)", () => {
    const before = s2();
    const sha = "a".repeat(64);
    const studio = [
      { type: "file.opened", botId: "scribe-1", path: "design.md" },
      {
        type: "file.written",
        path: "src/game/a.ts",
        by: "o-1",
        bytes: 1,
        hash: sha,
        version: 1,
        created: true,
      },
      { type: "order.rerun", orderId: "o-1", stalePaths: ["design.md"] },
      { type: "brief.approved", version: 1, editedFields: [] },
      { type: "strings.checked", key: sha, extracted: 1, captured: 1 },
    ].map((e) => ev(e));
    const after = run(studio, before);
    expect({ ...after, lastSeq: before.lastSeq }).toEqual(before);
  });

  it("a Tinker's blueprint patches show as a patch for its peek", () => {
    let s = run(cp1());
    s = run(
      [
        spawn("tinker-1", "tinker", "Cog Whistler"),
        queued("o-asm", "tinker-1", { slot: "blueprint" }),
        ev({
          type: "blueprint.patched",
          stage: "builder",
          path: "rooms.kitchen",
          value: { name: "Kitchen" },
          op: "add",
        }),
        ev({
          type: "blueprint.patched",
          stage: "builder",
          path: "rooms.cellar",
          value: null,
          op: "remove",
        }),
      ],
      s,
    );
    expect(peekFor(s, "tinker-1")?.patch).toEqual({
      slot: "blueprint",
      ops: [
        { op: "set", field: "rooms.kitchen", value: { name: "Kitchen" } },
        { op: "remove", field: "rooms", ids: ["cellar"] },
      ],
    });
    expect(peekFor(s, "scribe-1")?.patch).toBeUndefined();
  });

  it("critics: a finding, votes and the critique summary; fixed findings drain the grumbles", () => {
    let s = run(cp1());
    s = run(
      [
        ev({ type: "critic.finding", finding: FINDING }),
        ev({
          type: "critic.finding",
          finding: {
            ...FINDING,
            id: "f-2",
            persona: "speedrunner",
            severity: "minor",
            quip: "Too long.",
          },
        }),
        ev({ type: "critic.vote", findingId: "f-1", persona: "speedrunner", severity: "blocker" }),
        ev({ type: "critic.vote", findingId: "f-1", persona: "lore-pedant", severity: "major" }),
        ev({
          type: "critic.vote",
          findingId: "f-1",
          persona: "chaos-gremlin",
          severity: "blocker",
        }),
      ],
      s,
    );
    let c = criticsView(s);
    expect(c.findings.map((f) => f.id)).toEqual(["f-1", "f-2"]);
    const f1 = c.findings[0];
    expect(f1?.votes).toEqual({
      speedrunner: "blocker",
      "lore-pedant": "major",
      "chaos-gremlin": "blocker",
    });
    expect(f1?.medianSeverity).toBe("blocker");
    // no critic bot has spawned with these personas yet: the quips are keyed by persona alone
    const quip = c.quips.find((q) => q.persona === "speedrunner");
    expect(quip?.quip).toBe("Too long.");
    expect(quip?.botId).toBeUndefined();
    expect(c.grumbles).toEqual({ open: 2, resolved: 0, total: 2 });

    const item = (findingId: string) => ({
      findingId,
      priority: 3,
      severity: "major",
      summary: "x",
      route: "scribe",
      personas: ["completionist"],
    });
    s = run([ev({ type: "critique.summary", critique: { items: [item("f-1"), item("f-2")] } })], s);
    expect(criticsView(s).critique?.items).toHaveLength(2);
    // the next summary no longer lists f-2: its fix landed
    s = run(
      [ev({ type: "critique.summary", critique: { items: [item("f-1")], dissent: ["x"] } })],
      s,
    );
    c = criticsView(s);
    expect(c.grumbles).toEqual({ open: 1, resolved: 1, total: 2 });
    expect(c.findings.find((f) => f.id === "f-2")?.resolved).toBe(true);
    // a dropped finding never counted
    s = run(
      [ev({ type: "critic.finding", finding: { ...FINDING, id: "f-3", status: "dropped" } })],
      s,
    );
    expect(criticsView(s).grumbles).toEqual({ open: 1, resolved: 2, total: 3 });
  });

  it("critic quips are keyed by the bot that spawned with the persona", () => {
    const s = run([
      spawn("critic-1", "critic", "Grim Gizmo", { persona: "speedrunner" }),
      spawn("critic-2", "critic", "Nit Pickle", { persona: "completionist" }),
      ev({ type: "critic.finding", finding: FINDING }),
      ev({
        type: "critic.finding",
        finding: { ...FINDING, id: "f-2", persona: "speedrunner", quip: "Too long." },
      }),
      ev({
        type: "critic.finding",
        finding: { ...FINDING, id: "f-3", persona: "speedrunner", quip: "Way too long." },
      }),
    ]);
    expect(criticsView(s).quips).toEqual([
      { botId: "critic-2", persona: "completionist", quip: "Again?! Truly?", findingId: "f-1" },
      { botId: "critic-1", persona: "speedrunner", quip: "Way too long.", findingId: "f-3" },
    ]);
  });

  it("lore check, playtest, workbench version and gates land in the critics/check slice", () => {
    const s = run([
      ev({ type: "workbench.versioned", version: 3 }),
      ev({
        type: "lore.check",
        version: 3,
        passed: false,
        errors: 1,
        warnings: 0,
        issues: [{ issueId: "i1", severity: "error", code: "c", message: "m" }],
      }),
      ev({ type: "playtest.result", version: 3, result: { passed: true, failures: [] } }),
    ]);
    const c = criticsView(s);
    expect(c.lore).toMatchObject({ version: 3, passed: false, errors: 1 });
    expect(c.playtest).toMatchObject({ version: 3, result: { passed: true } });
    expect(c.workbenchVersion).toBe(3);
  });

  it("cost: the forecast, its one-time warning and the cap", () => {
    let s = run([
      ev({ type: "cost.forecast", forecastUsd: 1.5, capUsd: 3, orders: 9, warning: false }),
    ]);
    expect(costView(s)).toMatchObject({ forecastUsd: 1.5, capUsd: 3, orders: 9, warn: null });
    s = run(
      [ev({ type: "cost.forecast", forecastUsd: 4, capUsd: 3, orders: 9, warning: true })],
      s,
    );
    expect(costView(s).warn).toBe("cap");
    s = run(
      [ev({ type: "cost.forecast", forecastUsd: 2, capUsd: 3, orders: 31, warning: true })],
      s,
    );
    expect(costView(s).warn).toBe("orders");
    s = run([ev({ type: "usage.updated", status: "allowed", utilization: 0.4 })], s);
    expect(costView(s).utilization).toBe(0.4);
  });

  it("cost: spentUsd sums the per-call costs of usage.updated, once per seq", () => {
    expect(costView(initialBurrowState).spentUsd).toBe(0);
    const first = ev({ type: "usage.updated", status: "allowed", costUsd: 0.25, stage: "writer" });
    let s = run([
      first,
      ev({ type: "usage.updated", status: "allowed", utilization: 0.1 }), // no cost on this one
      ev({ type: "usage.updated", status: "allowed", costUsd: 0.5 }),
    ]);
    expect(costView(s).spentUsd).toBeCloseTo(0.75, 10);
    s = burrowReducer(s, first); // a replay of an old event adds nothing
    expect(costView(s).spentUsd).toBeCloseTo(0.75, 10);
  });

  it("the phase rail input has one entry per non-Director order, with each bot's type", () => {
    const s = run([...cp1(), ev({ type: "order.admitted", orderId: "o-lore" })]);
    expect(phaseOrders(s)).toEqual([
      { botType: "archivist", slot: "lore", state: "admitted" },
      { botType: "planner", slot: "case", state: "queued" },

    ]);
  });

  it("messages become notes the screen can fly, most recent last", () => {
    const s = run([
      ...cp1(),
      ev({
        type: "message.sent",
        from: "scribe-1",
        to: "planner-1",
        kind: "heads-up",
        text: "fyi",
      }),
      ev({
        type: "message.sent",
        from: "scribe-1",
        to: "planner-1",
        kind: "ask",
        text: "who?",
        threadId: "t-1",
      }),
    ]);
    const all = notesAfter(s, -1);
    expect(all.map((n) => [n.kind, n.flight, n.from, n.to])).toEqual([
      ["task", "note", "director", "archivist-1"],
      ["heads-up", "envelope", "scribe-1", "planner-1"],
      ["ask", "plane", "scribe-1", "planner-1"],
    ]);
    const last = all.at(-1);
    expect(notesAfter(s, last?.seq ?? 0)).toEqual([]);
    expect(notesAfter(s, all[0]?.seq ?? 0).map((n) => n.kind)).toEqual(["heads-up", "ask"]);
  });

  it("retiring bots keep a flag until the screen clears them", () => {
    let s = run(cp1());
    s = run([ev({ type: "bot.retired", botId: "planner-1", reason: "done" })], s);
    expect(crowdBots(s).find((b) => b.id === "planner-1")?.retiring).toBe(true);
    expect(crowdBots(s).find((b) => b.id === "planner-1")?.state).toBe("retiring");
    s = run([{ type: "ui.bot-left", botId: "planner-1" }], s);
    expect(crowdBots(s).map((b) => b.id)).toEqual(["archivist-1", "scribe-1"]);
    // clearing an unknown bot is a no-op
    expect(run([{ type: "ui.bot-left", botId: "ghost" }], s)).toBe(s);
  });

  it("finishing the build puts the crew to sleep, and a failed build leaves them idle", () => {
    let s = s2();
    const done = run([ev({ type: "build.completed", gameId: "g1" })], s);
    expect(crowdBots(done).every((b) => b.state === "sleeping")).toBe(true);
    expect(crowdStrip(done).segments.map((x) => x.text)).toEqual(["napping 3"]);
    expect(directorView(done).state).toBe("sleeping");
    expect(done.phase).toBe("completed");
    s = run([ev({ type: "build.failed", reason: "cancelled" })], s);
    expect(crowdBots(s).every((b) => b.state === "idle")).toBe(true);
    expect(s.phase).toBe("failed");
  });

  it("finished orders return their bot to idle; failures keep the reason", () => {
    let s = s2();
    s = run(
      [ev({ type: "order.completed", orderId: "o-lore", version: 2, noop: "nothing to do" })],
      s,
    );
    expect(crowdBots(s)[0]?.state).toBe("idle");
    expect(peekFor(s, "archivist-1")?.order).toMatchObject({
      state: "completed",
      noop: "nothing to do",
    });
    s = run(
      [
        ev({ type: "order.started", orderId: "o-case", attempt: 1 }),
        ev({ type: "order.failed", orderId: "o-case", reason: "bad output" }),
        ev({ type: "order.stale", orderId: "o-lore", version: 5 }),
      ],
      s,
    );
    expect(peekFor(s, "planner-1")?.order).toMatchObject({ state: "failed", reason: "bad output" });
    expect(peekFor(s, "archivist-1")?.order?.stale).toBe(true);
  });
});

describe("burrow reducer: robustness", () => {
  it("ignores duplicate and older seqs without changing the state", () => {
    const s = run(cp1());
    const later = run([progress("o-lore", "cards", "hello")], s);
    const dup = later.lastSeq;
    expect(burrowReducer(later, ev({ type: "director.said", text: "again" }, dup))).toBe(later);
    expect(burrowReducer(later, ev({ type: "director.said", text: "old" }, 0))).toBe(later);
    expect(chatMessages(later)).toHaveLength(1);
  });

  it("ignores unknown events (forward compatible) but still moves the seq on", () => {
    const s = run(cp1());
    const next = burrowReducer(s, ev({ type: "future.thing", payload: 1 }));
    expect(next.lastSeq).toBeGreaterThan(s.lastSeq);
    expect(crowdBots(next)).toEqual(crowdBots(s));
  });

  it("ignores events of another build, and a new build.started starts afresh", () => {
    const s = run(cp1());
    const other = burrowReducer(s, {
      ...ev({ type: "director.said", text: "x" }),
      buildId: "b2",
    } as EngineEvent);
    expect(other).toBe(s);
    const fresh = burrowReducer(s, {
      ...ev({ type: "build.started", prompt: "new" }, 0),
      buildId: "b2",
    } as EngineEvent);
    expect(fresh.buildId).toBe("b2");
    expect(crowdBots(fresh)).toEqual([]);
  });

  it("unknown orders and bots are ignored rather than thrown on", () => {
    const s = run(cp1());
    const next = run(
      [
        progress("nope", "x", "y"),
        ev({ type: "order.started", orderId: "nope", attempt: 1 }),
        ev({ type: "bot.retired", botId: "nope" }),
        ev({ type: "order.completed", orderId: "nope", version: 1 }),
      ],
      s,
    );
    expect(crowdBots(next)).toEqual(crowdBots(s));
    expect(peekFor(next, "nope")).toBeNull();
  });

  it("shares structure: a progress delta leaves bots, chat and notes untouched", () => {
    const s = s2();
    const next = burrowReducer(s, progress("o-lore", "cards", "more"));
    expect(next.bots).toBe(s.bots);
    expect(next.chat).toBe(s.chat);
    expect(next.notes).toBe(s.notes);
    expect(next.orders).not.toBe(s.orders);
  });

  it("reducing progress events does work linear in their count, not in the history", () => {
    /* No clock: the work is counted. Each event is reduced against an order table and output list wrapped in
       counting proxies, so every property read, key listing and descriptor lookup the reducer makes on them is
       tallied. 50,000 events must cost ~10× the work of 5,000 (linear); a reducer that rescanned or copied the
       accumulated history per event would cost ~100×. */
    const tally = { n: 0 };
    const count = <T>(n: T): T => {
      tally.n++;
      return n;
    };
    const trap: ProxyHandler<object> = {
      get: (t, k, r) => count(Reflect.get(t, k, r)),
      has: (t, k) => count(Reflect.has(t, k)),
      ownKeys: (t) => count(Reflect.ownKeys(t)),
      getOwnPropertyDescriptor: (t, k) => count(Reflect.getOwnPropertyDescriptor(t, k)),
    };
    const counted = (st: BurrowState): BurrowState => {
      const order = st.orders["o-lore"] as BurrowState["orders"][string];
      const watched = { ...order, output: new Proxy(order.output as object[], trap) };
      return { ...st, orders: new Proxy({ ...st.orders, "o-lore": watched }, trap) } as BurrowState;
    };
    const reduceCounting = (n: number): { work: number; state: BurrowState } => {
      let state = s2();
      const events: EngineEvent[] = [];
      for (let i = 0; i < n; i++) events.push(progress("o-lore", `f${i % 3}`, "lorem ipsum "));
      tally.n = 0;
      let steady = 0;
      for (const [i, e] of events.entries()) {
        const before = tally.n;
        state = burrowReducer(counted(state), e);
        // The first dozen events visit every field; after them no event does more work than the worst of
        // those, however long the history.
        if (i >= 5 && i < 12) steady = Math.max(steady, tally.n - before);
        else if (i >= 12) expect(tally.n - before).toBeLessThanOrEqual(steady);
      }
      return { work: tally.n, state };
    };
    const small = reduceCounting(5000);
    const large = reduceCounting(50_000);
    expect(small.work).toBeGreaterThan(0);
    expect(large.work / small.work).toBeLessThan(11);
    // the text is bounded too: five fields however many events, each capped
    const out = peekFor(large.state, "archivist-1")?.output ?? [];
    expect(out.map((f) => f.fieldPath).sort()).toEqual(["cards", "f0", "f1", "f2", "summary"]);
    expect(out.every((f) => f.text.length <= 40_000)).toBe(true);
  });

  it("caps a runaway field instead of growing without bound", () => {
    let s = s2();
    const chunk = "x".repeat(4000);
    for (let i = 0; i < 40; i++) s = burrowReducer(s, progress("o-lore", "huge", chunk));
    const huge = peekFor(s, "archivist-1")?.output.find((f) => f.fieldPath === "huge");
    expect(huge?.text.length).toBeLessThanOrEqual(40_000);
    expect(huge?.text.length).toBeGreaterThan(10_000);
  });
});
