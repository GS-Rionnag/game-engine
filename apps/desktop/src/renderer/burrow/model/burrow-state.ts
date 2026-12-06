/* The Burrow's renderer-side state (Burrow spec §4.9 events, §6 what the screen shows).

   `burrowReducer(state, event) → state` is a pure, deterministic projection of the engine's Burrow events. The
   selectors (./selectors.ts) turn it into exactly the props the Burrow components take. No React, no DOM, no clock.

   Rules the reducer keeps:
   - Events carry `seq`. A seq at or below the last one seen is a duplicate or arrived late: the state is returned
     untouched (same reference). Events of another build are ignored; a `build.started` of another build starts afresh.
   - Unknown events (the old stage pipeline, or newer than this file) change nothing but the seq. Forward compatible.
   - Cost per event is O(1) in the amount of text: a progress delta copies the order table (≤ 30 orders by the
     engine's budget) and that order's few fields, and shares everything else (bots, chat, notes, critics...).
   - `order.progress` deltas append to the order's field by `fieldPath` (provisional). `order.completed` settles them
     (provisional: false); when it carries the validated `output` (text per fieldPath) that replaces the live text
     (reconciled). A new attempt (`order.started`) starts the text over.

   Two UI actions complete what the events cannot say, because the renderer owns those moments:
     ui.answered      the customer answered the open question card (the engine journals the answer but emits nothing).
     ui.bot-left      a retiring bot finished its animation and leaves the crowd. */
import type {
  BotId,
  BotType,
  Critique,
  EngineEvent,
  FindingId,
  FindingRecord,
  MessageKind,
  OrderId,
  OrderState,
  Persona,
  PlaytestResult,
  Question,
  Severity,
  Slot,
} from "@ce/contracts";
import type { ChatMessage } from "../director/chat-model";

/* ---------- records ---------- */

interface BotRec {
  id: BotId;
  type: BotType;
  name: string;
  lead: boolean;
  variant: number;
  /** Retired by the Director: the screen plays the wave-and-fall, then sends `ui.bot-left`. */
  retiring: boolean;
  /** The seq of the spawn event: the screen hatches a bot whose spawnSeq it has not yet seen. */
  spawnSeq: number;
  /** A critic's persona (from `bot.spawned`). */
  persona?: Persona;
  /** Dataset slugs this bot opened, first-seen order (the peek panel's lore cards). */
  lore: readonly string[];
}

export interface OutputField {
  fieldPath: string;
  text: string;
  /** True while the text is the live stream; false once settled or reconciled. */
  provisional: boolean;
}

export interface OrderRec {
  id: OrderId;
  botId: BotId;
  /** The bot's type when the order was queued (kept after the bot leaves). */
  botType: BotType | null;
  slot?: Slot;
  state: OrderState;
  waitReason?: string;
  /** The Director's task note (the `task` message). */
  task?: string;
  attempt: number;
  version?: number;
  noop?: string;
  /** Failed or rejected: why. */
  reason?: string;
  /** Finished, but something it read changed since. */
  stale: boolean;
  stalled: boolean;
  retry?: { kind: string; delayMs: number };
  result?: string;
  bounce?: string;
  output: readonly OutputField[];
}

interface ChatEntry extends ChatMessage {
  /** The bot an "Ask" was tagged with. */
  botId?: BotId;
}

type FlightKind = "note" | "plane" | "envelope";

export interface Note {
  seq: number;
  from: string;
  to: string;
  kind: MessageKind;
  text: string;
  orderId?: OrderId;
  threadId?: string;
  /** What flies: orders and results are folded notes, asks paper planes, heads-ups envelopes. `say` doesn't fly. */
  flight: FlightKind | null;
}

export interface FindingRec extends FindingRecord {
  votes: Readonly<Record<Persona, Severity>>;
  /** Dropped by the engine, or fixed (it fell off the critique summary). */
  resolved: boolean;
}

interface PatchRec {
  stage: string;
  path: string;
  value: unknown;
  op?: "add" | "update" | "remove";
}

export interface DatasetOpened {
  slug: string;
  field?: string;
  botId: string;
  /** The event's seq: each new value plays the drawer's sequence once. */
  seq: number;
}

type LoreCheck = Extract<EngineEvent, { type: "lore.check" }>;

