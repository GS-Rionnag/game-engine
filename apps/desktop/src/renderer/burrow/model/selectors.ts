/* Per-component props, read off the Burrow state (see ./burrow-state.ts). Pure functions of the state: call them in
   `useMemo` keyed on the state (or the slice they read) and the screen re-renders only what changed.

   Derived bot state, in priority order:
     retiring    the Director retired it; it plays its exit until the screen sends `ui.bot-left`
     needs-you   Director only: a question card is open, or the crew is paused for quota, sign-in or budget. Those
                 are what the spec reserves the amber for, and the Director is who holds the card and the banner.
                 A customer-started pause is the customer's own doing, so it never asks for them.
     sleeping    the build finished (`build.completed`); after `build.failed` bots are simply idle
     working     it has a running order
     queued      it has a queued, admitted or interrupted order (interrupted ones are re-queued), with the wait reason
                 from `order.queued`; while the crew is paused, the pause is the reason it shows
     idle        otherwise
   The Director's own state never reads "working": it has no order, and the strip only lists it when it needs you. */
import type { BotType, Critique, Persona, Question, Severity, WaitReason } from "@ce/contracts";
import { SEVERITY_RANK } from "@ce/contracts";
import type { BotState } from "../bots/bot-look";
import type { PhaseOrder } from "../controls/phase-model";
import type { ChatMessage } from "../director/chat-model";
import { buildStrip, type CrowdMember, type CrowdStatus } from "../director/crowd-strip-model";
import type { PatchLike } from "../peek/patch-diff";
import type {
  BurrowState,
  DatasetOpened,
  FindingRec,
  Note,
  OrderRec,
  OutputField,
  PauseReason,
} from "./burrow-state";

/* ---------- bots ---------- */

/** Plain words for the queued bot's clock (the contract enum is for machines). */
const WAIT_TEXT: Record<WaitReason, string> = {
  dependency: "waiting on others",
  scope: "area in use",
  quota: "quota",
  memory: "low memory",
  renderer: "renderer busy",
  crew: "crew full",
};

const BUBBLE_CHARS = 160;

/** The newest typed text, short enough for a three-line bubble (the start is cut, never the end). */
function tail(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= BUBBLE_CHARS) return flat;
  const cut = flat.slice(flat.length - BUBBLE_CHARS);
  const space = cut.indexOf(" ");
  return `…${space > 0 && space < 24 ? cut.slice(space + 1) : cut}`;
}

const RUNNING = new Set(["running", "input-required"]);
const WAITING = new Set(["queued", "admitted", "interrupted"]);

interface Agg {
  running?: OrderRec;
  queued?: OrderRec;
}

/** One pass over the orders: each bot's newest running order and first waiting order. */
function aggregate(s: BurrowState): Map<string, Agg> {
  const by = new Map<string, Agg>();
  for (const id of s.orderIds) {
    const o = s.orders[id];
    if (!o) continue;
    const running = RUNNING.has(o.state);
    if (!running && !WAITING.has(o.state)) continue;
    const a: Agg = by.get(o.botId) ?? {};
    by.set(o.botId, a);
    if (running) a.running = o;
    else a.queued ??= o;
  }
  return by;
}

const finished = (s: BurrowState): boolean => s.phase === "completed" || s.phase === "failed";

function directorNeedsYou(s: BurrowState): boolean {
  const r = s.paused?.reason;
  return s.question !== null || r === "quota" || r === "auth" || r === "budget";
}

/** What a pause says about a queued bot's wait. Quota and customer pauses map onto the strip's reasons. */
function pauseWait(s: BurrowState): { text: string; kind?: WaitReason } | null {
  switch (s.paused?.reason) {
    case "quota":
      return { text: WAIT_TEXT.quota, kind: "quota" };
    case "auth":
      return { text: "signed out" };
    case "customer":
      return { text: "crew paused", kind: "crew" };
    case "budget":
      return { text: "at budget" };
    default:
      return null;
  }
}

