import type { EngineEvent } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import {
  type BurrowAction,
  type BurrowState,
  burrowReducer,
  initialBurrowState,
  STUDIO_CAPS,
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

const ROUND_QUESTION = {
  id: "q1",
  text: "How should it feel to play?",
  topic: "core-loop",
  kind: "free",
  options: [],
  multi: null,
  allowText: true,
  allowYouDecide: true,
};
const asked = (round = 1) => ev({ type: "questions.asked", round, questions: [ROUND_QUESTION] });
const answered = (round = 1) =>
  ev({
    type: "questions.answered",
    round,
    answers: [{ questionId: "q1", answer: { kind: "you-decide" } }],
  });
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


    spawn("designer-1", "designer", "Quill Thorneby"),

    ev({ type: "director.said", text: "Hello! Let's build." }),
    ev({
      type: "message.sent",
      from: "director",
      to: "archivist-1",
      kind: "task",
      text: "Fetch the lore",
      orderId: "o-lore",
    }),
    queued("o-lore", "archivist-1"),
    queued("o-case", "designer-1", { writes: ["design.md"], waitReason: "dependency" }),
    queued("o-words", "scribe-1", { writes: ["src/text/**"], waitReason: "quota" }),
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
    expect(drawerOpened(initialBurrowState)).toBeUndefined();
    expect(pauseView(initialBurrowState)).toBeNull();
  });

  it("spawns three bots; queued orders show their wait reasons", () => {
    const s = run(cp1());
    const bots = crowdBots(s);
    expect(bots.map((b) => [b.id, b.type, b.name, b.variant, b.lead])).toEqual([

      ["designer-1", "designer", "Quill Thorneby", 0, false],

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

  it("an open question round makes the Director need you; the strip says so first", () => {
    let s = s2();
    s = run([asked()], s);
    expect(directorView(s).state).toBe("needs-you");
    expect(needsYouCount(s)).toBe(1);
    expect(crowdStrip(s).segments[0]?.text).toBe("waiting on you 1");
    s = run([answered()], s);
    expect(directorView(s).state).not.toBe("needs-you");
    expect(needsYouCount(s)).toBe(0);
  });

  it("a customer message sent while a round is open waits, then is released with the answers", () => {
    let s = run(cp1());
    s = run(
      [asked(), ev({ type: "customer.message", text: "make it shorter", botId: "scribe-1" })],
      s,
    );
    expect(chatMessages(s).at(-1)).toMatchObject({
      from: "customer",
      text: "make it shorter",
      queued: true,
    });
    s = run([answered()], s);
    expect(needsYouCount(s)).toBe(0);
    expect(chatMessages(s).at(-1)?.queued).toBeFalsy();
    // with no round open a message is simply sent
    s = run([ev({ type: "customer.message", text: "thanks" })], s);
    expect(chatMessages(s).at(-1)?.queued).toBeFalsy();
  });

  it("the retired question event changes nothing but the seq", () => {
    const before = run(cp1());
    const after = run(
      [
        ev({
          type: "build.awaiting-answers",
          questions: [
            { id: "tone", text: "Which tone?", options: ["cosy", "eerie"], default: "cosy" },
          ],
        }),
      ],
      before,
    );
    expect({ ...after, lastSeq: before.lastSeq }).toEqual(before);
    expect(needsYouCount(after)).toBe(0);
    expect(after.phase).toBe("building");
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

  it("studio events fold into the studio state and leave the legacy parts alone", () => {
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
    expect({ ...after, studio: before.studio, lastSeq: before.lastSeq }).toEqual(before);
    expect(after.studio).not.toBe(before.studio);
    expect(Object.keys(after.studio.files)).toEqual(["src/game/a.ts"]);
  });

  it("the retired blueprint and playtest events change nothing but the seq", () => {
    const before = run(cp1());
    const after = run(
      [
        ev({
          type: "blueprint.patched",
          stage: "builder",
          path: "rooms.kitchen",
          value: { name: "Kitchen" },
          op: "add",
        }),
        ev({ type: "playtest.result", version: 3, result: { passed: true, failures: [] } }),
      ],
      before,
    );
    expect({ ...after, lastSeq: before.lastSeq }).toEqual(before);
    expect(after.lastSeq).toBeGreaterThan(before.lastSeq);
    expect(peekFor(after, "scribe-1")).toEqual(peekFor(before, "scribe-1"));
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

  it("lore check and workbench version land in the critics/check slice", () => {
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
    ]);
    const c = criticsView(s);
    expect(c.lore).toMatchObject({ version: 3, passed: false, errors: 1 });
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
    const first = ev({ type: "usage.updated", status: "allowed", costUsd: 0.25 });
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
      { botType: "archivist", state: "admitted" },
      { botType: "designer", state: "queued" },
      { botType: "scribe", state: "queued" },
    ]);
  });

  it("messages become notes the screen can fly, most recent last", () => {
    const s = run([
      ...cp1(),
      ev({
        type: "message.sent",
        from: "scribe-1",
        to: "designer-1",
        kind: "heads-up",
        text: "fyi",
      }),
      ev({
        type: "message.sent",
        from: "scribe-1",
        to: "designer-1",
        kind: "ask",
        text: "who?",
        threadId: "t-1",
      }),
    ]);
    const all = notesAfter(s, -1);
    expect(all.map((n) => [n.kind, n.flight, n.from, n.to])).toEqual([
      ["task", "note", "director", "archivist-1"],
      ["heads-up", "envelope", "scribe-1", "designer-1"],
      ["ask", "plane", "scribe-1", "designer-1"],
    ]);
    const last = all.at(-1);
    expect(notesAfter(s, last?.seq ?? 0)).toEqual([]);
    expect(notesAfter(s, all[0]?.seq ?? 0).map((n) => n.kind)).toEqual(["heads-up", "ask"]);
  });

  it("retiring bots keep a flag until the screen clears them", () => {
    let s = run(cp1());
    s = run([ev({ type: "bot.retired", botId: "designer-1", reason: "done" })], s);
    expect(crowdBots(s).find((b) => b.id === "designer-1")?.retiring).toBe(true);
    expect(crowdBots(s).find((b) => b.id === "designer-1")?.state).toBe("retiring");
    s = run([{ type: "ui.bot-left", botId: "designer-1" }], s);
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
    expect(peekFor(s, "designer-1")?.order).toMatchObject({
      state: "failed",
      reason: "bad output",
    });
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

/* ---------- studio events (M12 phase N, WO12.C1) ---------- */

const H = (c: string): string => c.repeat(64);
const written = (path: string, extra: Record<string, unknown> = {}) =>
  ev({
    type: "file.written",
    path,
    by: "o-code",
    bytes: 10,
    hash: H("a"),
    version: 1,
    created: true,
    ...extra,
  });
const deleted = (path: string, extra: Record<string, unknown> = {}) =>
  ev({ type: "file.deleted", path, by: "o-code", version: 2, ...extra });
const opened = (botId: string, path: string) => ev({ type: "file.opened", botId, path });

const question = (id: string, topic = "core-loop") => ({
  id,
  text: "What now?",
  topic,
  kind: "free",
  options: [],
  multi: null,
  allowText: true,
  allowYouDecide: true,
});
const answer = (questionId: string) => ({
  questionId,
  answer: { kind: "text", value: "run" },
});
const MINI_BRIEF = { title: "Lantern Run", pitch: "Relight the lanterns." };
const proposal = (version: number, extra: Record<string, unknown> = {}) =>
  ev({
    type: "brief.proposed",
    record: {
      version,
      brief: MINI_BRIEF,
      status: "proposed",
      by: "director",
      at: AT,
      ...extra,
    },
    ...(version > 1 ? { diff: { from: version - 1, to: version, changes: [] } } : {}),
  });
const buildResult = (mode: string, errors: number, extra: Record<string, unknown> = {}) =>
  ev({
    type: "build.result",
    result: {
      mode,
      key: H("1"),
      ok: errors === 0,
      diagnostics: [],
      counts: { errors, warnings: 0 },
      truncated: false,
      durationMs: 50,
      ...(errors === 0 ? { dist: { key: H("2"), bytes: 1000 } } : {}),
      ...extra,
    },
  });

describe("burrow reducer: studio files", () => {
  it("keeps one record per folded path, newest write wins", () => {
    const s = run([
      written("src/Game/Player.ts", { version: 1, bytes: 10 }),
      written("src/game/player.ts", { version: 2, bytes: 30, hash: H("b"), by: "o-two" }),
    ]);
    const files = Object.values(s.studio.files);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({
      path: "src/game/player.ts",
      bytes: 30,
      version: 2,
      by: "o-two",
      hash: H("b"),
    });
    expect(files[0]?.deleted).toBeUndefined();
  });

  it("records the writing bot and the seq of the last write", () => {
    const first = written("src/a.ts", { botId: "coder-1" });
    const second = written("src/a.ts", { version: 2, created: false });
    const s = run([first, second]);
    const f = s.studio.files["src/a.ts"];
    expect(f?.lastWriteSeq).toBe(second.seq);
    expect(f?.botId).toBeUndefined();
    expect(run([first]).studio.files["src/a.ts"]?.botId).toBe("coder-1");
  });

  it("ignores a write or delete older than the stored version", () => {
    const s = run([written("src/a.ts", { version: 5, bytes: 50 })]);
    const late = run(
      [written("src/a.ts", { version: 3, bytes: 7 }), deleted("src/a.ts", { version: 4 })],
      s,
    );
    expect(late.studio).toBe(s.studio);
    expect(late.studio.files["src/a.ts"]).toMatchObject({ version: 5, bytes: 50 });
    expect(
      run([written("src/a.ts", { version: 5, bytes: 9 })], s).studio.files["src/a.ts"]?.bytes,
    ).toBe(9);
  });

  it("a delete leaves a tombstone, a later write revives the file", () => {
    let s = run([written("src/a.ts"), deleted("src/a.ts")]);
    expect(s.studio.files["src/a.ts"]).toMatchObject({ deleted: true, version: 2 });
    s = run([written("src/a.ts", { version: 3 })], s);
    expect(s.studio.files["src/a.ts"]?.deleted).toBeUndefined();
    expect(s.studio.files["src/a.ts"]?.version).toBe(3);
  });

  it("a delete of an unknown file makes no record but still pulses", () => {
    const s = run([deleted("src/ghost.ts")]);
    expect(s.studio.files).toEqual({});
    expect(s.studio.recentWrites.map((w) => [w.path, w.deleted])).toEqual([["src/ghost.ts", true]]);
  });

  it("records the new hash and the previous live hash on each write pulse", () => {
    const s = run([
      written("src/a.ts", { version: 1, hash: H("a") }),
      written("src/A.ts", { version: 2, hash: H("b"), created: false }),
      written("src/a.ts", { version: 3, hash: H("c"), created: false }),
    ]);
    const pulses = s.studio.recentWrites.map((w) => [w.hash, w.prevHash]);
    expect(pulses).toEqual([
      [H("a"), undefined],
      [H("b"), H("a")],
      [H("c"), H("b")],
    ]);
  });

  it("has no prevHash for a write after a delete, and a delete records what it removed", () => {
    const s = run([
      written("src/a.ts", { version: 1, hash: H("a") }),
      deleted("src/a.ts", { version: 2 }),
      written("src/a.ts", { version: 3, hash: H("d") }),
    ]);
    const [w1, del, w3] = s.studio.recentWrites;
    expect(del).toMatchObject({ deleted: true, prevHash: H("a") });
    expect(del?.hash).toBeUndefined();
    expect(w1?.prevHash).toBeUndefined();
    expect(w3).toMatchObject({ hash: H("d") });
    expect(w3?.prevHash).toBeUndefined();
  });

  it("a replayed write of the same version does not name itself as its predecessor", () => {
    const s = run([
      written("src/a.ts", { version: 1, hash: H("a") }),
      written("src/a.ts", { version: 1, hash: H("a") }),
    ]);
    expect(s.studio.recentWrites.at(-1)?.prevHash).toBeUndefined();
  });

  it("keeps a ring of the last 50 writes, oldest dropped", () => {
    const events = Array.from({ length: 60 }, (_, i) => written(`src/f${i}.ts`));
    const s = run(events);
    expect(STUDIO_CAPS.recentWrites).toBe(50);
    expect(s.studio.recentWrites).toHaveLength(50);
    expect(s.studio.recentWrites[0]?.path).toBe("src/f10.ts");
    expect(s.studio.recentWrites.at(-1)).toMatchObject({
      path: "src/f59.ts",
      created: true,
      deleted: false,
      seq: events[59]?.seq,
    });
    expect(Object.keys(s.studio.files)).toHaveLength(60);
  });

  it("bounds the file table: tombstones go first, then the oldest write", () => {
    const cap = STUDIO_CAPS.files;
    const base = Array.from({ length: cap }, (_, i) => written(`src/f${i}.ts`));
    let s = run(base);
    expect(Object.keys(s.studio.files)).toHaveLength(cap);
    s = run([deleted("src/f7.ts"), written("src/extra-a.ts")], s);
    expect(Object.keys(s.studio.files)).toHaveLength(cap);
    expect(s.studio.files["src/f7.ts"]).toBeUndefined();
    expect(s.studio.files["src/f0.ts"]).toBeDefined();
    s = run([written("src/extra-b.ts")], s);
    expect(Object.keys(s.studio.files)).toHaveLength(cap);
    expect(s.studio.files["src/f0.ts"]).toBeUndefined();
    expect(s.studio.files["src/extra-b.ts"]).toBeDefined();
  });

  it("tracks each bot's open file until its order ends, it is retired or it leaves", () => {
    const base = run([
      spawn("coder-1", "coder", "Cog"),
      spawn("coder-2", "coder", "Gear"),
      queued("o-1", "coder-1"),
      queued("o-2", "coder-2"),
      ev({ type: "order.started", orderId: "o-1", attempt: 1 }),
      ev({ type: "order.started", orderId: "o-2", attempt: 1 }),
      opened("coder-1", "src/a.ts"),
      opened("coder-2", "src/b.ts"),
    ]);
    expect(base.studio.openFiles["coder-1"]?.path).toBe("src/a.ts");
    expect(base.studio.openFiles["coder-2"]?.path).toBe("src/b.ts");

    const moved = run([opened("coder-1", "src/c.ts")], base);
    expect(moved.studio.openFiles["coder-1"]?.path).toBe("src/c.ts");

    const done = run([ev({ type: "order.completed", orderId: "o-1", version: 1 })], base);
    expect(done.studio.openFiles["coder-1"]).toBeUndefined();
    expect(done.studio.openFiles["coder-2"]).toBeDefined();
    for (const type of ["order.failed", "order.rejected"]) {
      const s = run([ev({ type, orderId: "o-2", reason: "x" })], base);
      expect(s.studio.openFiles["coder-2"]).toBeUndefined();
    }
    for (const type of ["order.canceled", "order.interrupted"]) {
      const s = run([ev({ type, orderId: "o-2" })], base);
      expect(s.studio.openFiles["coder-2"]).toBeUndefined();
    }
    const retired = run([ev({ type: "bot.retired", botId: "coder-2" })], base);
    expect(retired.studio.openFiles["coder-2"]).toBeUndefined();
    const left = run([{ type: "ui.bot-left", botId: "coder-1" }], base);
    expect(left.studio.openFiles["coder-1"]).toBeUndefined();
  });

  it("bounds the open-file table", () => {
    const events = Array.from({ length: STUDIO_CAPS.openFiles + 10 }, (_, i) =>
      opened(`bot-${i}`, "src/a.ts"),
    );
    const s = run(events);
    expect(Object.keys(s.studio.openFiles)).toHaveLength(STUDIO_CAPS.openFiles);
    expect(s.studio.openFiles["bot-0"]).toBeUndefined();
    expect(s.studio.openFiles[`bot-${STUDIO_CAPS.openFiles + 9}`]).toBeDefined();
  });
});

describe("burrow reducer: studio questions and brief", () => {
  it("collects rounds with their answers", () => {
    const asked = ev({
      type: "questions.asked",
      round: 1,
      questions: [question("q1"), question("q2", "goal")],
    });
    const answered = ev({
      type: "questions.answered",
      round: 1,
      answers: [answer("q1"), answer("q2")],
    });
    const second = ev({ type: "questions.asked", round: 2, questions: [question("q3")] });
    const s = run([asked, answered, second]);
    expect(s.studio.rounds.map((r) => [r.n, r.questions.length, r.answers?.length])).toEqual([
      [1, 2, 2],
      [2, 1, undefined],
    ]);
    expect(s.studio.rounds[0]?.seq).toBe(asked.seq);
  });

  it("a repeated round replaces the old one; answers for an unknown round are ignored", () => {
    const s = run([
      ev({ type: "questions.asked", round: 1, questions: [question("q1")] }),
      ev({ type: "questions.answered", round: 1, answers: [answer("q1")] }),
      ev({ type: "questions.asked", round: 1, questions: [question("q9")] }),
      ev({ type: "questions.answered", round: 5, answers: [answer("q1")] }),
    ]);
    expect(s.studio.rounds).toHaveLength(1);
    expect(s.studio.rounds[0]?.questions[0]?.id).toBe("q9");
    expect(s.studio.rounds[0]?.answers).toBeUndefined();
  });

  it("keeps only the newest rounds", () => {
    const events = Array.from({ length: STUDIO_CAPS.rounds + 5 }, (_, i) =>
      ev({ type: "questions.asked", round: i + 1, questions: [question("q1")] }),
    );
    const s = run(events);
    expect(s.studio.rounds).toHaveLength(STUDIO_CAPS.rounds);
    expect(s.studio.rounds.at(-1)?.n).toBe(STUDIO_CAPS.rounds + 5);
    expect(s.studio.rounds[0]?.n).toBe(6);
  });

  it("holds the latest proposal with its diff until it is approved", () => {
    const p1 = proposal(1);
    let s = run([p1]);
    expect(s.studio.brief.proposed).toMatchObject({ seq: p1.seq, record: { version: 1 } });
    expect(s.studio.brief.proposed?.diff).toBeUndefined();
    expect(s.studio.brief.approved).toBeNull();

    s = run([ev({ type: "brief.approved", version: 1, editedFields: [] })], s);
    expect(s.studio.brief.proposed).toBeNull();
    expect(s.studio.brief.approved).toMatchObject({
      version: 1,
      editedFields: [],
      record: { version: 1, status: "approved" },
    });
  });

  it("a revision is a new proposal beside the approved version", () => {
    let s = run([proposal(1), ev({ type: "brief.approved", version: 1, editedFields: [] })]);
    s = run([proposal(2)], s);
    expect(s.studio.brief.approved?.version).toBe(1);
    expect(s.studio.brief.proposed?.record.version).toBe(2);
    expect(s.studio.brief.proposed?.diff).toEqual({ from: 1, to: 2, changes: [] });

    s = run([ev({ type: "brief.approved", version: 2, editedFields: ["tone"] })], s);
    expect(s.studio.brief.proposed).toBeNull();
    expect(s.studio.brief.approved).toMatchObject({ version: 2, editedFields: ["tone"] });
  });

  it("ignores a proposal that is not newer than the approved version", () => {
    const s = run([proposal(2), ev({ type: "brief.approved", version: 2, editedFields: [] })]);
    const next = run([proposal(2), proposal(1)], s);
    expect(next.studio.brief.proposed).toBeNull();
    expect(next.studio.brief.approved?.version).toBe(2);
  });

  it("approving a version it never saw records the version without a brief", () => {
    const s = run([ev({ type: "brief.approved", version: 3, editedFields: [] })]);
    expect(s.studio.brief.approved).toMatchObject({ version: 3, record: null });
    // a newer proposal survives an approval of an older version
    const keep = run([proposal(4), ev({ type: "brief.approved", version: 3, editedFields: [] })]);
    expect(keep.studio.brief.proposed?.record.version).toBe(4);
  });
});

describe("burrow reducer: studio design, game and checks", () => {
  const MODULES = [
    { id: "game-core", owner: "coder", paths: ["src/game/**"] },
    { id: "sprites", owner: "artist", paths: ["assets/sprites/**"] },
  ];

  it("stores the design modules and the game.json", () => {
    const game = { schema: 1, gameId: "g", title: "G" };
    const s = run([
      ev({ type: "design.updated", modules: MODULES }),
      ev({ type: "game.updated", game }),
    ]);
    expect(s.studio.design?.modules).toEqual(MODULES);
    expect(s.studio.game).toEqual(game);
  });

  it("keeps the newest build result per mode, with bounded diagnostics", () => {
    const diag = (i: number) => ({
      source: "tsc",
      severity: "error",
      file: "src/a.ts",
      line: i + 1,
      message: `e${i}`,
    });
    const many = Array.from({ length: 120 }, (_, i) => diag(i));
    const s = run([
      buildResult("test", 120, { diagnostics: many, counts: { errors: 120, warnings: 0 } }),
      buildResult("play", 0),
    ]);
    const t = s.studio.builds.test;
    expect(t).toMatchObject({ mode: "test", ok: false, errors: 120, warnings: 0 });
    expect(t?.diagnostics).toHaveLength(STUDIO_CAPS.diagnostics);
    expect(t?.diagnostics[0]?.message).toBe("e0");
    expect(s.studio.builds.play).toMatchObject({ ok: true, dist: { key: H("2"), bytes: 1000 } });
    expect(s.studio.builds.export).toBeUndefined();

    const next = run([buildResult("test", 0)], s);
    expect(next.studio.builds.test).toMatchObject({ ok: true, errors: 0 });
    expect(next.studio.builds.play).toBe(s.studio.builds.play);
  });

  it("keeps the latest proof, fuzz and strings results", () => {
    const proof = {
      key: H("2"),
      verdict: "stuck",
      eligible: true,
      guards: { wonAtFrame0: false, inputEvents: 0, foreignActions: 0, engineSeed: true },
      passed: false,
    };
    const fuzz = {
      key: H("2"),
      runs: 5,
      frames: 600,
      crashes: [],
      stuck: [],
      wins: [],
      passed: true,
    };
    const s = run([
      ev({ type: "proof.result", result: proof }),
      ev({ type: "fuzz.result", result: fuzz }),
      ev({ type: "strings.checked", key: H("1"), extracted: 12, captured: 4 }),
    ]);
    expect(s.studio.proof?.result).toEqual(proof);
    expect(s.studio.fuzz?.result).toEqual(fuzz);
    expect(s.studio.strings).toMatchObject({ key: H("1"), extracted: 12, captured: 4 });
    const again = run([ev({ type: "strings.checked", key: H("3"), extracted: 1, captured: 1 })], s);
    expect(again.studio.strings?.key).toBe(H("3"));
  });
});

describe("burrow reducer: studio assets and reruns", () => {
  const asset = (path: string, extra: Record<string, unknown> = {}) =>
    ev({
      type: "asset.created",
      path,
      kind: "image",
      source: "code",
      by: "o-art",
      hash: H("c"),
      bytes: 100,
      ...extra,
    });

  it("lists assets in creation order; the same path updates in place", () => {
    const s = run([
      asset("assets/a.png"),
      asset("sounds/jump.wav", { kind: "sfx", source: "procedural" }),
      asset("assets/a.png", { hash: H("d"), bytes: 200 }),
    ]);
    expect(s.studio.assets.map((a) => [a.path, a.kind, a.source])).toEqual([
      ["assets/a.png", "image", "code"],
      ["sounds/jump.wav", "sfx", "procedural"],
    ]);
    expect(s.studio.assets[0]).toMatchObject({ hash: H("d"), bytes: 200 });
  });

  it("bounds the asset list", () => {
    const s = run(
      Array.from({ length: STUDIO_CAPS.assets + 3 }, (_, i) => asset(`assets/a${i}.png`)),
    );
    expect(s.studio.assets).toHaveLength(STUDIO_CAPS.assets);
    expect(s.studio.assets[0]?.path).toBe("assets/a3.png");
  });

  it("counts reruns per order and remembers the stale paths; unknown orders are ignored", () => {
    const base = run([
      spawn("coder-1", "coder", "Cog"),
      queued("o-1", "coder-1", { module: "game-core", writes: ["src/game/**"] }),
    ]);
    expect(base.orders["o-1"]).toMatchObject({
      reruns: 0,
      module: "game-core",
      writes: ["src/game/**"],
    });
    let s = run([ev({ type: "order.rerun", orderId: "o-1", stalePaths: ["src/a.ts"] })], base);
    s = run([ev({ type: "order.rerun", orderId: "o-1", stalePaths: ["src/b.ts", "src/c.ts"] })], s);
    expect(s.orders["o-1"]).toMatchObject({ reruns: 2, stalePaths: ["src/b.ts", "src/c.ts"] });
    const none = run([ev({ type: "order.rerun", orderId: "ghost", stalePaths: ["src/a.ts"] })], s);
    expect(none.orders.ghost).toBeUndefined();
  });
});

describe("burrow reducer: studio and the legacy path", () => {
  it("legacy events leave the studio state untouched (same reference)", () => {
    const s = run([...cp1(), ...cp2()]);
    expect(s.studio).toBe(initialBurrowState.studio);
  });

  it("a duplicate studio event changes nothing", () => {
    const w = written("src/a.ts");
    const s = run([w]);
    expect(burrowReducer(s, w)).toBe(s);
  });

  it("a new build starts with an empty studio", () => {
    const s = run([written("src/a.ts")]);
    const fresh = burrowReducer(s, {
      ...ev({ type: "build.started", prompt: "again" }, 0),
      buildId: "b2",
    } as EngineEvent);
    expect(fresh.studio).toBe(initialBurrowState.studio);
  });
});