/** Why the crew is paused: quota, sign-in, the customer, or a hard budget cap. */
export type PauseReason = Extract<EngineEvent, { type: "crew.paused" }>["reason"];

export interface BurrowState {
  buildId: string | null;
  /** The last seq applied (-1 before any). */
  lastSeq: number;
  phase: "idle" | "building" | "awaiting-answers" | "completed" | "failed";
  failReason: string | null;
  /** The Director: one per build. Present from the start; a `bot.spawned` of type director renames it. */
  director: BotRec;
  bots: Readonly<Record<BotId, BotRec>>;
  /** Spawn order. */
  botIds: readonly BotId[];
  orders: Readonly<Record<OrderId, OrderRec>>;
  /** Creation order. */
  orderIds: readonly OrderId[];
  chat: readonly ChatEntry[];
  notes: readonly Note[];
  question: { questions: readonly Question[]; seq: number } | null;
  opened: DatasetOpened | undefined;
  paused: { reason: PauseReason; resumesAt?: number } | null;
  cost: { forecastUsd: number; capUsd?: number; orders: number; warning: boolean } | null;
  /** Dollars spent: the sum of the per-call `costUsd` of `usage.updated`. */
  spentUsd: number;
  usage: { status: string; utilization?: number; resetsAt?: number } | null;
  metrics: {
    criticalPathLen: number;
    parallelEfficiency: number;
    queueWaitMs: number;
    coordinationShare: number;
  } | null;
  workbenchVersion: number;
  lore: {
    version: number;
    passed: boolean;
    errors: number;
    warnings: number;
    issues: LoreCheck["issues"];
  } | null;
  playtest: { version: number; result: PlaytestResult } | null;
  findings: Readonly<Record<FindingId, FindingRec>>;
  findingIds: readonly FindingId[];
  critique: Critique | null;
  patches: readonly PatchRec[];
}

export type BurrowAction = { type: "ui.answered" } | { type: "ui.bot-left"; botId: BotId };

export type BurrowInput = EngineEvent | BurrowAction;

const DIRECTOR_ID = "director";

const makeDirector = (): BotRec => ({
  id: DIRECTOR_ID,
  type: "director",
  name: "Director",
  lead: false,
  variant: 0,
  retiring: false,
  spawnSeq: -1,
  lore: [],
});

export const initialBurrowState: BurrowState = {
  buildId: null,
  lastSeq: -1,
  phase: "idle",
  failReason: null,
  director: makeDirector(),
  bots: {},
  botIds: [],
  orders: {},
  orderIds: [],
  chat: [],
  notes: [],
  question: null,
  opened: undefined,
  paused: null,
  cost: null,
  spentUsd: 0,
  usage: null,
  metrics: null,
  workbenchVersion: 0,
  lore: null,
  playtest: null,
  findings: {},
  findingIds: [],
  critique: null,
  patches: [],
};

/* ---------- limits ---------- */

/** A field past this keeps only its newest tail (the validated output replaces the text on completion anyway). */
const MAX_FIELD_CHARS = 40_000;
const FIELD_KEEP_CHARS = 30_000;
const MAX_CHAT = 500;
const MAX_NOTES = 200;
const MAX_PATCHES = 400;
const MAX_LORE_PER_BOT = 48;

const TERMINAL: readonly OrderState[] = [
  "completed",
  "failed",
  "canceled",
  "rejected",
  "interrupted",
];

/* ---------- helpers ---------- */

function appendCapped<T>(list: readonly T[], item: T, max: number): readonly T[] {
  const next = [...list, item];
  return next.length > max ? next.slice(next.length - max) : next;
}

function withOrder(s: BurrowState, id: OrderId, update: (o: OrderRec) => OrderRec): BurrowState {
  const o = s.orders[id];
  if (!o) return s;
  const n = update(o);
  return n === o ? s : { ...s, orders: { ...s.orders, [id]: n } };
}

function withBot(s: BurrowState, id: string, update: (b: BotRec) => BotRec): BurrowState {
  if (id === s.director.id) {
    const n = update(s.director);
    return n === s.director ? s : { ...s, director: n };
  }
  const b = s.bots[id];
  if (!b) return s;
  const n = update(b);
  return n === b ? s : { ...s, bots: { ...s.bots, [id]: n } };
}