export interface CrowdBot {
  id: string;
  type: BotType;
  variant: number;
  name: string;
  lead: boolean;
  state: BotState;
  /** Queued only: "quota", "waiting on others", … */
  waitReason?: string;
  /** Queued only: the same reason as the contract's enum (the strip counts by it). */
  waitKind?: WaitReason;
  /** Working only: the newest typed words (≤ 160 chars), else the task note. */
  bubble?: string;
  retiring: boolean;
  /** The screen hatches a bot whose spawnSeq is new to it. */
  spawnSeq: number;
}

function view(s: BurrowState, id: string, agg: Map<string, Agg>): CrowdBot | null {
  const b = id === s.director.id ? s.director : s.bots[id];
  if (!b) return null;
  const a = agg.get(id);
  const base = {
    id: b.id,
    type: b.type,
    variant: b.variant,
    name: b.name,
    lead: b.lead,
    retiring: b.retiring,
    spawnSeq: b.spawnSeq,
  };
  const sleepy: BotState = s.phase === "completed" ? "sleeping" : "idle";
  if (b.retiring) return { ...base, state: "retiring" };
  if (b.type === "director") {
    return { ...base, state: directorNeedsYou(s) ? "needs-you" : finished(s) ? sleepy : "idle" };
  }
  if (finished(s)) return { ...base, state: sleepy };
  if (a?.running) {
    const last = a.running.output.at(-1);
    const words = last ? tail(last.text) : "";
    const bubble = words || (a.running.task ? tail(a.running.task) : "");
    return { ...base, state: "working", ...(bubble ? { bubble } : {}) };
  }
  if (a?.queued) {
    const pause = pauseWait(s);
    const kind = pause
      ? pause.kind
      : a.queued.waitReason
        ? (a.queued.waitReason as WaitReason)
        : undefined;
    const text = pause ? pause.text : kind ? (WAIT_TEXT[kind] ?? kind) : undefined;
    return {
      ...base,
      state: "queued",
      ...(text ? { waitReason: text } : {}),
      ...(kind ? { waitKind: kind } : {}),
    };
  }
  return { ...base, state: "idle" };
}

/** The crowd, in spawn order, without the Director (who has her own pill). Props for `<Bot>`. */
export function crowdBots(s: BurrowState): CrowdBot[] {
  const agg = aggregate(s);
  const out: CrowdBot[] = [];
  for (const id of s.botIds) {
    const v = view(s, id, agg);
    if (v) out.push(v);
  }
  return out;
}

export function directorView(s: BurrowState): CrowdBot {
  // The Director always exists.
  return view(s, s.director.id, new Map()) as CrowdBot;
}

/* ---------- crowd strip ---------- */

const STRIP_STATUS: Partial<Record<BotState, CrowdStatus>> = {
  "needs-you": "needs-you",
  working: "working",
  queued: "queued",
  idle: "idle",
  sleeping: "sleeping",
};

/** Retiring bots are leaving, and the Director counts only while she needs you. */
function stripMembers(s: BurrowState): CrowdMember[] {
  const members: CrowdMember[] = [];
  const dir = directorView(s);
  if (dir.state === "needs-you") members.push({ status: "needs-you" });
  for (const b of crowdBots(s)) {
    const status = STRIP_STATUS[b.state];
    if (!status) continue;
    members.push(b.waitKind ? { status, waitReason: b.waitKind } : { status });
  }
  return members;
}

/** The status strip under the Director pill: `segments` for `<CrowdStrip>`, `needsYou` for the window title. */
export function crowdStrip(s: BurrowState) {
  const members = stripMembers(s);
  return {
    members,
    segments: buildStrip(members),
    needsYou: members.filter((m) => m.status === "needs-you").length,
  };
}

export const needsYouCount = (s: BurrowState): number => crowdStrip(s).needsYou;

/* ---------- Director chat, question card, drawer ---------- */

export const chatMessages = (s: BurrowState): readonly ChatMessage[] => s.chat;

export interface OpenQuestion {
  questions: readonly Question[];
  /** The Director holds the card up. */
  fromBotId: string;
  seq: number;
}

export function openQuestion(s: BurrowState): OpenQuestion | null {
  return s.question
    ? { questions: s.question.questions, fromBotId: s.director.id, seq: s.question.seq }
    : null;
}