const typeOfBot = (s: BurrowState, id: string): BotType | null =>
  id === s.director.id ? "director" : (s.bots[id]?.type ?? null);

const blankOrder = (s: BurrowState, id: OrderId, botId: BotId): OrderRec => ({
  id,
  botId,
  botType: typeOfBot(s, botId),
  state: "queued",
  attempt: 0,
  stale: false,
  stalled: false,
  output: [],
});

/** The order, created (queued) if a message about it arrived before `order.queued`. */
function ensureOrder(s: BurrowState, id: OrderId, botId: BotId): BurrowState {
  if (s.orders[id]) return s;
  return {
    ...s,
    orders: { ...s.orders, [id]: blankOrder(s, id, botId) },
    orderIds: [...s.orderIds, id],
  };
}

/** Append a delta to its field: the field is almost always the last one, so scan from the end. */
function appendField(
  output: readonly OutputField[],
  fieldPath: string,
  delta: string,
): readonly OutputField[] {
  for (let i = output.length - 1; i >= 0; i--) {
    const f = output[i];
    if (f && f.fieldPath === fieldPath) {
      let text = f.text + delta;
      if (text.length > MAX_FIELD_CHARS) text = text.slice(text.length - FIELD_KEEP_CHARS);
      const next = output.slice();
      next[i] = { fieldPath, text, provisional: true };
      return next;
    }
  }
  return [...output, { fieldPath, text: delta, provisional: true }];
}

const settle = (output: readonly OutputField[]): readonly OutputField[] =>
  output.some((f) => f.provisional) ? output.map((f) => ({ ...f, provisional: false })) : output;

/** The validated output replaces the live text, in the output's own field order. */
const reconciled = (output: Readonly<Record<string, string>>): readonly OutputField[] =>
  Object.entries(output).map(([fieldPath, text]) => ({ fieldPath, text, provisional: false }));

function flightOf(kind: MessageKind): FlightKind | null {
  switch (kind) {
    case "task":
    case "result":
    case "bounce":
      return "note";
    case "ask":
    case "consult":
      return "plane";
    case "heads-up":
      return "envelope";
    default:
      return null;
  }
}

/* ---------- reducer ---------- */

export function burrowReducer(state: BurrowState, input: BurrowInput): BurrowState {
  if (input.type.startsWith("ui.")) return reduceAction(state, input as BurrowAction);
  const e = input as EngineEvent;

  // Another build's events never touch this one; its `build.started` replaces it.
  if (state.buildId !== null && e.buildId !== state.buildId) {
    if (e.type !== "build.started") return state;
    return apply({ ...initialBurrowState, director: makeDirector(), buildId: e.buildId }, e);
  }
  if (e.seq <= state.lastSeq) return state;
  return apply(state.buildId === null ? { ...state, buildId: e.buildId } : state, e);
}

function reduceAction(s: BurrowState, a: BurrowAction): BurrowState {
  switch (a.type) {
    case "ui.answered": {
      if (!s.question) return s;
      const chat = s.chat.some((m) => m.queued)
        ? s.chat.map((m) => (m.queued ? { ...m, queued: false } : m))
        : s.chat;
      return {
        ...s,
        question: null,
        chat,
        phase: s.phase === "awaiting-answers" ? "building" : s.phase,
      };
    }
    case "ui.bot-left": {
      if (!s.bots[a.botId]) return s;
      const { [a.botId]: _gone, ...bots } = s.bots;
      return { ...s, bots, botIds: s.botIds.filter((id) => id !== a.botId) };
    }
    default:
      return s;
  }
}

function apply(s: BurrowState, e: EngineEvent): BurrowState {
  const next = reduceEvent(s, e);
  return { ...next, lastSeq: e.seq };
}