/** The latest `dataset.opened`, for `<DatasetDrawer opened>`: each new `seq` plays once. */
export const drawerOpened = (s: BurrowState): DatasetOpened | undefined => s.opened;

/* ---------- messages in flight ---------- */

/** Notes newer than `seq` (the last one the screen flew), oldest first. */
export function notesAfter(s: BurrowState, seq: number): readonly Note[] {
  const i = s.notes.findIndex((n) => n.seq > seq);
  return i < 0 ? [] : s.notes.slice(i);
}

/* ---------- peek panel ---------- */

export interface PeekView {
  bot: {
    id: string;
    type: BotType;
    name: string;
    variant: number;
    lead: boolean;
    state: BotState;
  };
  /** Its running order, else its waiting one, else its newest. */
  order?: {
    id: string;
    task?: string;
    state: OrderRec["state"];
    slot?: OrderRec["slot"];
    waitReason?: string;
    noop?: string;
    stale: boolean;
    reason?: string;
    attempt: number;
    version?: number;
    result?: string;
    bounce?: string;
    stalled: boolean;
  };
  output: readonly OutputField[];
  /** Dataset slugs it read: look them up in the drawer model for the cards. */
  loreSlugs: readonly string[];
  /** The Tinker's blueprint patch as the diff view takes it. */
  patch?: PatchLike;
}

const EMPTY_OUTPUT: readonly OutputField[] = [];

function peekOrder(s: BurrowState, botId: string, agg: Map<string, Agg>): OrderRec | undefined {
  const a = agg.get(botId);
  if (a?.running) return a.running;
  if (a?.queued) return a.queued;
  for (let i = s.orderIds.length - 1; i >= 0; i--) {
    const o = s.orders[s.orderIds[i] as string];
    if (o && o.botId === botId) return o;
  }
  return undefined;
}

function patchOf(s: BurrowState): PatchLike | undefined {
  if (s.patches.length === 0) return undefined;
  const ops: PatchLike["ops"][number][] = [];
  for (const p of s.patches) {
    if (p.op === "remove") {
      const dot = p.path.lastIndexOf(".");
      ops.push(
        dot < 0
          ? { op: "remove", field: p.path, ids: [] }
          : { op: "remove", field: p.path.slice(0, dot), ids: [p.path.slice(dot + 1)] },
      );
    } else {
      ops.push({ op: "set", field: p.path, value: p.value });
    }
  }
  return { slot: "blueprint", ops };
}

export function peekFor(s: BurrowState, botId: string): PeekView | null {
  const agg = aggregate(s);
  const b = view(s, botId, agg);
  const rec = botId === s.director.id ? s.director : s.bots[botId];
  if (!b || !rec) return null;
  const o = peekOrder(s, botId, agg);
  const patch = rec.type === "tinker" ? patchOf(s) : undefined;
  return {
    bot: { id: b.id, type: b.type, name: b.name, variant: b.variant, lead: b.lead, state: b.state },
    ...(o
      ? {
          order: {
            id: o.id,
            state: o.state,
            attempt: o.attempt,
            stale: o.stale,
            stalled: o.stalled,
            ...(o.task !== undefined ? { task: o.task } : {}),
            ...(o.slot ? { slot: o.slot } : {}),
            ...(o.waitReason ? { waitReason: o.waitReason } : {}),
            ...(o.noop !== undefined ? { noop: o.noop } : {}),
            ...(o.reason !== undefined ? { reason: o.reason } : {}),
            ...(o.version !== undefined ? { version: o.version } : {}),
            ...(o.result !== undefined ? { result: o.result } : {}),
            ...(o.bounce !== undefined ? { bounce: o.bounce } : {}),
          },
        }
      : {}),
    output: o?.output ?? EMPTY_OUTPUT,
    loreSlugs: rec.lore,
    ...(patch ? { patch } : {}),
  };
}

/* ---------- phase rail, cost, pause ---------- */

/** Every order but the Director's own, for `buildPhases`. */
export function phaseOrders(s: BurrowState): PhaseOrder[] {
  const out: PhaseOrder[] = [];
  for (const id of s.orderIds) {
    const o = s.orders[id];
    if (!o) continue;
    const botType = o.botType ?? s.bots[o.botId]?.type;
    if (!botType || botType === "director") continue;
    out.push({ botType, state: o.state, ...(o.slot ? { slot: o.slot } : {}) });
  }
  return out;
}

export interface CostView {
  forecastUsd: number;
  capUsd?: number;
  /** Orders in the forecast. */
  orders: number;
  /** The one-time warning, for `<CrewControls warn>`; the host dismisses it. */
  warn: "cap" | "orders" | null;
  /** Dollars spent so far: the sum of the per-call costs the engine reports on `usage.updated`. */
  spentUsd: number;
  /** The subscription window's utilisation (0–1), when the CLI reports it. */
  utilization?: number;
}

export function costView(s: BurrowState): CostView {
  const c = s.cost;
  const warn = !c?.warning
    ? null
    : c.capUsd !== undefined && c.forecastUsd > c.capUsd
      ? "cap"
      : "orders";
  return {
    forecastUsd: c?.forecastUsd ?? 0,
    orders: c?.orders ?? 0,
    spentUsd: s.spentUsd,
    warn,
    ...(c?.capUsd !== undefined ? { capUsd: c.capUsd } : {}),
    ...(s.usage?.utilization !== undefined ? { utilization: s.usage.utilization } : {}),
  };
}

/** For `<CrewControls paused>`. */
export function pauseView(s: BurrowState): { reason: PauseReason; resumesAt?: number } | null {
  return s.paused;
}

/* ---------- critics' corner ---------- */

interface FindingView extends FindingRec {
  /** The median of the critics' votes (the upper middle on a tie), else the finding's own severity. */
  medianSeverity: Severity;
}

export interface CriticsView {
  findings: FindingView[];
  /** The newest quip of each critic, first-seen order: what fills the critics' bubbles. Keyed by the bot that
      spawned with the persona; `botId` is absent while no such bot has spawned. */
  quips: { botId?: string; persona: Persona; quip: string; findingId: string }[];
  /** The Director's latest critique (top ≤ 5). */
  critique: Critique | null;
  /** The grumbles meter: open findings drain as fixes land or the engine drops them. */
  grumbles: { open: number; resolved: number; total: number };
  lore: BurrowState["lore"];
  playtest: BurrowState["playtest"];
  workbenchVersion: number;
}

const ORDER_OF_SEVERITY: readonly Severity[] = ["nit", "minor", "major", "blocker"];

function medianOf(f: FindingRec): Severity {
  const votes = Object.values(f.votes);
  if (votes.length === 0) return f.severity;
  const ranks = votes.map((v) => SEVERITY_RANK[v]).sort((a, b) => a - b);
  const mid = ranks[Math.floor(ranks.length / 2)] ?? 0;
  return ORDER_OF_SEVERITY[mid] ?? f.severity;
}

export function criticsView(s: BurrowState): CriticsView {
  const findings: FindingView[] = [];
  const quips = new Map<
    string,
    { botId?: string; persona: Persona; quip: string; findingId: string }
  >();
  const botOf = new Map<Persona, string>();
  for (const id of s.botIds) {
    const persona = s.bots[id]?.persona;
    if (persona && !botOf.has(persona)) botOf.set(persona, id);
  }
  let resolved = 0;
  for (const id of s.findingIds) {
    const f = s.findings[id];
    if (!f) continue;
    findings.push({ ...f, medianSeverity: medianOf(f) });
    if (f.resolved) resolved++;
    const botId = botOf.get(f.persona);
    quips.set(botId ?? `persona:${f.persona}`, {
      ...(botId ? { botId } : {}),
      persona: f.persona,
      quip: f.quip,
      findingId: f.id,
    });
  }
  return {
    findings,
    quips: [...quips.values()],
    critique: s.critique,
    grumbles: { open: findings.length - resolved, resolved, total: findings.length },
    lore: s.lore,
    playtest: s.playtest,
    workbenchVersion: s.workbenchVersion,
  };
}