function reduceEvent(s: BurrowState, e: EngineEvent): BurrowState {
  switch (e.type) {
    case "build.started":
      return { ...s, phase: "building" };
    case "build.awaiting-answers":
      return { ...s, question: { questions: e.questions, seq: e.seq }, phase: "awaiting-answers" };
    case "build.completed":
      return { ...s, phase: "completed", question: null };
    case "build.failed":
      return { ...s, phase: "failed", failReason: e.reason, question: null };

    case "bot.spawned": {
      const rec: BotRec = {
        id: e.botId,
        type: e.botType,
        name: e.name,
        lead: e.lead === true,
        variant: e.variant,
        retiring: false,
        spawnSeq: e.seq,
        lore: [],
        ...(e.persona ? { persona: e.persona } : {}),
      };
      if (e.botType === "director") return { ...s, director: rec };
      const known = s.bots[e.botId];
      return {
        ...s,
        bots: { ...s.bots, [e.botId]: known ? { ...rec, lore: known.lore } : rec },
        botIds: known ? s.botIds : [...s.botIds, e.botId],
      };
    }
    case "bot.retired": {
      const b = s.bots[e.botId];
      if (!b || b.retiring) return s;
      return { ...s, bots: { ...s.bots, [e.botId]: { ...b, retiring: true } } };
    }

    case "director.said":
      return {
        ...s,
        chat: appendCapped(s.chat, { id: `d-${e.seq}`, from: "director", text: e.text }, MAX_CHAT),
      };
    case "customer.message": {
      const entry: ChatEntry = {
        id: `c-${e.seq}`,
        from: "customer",
        text: e.text,
        ...(s.question ? { queued: true } : {}),
        ...(e.botId ? { botId: e.botId } : {}),
      };
      return { ...s, chat: appendCapped(s.chat, entry, MAX_CHAT) };
    }
    case "message.sent":
      return reduceMessage(s, e);

    case "order.queued": {
      const withIt = ensureOrder(s, e.orderId, e.botId);
      return withOrder(withIt, e.orderId, (o) => {
        const { waitReason: _w, retry: _r, reason: _x, ...rest } = o;
        return {
          ...rest,
          botId: e.botId,
          botType: o.botType ?? typeOfBot(s, e.botId),
          state: "queued",
          stalled: false,
          ...(e.slot ? { slot: e.slot } : {}),
          ...(e.waitReason ? { waitReason: e.waitReason } : {}),
        };
      });
    }
    case "order.admitted":
      return withOrder(s, e.orderId, (o) => {
        const { waitReason: _w, ...rest } = o;
        return { ...rest, state: "admitted" };
      });
    case "order.started":
      return withOrder(s, e.orderId, (o) => {
        const { waitReason: _w, retry: _r, reason: _x, ...rest } = o;
        return {
          ...rest,
          state: "running",
          attempt: e.attempt,
          stalled: false,
          stale: false,
          output: [],
        };
      });
    case "order.progress":
      return withOrder(s, e.orderId, (o) =>
        TERMINAL.includes(o.state)
          ? o
          : { ...o, output: appendField(o.output, e.fieldPath, e.textDelta) },
      );
    case "order.completed":
      return withOrder(s, e.orderId, (o) => {
        const { retry: _r, waitReason: _w, ...rest } = o;
        return {
          ...rest,
          state: "completed",
          version: e.version,
          stalled: false,
          output: e.output ? reconciled(e.output) : settle(o.output),
          ...(e.noop ? { noop: e.noop } : {}),
        };
      });
    case "order.failed":
    case "order.rejected":
      return withOrder(s, e.orderId, (o) => {
        const { waitReason: _w, ...rest } = o;
        return {
          ...rest,
          state: e.type === "order.failed" ? "failed" : "rejected",
          reason: e.reason,
          output: settle(o.output),
        };
      });
    case "order.canceled":
    case "order.interrupted":
      return withOrder(s, e.orderId, (o) => {
        const { waitReason: _w, ...rest } = o;
        return {
          ...rest,
          state: e.type === "order.canceled" ? "canceled" : "interrupted",
          output: settle(o.output),
        };
      });
    case "order.stale":
      return withOrder(s, e.orderId, (o) => ({ ...o, stale: true }));
    case "order.stalled":
      return withOrder(s, e.orderId, (o) => ({ ...o, stalled: true }));
    case "order.retrying":
      return withOrder(s, e.orderId, (o) => ({
        ...o,
        retry: { kind: e.kind, delayMs: e.delayMs },
      }));

    case "workbench.versioned":
      return { ...s, workbenchVersion: e.version };
    case "dataset.opened": {
      const opened: DatasetOpened = {
        slug: e.slug,
        botId: e.botId,
        seq: e.seq,
        ...(e.field ? { field: e.field } : {}),
      };
      return withBot({ ...s, opened }, e.botId, (b) =>
        b.lore.includes(e.slug) || b.lore.length >= MAX_LORE_PER_BOT
          ? b
          : { ...b, lore: [...b.lore, e.slug] },
      );
    }
    case "blueprint.patched":
      return {
        ...s,
        patches: appendCapped(
          s.patches,
          { stage: e.stage, path: e.path, value: e.value, ...(e.op ? { op: e.op } : {}) },
          MAX_PATCHES,
        ),
      };
    case "lore.check":
      return {
        ...s,
        lore: {
          version: e.version,
          passed: e.passed,
          errors: e.errors,
          warnings: e.warnings,
          issues: e.issues,
        },
      };
    case "playtest.result":
      return { ...s, playtest: { version: e.version, result: e.result } };

    case "critic.finding": {
      const old = s.findings[e.finding.id];
      const rec: FindingRec = {
        ...e.finding,
        votes: old?.votes ?? {},
        resolved: old?.resolved === true || e.finding.status === "dropped",
      };
      return {
        ...s,
        findings: { ...s.findings, [rec.id]: rec },
        findingIds: old ? s.findingIds : [...s.findingIds, rec.id],
      };
    }
    case "critic.vote": {
      const f = s.findings[e.findingId];
      if (!f) return s;
      return {
        ...s,
        findings: {
          ...s.findings,
          [f.id]: { ...f, votes: { ...f.votes, [e.persona]: e.severity } },
        },
      };
    }
    case "critique.summary": {
      // A finding the last summary listed and this one doesn't has been fixed.
      const kept = new Set(e.critique.items.map((i) => i.findingId));
      let findings = s.findings;
      for (const item of s.critique?.items ?? []) {
        const f = findings[item.findingId];
        if (f && !f.resolved && !kept.has(item.findingId)) {
          findings = { ...findings, [f.id]: { ...f, resolved: true } };
        }
      }
      return { ...s, findings, critique: e.critique };
    }

    case "crew.paused":
      return {
        ...s,
        paused: {
          reason: e.reason,
          ...(e.resumesAt !== undefined ? { resumesAt: e.resumesAt } : {}),
        },
      };
    case "crew.resumed":
      return s.paused ? { ...s, paused: null } : s;
    case "metrics.updated":
      return {
        ...s,
        metrics: {
          criticalPathLen: e.criticalPathLen,
          parallelEfficiency: e.parallelEfficiency,
          queueWaitMs: e.queueWaitMs,
          coordinationShare: e.coordinationShare,
        },
      };
    case "cost.forecast":
      return {
        ...s,
        cost: {
          forecastUsd: e.forecastUsd,
          orders: e.orders,
          warning: e.warning,
          ...(e.capUsd !== undefined ? { capUsd: e.capUsd } : {}),
        },
      };
    case "usage.updated":
      return {
        ...s,
        spentUsd: e.costUsd !== undefined ? s.spentUsd + e.costUsd : s.spentUsd,
        usage: {
          status: e.status,
          ...(e.utilization !== undefined ? { utilization: e.utilization } : {}),
          ...(e.resetsAt !== undefined ? { resetsAt: e.resetsAt } : {}),
        },
      };

    default:
      return s; // the old stage pipeline, and anything newer than this file
  }
}

function reduceMessage(
  s: BurrowState,
  e: Extract<EngineEvent, { type: "message.sent" }>,
): BurrowState {
  const note: Note = {
    seq: e.seq,
    from: e.from,
    to: e.to,
    kind: e.kind,
    text: e.text,
    flight: flightOf(e.kind),
    ...(e.orderId ? { orderId: e.orderId } : {}),
    ...(e.threadId ? { threadId: e.threadId } : {}),
  };
  let next: BurrowState = { ...s, notes: appendCapped(s.notes, note, MAX_NOTES) };
  if (!e.orderId) return next;
  if (e.kind === "task" && e.to !== "customer") {
    next = ensureOrder(next, e.orderId, e.to);
    return withOrder(next, e.orderId, (o) => ({ ...o, task: e.text }));
  }
  if (e.kind === "result") return withOrder(next, e.orderId, (o) => ({ ...o, result: e.text }));
  if (e.kind === "bounce") return withOrder(next, e.orderId, (o) => ({ ...o, bounce: e.text }));
  return next;
}
