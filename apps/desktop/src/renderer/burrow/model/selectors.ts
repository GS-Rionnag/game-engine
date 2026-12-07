/* Per-component props, read off the Burrow state (see ./burrow-state.ts). Pure functions of the state: call them in
   `useMemo` keyed on the state (or the slice they read) and the screen re-renders only what changed.

   Derived bot state, in priority order:
     done        the Director retired it after its last order completed: a happy moment, then home (until `ui.bot-left`)
     retiring    the Director retired it otherwise; it plays its exit until the screen sends `ui.bot-left`
     needs-you   Director only: a question round or a brief waits for you, or the crew is paused for quota, sign-in or budget. Those
                 are what the spec reserves the amber for, and the Director is who holds the card and the banner.
                 A customer-started pause is the customer's own doing, so it never asks for them.
     sleeping    the build finished (`build.completed`); after `build.failed` bots are simply idle
     working     it has a running order
     queued      it has a queued, admitted or interrupted order (interrupted ones are re-queued), with the wait reason
                 from `order.queued`; while the crew is paused, the pause is the reason it shows
     failed      nothing is lined up and its newest order failed or was rejected
     idle        otherwise
   The Director's own state never reads "working": it has no order, and the strip only lists it when it needs you. */
import type {
  BotType,
  BriefDiff,
  BriefField,
  BriefRecord,
  BuildMode,
  Critique,
  Diagnostic,
  FuzzResult,
  GameJson,
  Persona,
  ProofResult,
  Severity,
  StudioAnswer,
  StudioQuestion,
  WaitReason,
} from "@ce/contracts";
import { foldKey, SEVERITY_RANK } from "@ce/contracts";
import type { BotState } from "../bots/bot-look";
import type { PhaseOrder } from "../controls/phase-model";
import type { ChatMessage } from "../director/chat-model";
import { buildStrip, type CrowdMember, type CrowdStatus } from "../director/crowd-strip-model";
import type {
  AssetRec,
  BuildRec,
  BurrowState,
  DatasetOpened,
  DesignModule,
  FileRec,
  FindingRec,
  Note,
  OrderRec,
  OutputField,
  PauseReason,
  WriteRec,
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

/** A work bubble holds three lines of 12.5 px italic serif at 172 px wide: about 72 characters. */
export const BUBBLE_CHARS = 72;

/**
 * The newest typed text, short enough for a three-line bubble: the start is cut (never the end, the newest words), at a
 * word boundary, and marked with "…". A single word longer than the bubble keeps its tail.
 */
export function tail(text: string, max = BUBBLE_CHARS): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(flat.length - (max - 1));
  const space = cut.indexOf(" ");
  return `…${space >= 0 && space < cut.length - 1 ? cut.slice(space + 1) : cut}`;
}

const RUNNING = new Set(["running", "input-required"]);
const WAITING = new Set(["queued", "admitted", "interrupted"]);

interface Agg {
  running?: OrderRec;
  queued?: OrderRec;
  /** Its newest order of any state. */
  last?: OrderRec;
}

const FAILED = new Set(["failed", "rejected"]);

/** One pass over the orders: each bot's newest running order, first waiting order and newest order. */
function aggregate(s: BurrowState): Map<string, Agg> {
  const by = new Map<string, Agg>();
  for (const id of s.orderIds) {
    const o = s.orders[id];
    if (!o) continue;
    const a: Agg = by.get(o.botId) ?? {};
    by.set(o.botId, a);
    a.last = o;
    const running = RUNNING.has(o.state);
    if (!running && !WAITING.has(o.state)) continue;
    if (running) a.running = o;
    else a.queued ??= o;
  }
  return by;
}

const finished = (s: BurrowState): boolean => s.phase === "completed" || s.phase === "failed";

function directorNeedsYou(s: BurrowState): boolean {
  const r = s.paused?.reason;
  // Studio: a question round waits for answers, or a brief (or revision) waits for approval.
  return r === "quota" || r === "auth" || r === "budget" || chatHold(s) !== null;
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
  /** Working only: the newest typed words (≤ BUBBLE_CHARS, cut at a word with "…"), else the task note. */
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
  if (b.retiring)
    return { ...base, state: a?.last?.state === "completed" && !a.running ? "done" : "retiring" };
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
  if (a?.last && FAILED.has(a.last.state)) return { ...base, state: "failed" };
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

/* ---------- Director chat, drawer ---------- */

/**
 * What holds the customer's chat messages: an open question round, or a brief (or revision) waiting for approval. The
 * engine answers neither until the customer does, so the chat says so. A finished build holds nothing.
 */
export function chatHold(s: BurrowState): "question" | "brief" | null {
  if (finished(s)) return null;
  const round = s.studio.rounds.at(-1);
  if (round !== undefined && round.answers === undefined) return "question";
  return s.studio.brief.proposed !== null ? "brief" : null;
}

export const chatMessages = (s: BurrowState): readonly ChatMessage[] => s.chat;

/** The latest `dataset.opened`, for `<DatasetDrawer opened>`: each new `seq` plays once. */
export const drawerOpened = (s: BurrowState): DatasetOpened | undefined => s.opened;

/* ---------- messages in flight ---------- */

/** Notes newer than `seq` (the last one the screen flew), oldest first. */
const NO_NOTES: readonly Note[] = Object.freeze([]);

export function notesAfter(s: BurrowState, seq: number): readonly Note[] {
  const i = s.notes.findIndex((n) => n.seq > seq);
  return i < 0 ? NO_NOTES : s.notes.slice(i);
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
    /** Studio: the path globs it may write. */
    writes?: readonly string[];
    waitReason?: string;
    noop?: string;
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

export function peekFor(s: BurrowState, botId: string): PeekView | null {
  const agg = aggregate(s);
  const b = view(s, botId, agg);
  const rec = botId === s.director.id ? s.director : s.bots[botId];
  if (!b || !rec) return null;
  const o = peekOrder(s, botId, agg);
  return {
    bot: { id: b.id, type: b.type, name: b.name, variant: b.variant, lead: b.lead, state: b.state },
    ...(o
      ? {
          order: {
            id: o.id,
            state: o.state,
            attempt: o.attempt,
            stalled: o.stalled,
            ...(o.task !== undefined ? { task: o.task } : {}),
            ...(o.writes?.length ? { writes: o.writes } : {}),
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
  };
}

/* ---------- phase rail, cost, pause ---------- */

/**
 * Every order but the Director's own, for `buildPhases`, plus the Director's two customer turns built from the studio
 * events (nothing emits a plan line yet): one Questions line per round (`questions.asked`: running until
 * `questions.answered`) and one Brief line (running while a proposal waits, done once approved).
 */
export function phaseOrders(s: BurrowState): PhaseOrder[] {
  const out: PhaseOrder[] = [];
  for (const r of s.studio.rounds)
    out.push({
      botType: "director",
      plan: "questions",
      state: r.answers === undefined && !finished(s) ? "running" : "completed",
    });
  const { proposed, approved } = s.studio.brief;
  if (proposed && !finished(s)) out.push({ botType: "director", plan: "brief", state: "running" });
  else if (approved) out.push({ botType: "director", plan: "brief", state: "completed" });
  for (const id of s.orderIds) {
    const o = s.orders[id];
    if (!o) continue;
    const botType = o.botType ?? s.bots[o.botId]?.type;
    if (!botType || botType === "director") continue;
    out.push({ botType, state: o.state });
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
    workbenchVersion: s.workbenchVersion,
  };
}

/* ---------- studio: the source panel (files, write pulses, open files) ---------- */

export interface FileRow {
  /** Unique within the tree (`dir:` or `file:` + the folded path): a React key. */
  id: string;
  kind: "dir" | "file";
  /** The path as written; a folder's is its first file's spelling of it. */
  path: string;
  /** The last segment. */
  name: string;
  depth: number;
  /** Files only. */
  file?: FileRec;
  /** Folders only: live files at or below it. */
  fileCount?: number;
}

interface TreeNode {
  name: string;
  path: string;
  file?: FileRec;
  children: Map<string, TreeNode>;
  count: number;
}

const byKey = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function emitRows(node: TreeNode, depth: number, out: FileRow[]): void {
  const entries: { key: string; dir: boolean; node: TreeNode }[] = [];
  for (const [key, child] of node.children) {
    if (child.children.size > 0) entries.push({ key, dir: true, node: child });
    if (child.file) entries.push({ key, dir: false, node: child });
  }
  entries.sort((a, b) => (a.dir === b.dir ? byKey(a.key, b.key) : a.dir ? -1 : 1));
  for (const { dir, node: child } of entries) {
    if (dir) {
      out.push({
        id: `dir:${foldKey(child.path)}`,
        kind: "dir",
        path: child.path,
        name: child.name,
        depth,
        fileCount: child.count,
      });
      emitRows(child, depth + 1, out);
    } else if (child.file) {
      out.push({
        id: `file:${foldKey(child.file.path)}`,
        kind: "file",
        path: child.file.path,
        name: child.name,
        depth,
        file: child.file,
      });
    }
  }
}

/**
 * The file tree for the source panel: live files only (a deleted file is a tombstone and leaves the tree), as flat rows
 * depth-first. At each level folders come first, then files, each sorted by folded name; folders that differ only in
 * case are one folder. Cached per `state.studio.files` object (the same array comes back until a file changes), so
 * per-frame readers cost a lookup; treat it as read-only.
 */
const TREES = new WeakMap<object, readonly FileRow[]>();
const LIVE_COUNTS = new WeakMap<object, number>();

export function fileTree(s: BurrowState): readonly FileRow[] {
  const cached = TREES.get(s.studio.files);
  if (cached) return cached;
  const rows = buildTree(s);
  TREES.set(s.studio.files, rows);
  return rows;
}

function buildTree(s: BurrowState): readonly FileRow[] {
  const root: TreeNode = { name: "", path: "", children: new Map(), count: 0 };
  const live = Object.keys(s.studio.files)
    .sort(byKey)
    .flatMap((key) => {
      const f = s.studio.files[key];
      return f && !f.deleted ? [{ key, f }] : [];
    });
  for (const { key, f } of live) {
    const names = f.path.split("/");
    const folded = key.split("/");
    let node = root;
    for (const [i, seg] of folded.entries()) {
      let child = node.children.get(seg);
      if (!child) {
        child = {
          name: names[i] ?? seg,
          path: names.slice(0, i + 1).join("/"),
          children: new Map(),
          count: 0,
        };
        node.children.set(seg, child);
      }
      child.count++;
      node = child;
    }
    node.file = f;
  }
  const rows: FileRow[] = [];
  emitRows(root, 0, rows);
  return Object.freeze(rows);
}

/** A file's record by any spelling of its path (a deleted file's has `deleted: true`). */
export const fileOf = (s: BurrowState, path: string): FileRec | undefined =>
  s.studio.files[foldKey(path)];

export function liveFileCount(s: BurrowState): number {
  const cached = LIVE_COUNTS.get(s.studio.files);
  if (cached !== undefined) return cached;
  let n = 0;
  for (const f of Object.values(s.studio.files)) if (!f.deleted) n++;
  LIVE_COUNTS.set(s.studio.files, n);
  return n;
}

/** The last ≤ 50 writes and deletes, oldest first (what write pulses and the chips' flights read). */
export const recentWrites = (s: BurrowState): readonly WriteRec[] => s.studio.recentWrites;

/** Writes newer than `seq` (the last one the screen pulsed), oldest first. */
const NO_WRITES: readonly WriteRec[] = Object.freeze([]);

export function writesAfter(s: BurrowState, seq: number): readonly WriteRec[] {
  const i = s.studio.recentWrites.findIndex((w) => w.seq > seq);
  if (i < 0) return NO_WRITES;
  return i === 0 ? s.studio.recentWrites : s.studio.recentWrites.slice(i);
}

/** The file a bot has open now, or null. */
export const openFileOf = (s: BurrowState, botId: string): string | null =>
  s.studio.openFiles[botId]?.path ?? null;

/* ---------- studio: question rounds and the brief ---------- */

export interface RoundView {
  n: number;
  /** The seq of `questions.asked`: each new value plays the card's entrance once. */
  seq: number;
  questions: readonly StudioQuestion[];
  answers?: readonly StudioAnswer[];
  /** Waiting for the customer's answers. */
  open: boolean;
}

/** The newest question round (open until answered), or null before the first. */
export function currentRound(s: BurrowState): RoundView | null {
  const r = s.studio.rounds.at(-1);
  if (!r) return null;
  return {
    n: r.n,
    seq: r.seq,
    questions: r.questions,
    ...(r.answers ? { answers: r.answers } : {}),
    open: r.answers === undefined,
  };
}

export interface BriefSheet {
  /** "proposed": a brief or revision waits for approval; "approved": nothing waits; "none": no brief yet. */
  status: "none" | "proposed" | "approved";
  /** What the sheet shows: the waiting proposal, else the approved record (null if it was never seen). */
  record: BriefRecord | null;
  version: number | null;
  /** A revision's diff against the approved version (a proposal only). */
  diff?: BriefDiff;
  /** A proposal waits while an earlier version is approved: new maker orders are blocked until it is approved. */
  isRevision: boolean;
  needsApproval: boolean;
  approvedVersion: number | null;
  /** The fields the customer changed when approving the shown version (approved only). */
  editedFields: readonly BriefField[];
}

const NO_FIELDS: readonly BriefField[] = Object.freeze([]);

export function briefSheet(s: BurrowState): BriefSheet {
  const { proposed, approved } = s.studio.brief;
  const approvedVersion = approved?.version ?? null;
  if (proposed) {
    return {
      status: "proposed",
      record: proposed.record,
      version: proposed.record.version,
      ...(proposed.diff ? { diff: proposed.diff } : {}),
      isRevision: approved !== null,
      needsApproval: true,
      approvedVersion,
      editedFields: proposed.record.editedFields ?? NO_FIELDS,
    };
  }
  if (approved) {
    return {
      status: "approved",
      record: approved.record,
      version: approved.version,
      isRevision: false,
      needsApproval: false,
      approvedVersion,
      editedFields: approved.editedFields,
    };
  }
  return {
    status: "none",
    record: null,
    version: null,
    isRevision: false,
    needsApproval: false,
    approvedVersion: null,
    editedFields: NO_FIELDS,
  };
}

/* ---------- studio: design, game, assets, reruns ---------- */

const NO_MODULES: readonly DesignModule[] = Object.freeze([]);

export const designModules = (s: BurrowState): readonly DesignModule[] =>
  s.studio.design?.modules ?? NO_MODULES;

export const studioGame = (s: BurrowState): GameJson | null => s.studio.game;

export const assetList = (s: BurrowState): readonly AssetRec[] => s.studio.assets;

const NO_PATHS: readonly string[] = Object.freeze([]);

/** How often an order re-ran on fresh files, and the paths that went stale the last time. */
const NO_RERUNS = Object.freeze({ count: 0, stalePaths: NO_PATHS });

export function rerunsOf(
  s: BurrowState,
  orderId: string,
): { count: number; stalePaths: readonly string[] } {
  const o = s.orders[orderId];
  return o && o.reruns > 0 ? { count: o.reruns, stalePaths: o.stalePaths ?? NO_PATHS } : NO_RERUNS;
}

/* ---------- studio: build, proof, fuzz, strings ---------- */

export interface BuildStatus {
  state: "none" | "ok" | "failing";
  mode: BuildMode | null;
  errors: number;
  warnings: number;
  durationMs: number;
  truncated: boolean;
  /** The first ≤ 50 diagnostics. */
  diagnostics: readonly Diagnostic[];
  dist?: { key: string; bytes: number };
  seq: number | null;
  /** A file under src/, assets/, sounds/ or game.json changed after this build: it is of older sources. */
  stale: boolean;
}

const NO_DIAGNOSTICS: readonly Diagnostic[] = Object.freeze([]);
const NO_BUILD: BuildStatus = Object.freeze({
  state: "none",
  mode: null,
  errors: 0,
  warnings: 0,
  durationMs: 0,
  truncated: false,
  diagnostics: NO_DIAGNOSTICS,
  seq: null,
  stale: false,
});
const BUILD_MODES: readonly BuildMode[] = ["test", "play", "export"];

/** The newest build result, or the newest of one `mode`. */
export function buildStatus(s: BurrowState, mode?: BuildMode): BuildStatus {
  let rec = mode ? s.studio.builds[mode] : undefined;
  if (!mode) {
    for (const m of BUILD_MODES) {
      const r = s.studio.builds[m];
      if (r && (!rec || r.seq > rec.seq)) rec = r;
    }
  }
  if (!rec) return NO_BUILD;
  return {
    state: rec.ok ? "ok" : "failing",
    mode: rec.mode,
    errors: rec.errors,
    warnings: rec.warnings,
    durationMs: rec.durationMs,
    truncated: rec.truncated,
    diagnostics: rec.diagnostics,
    seq: rec.seq,
    stale: s.studio.buildInputSeq > rec.seq,
    ...(rec.dist ? { dist: rec.dist } : {}),
  };
}

/**
 * A proof, fuzz or text check is stale when its own key no longer matches the newest test build (another dist, or none:
 * the build failed), or when a build input was written after the check or after that build.
 */
function checkStale(
  s: BurrowState,
  ownSeq: number,
  keyMoved: (test: BuildRec) => boolean,
): boolean {
  const test = s.studio.builds.test;
  const inputs = s.studio.buildInputSeq;
  return inputs > ownSeq || (test !== undefined && (inputs > test.seq || keyMoved(test)));
}

export interface ProofStatus {
  state: "none" | "passed" | "failed";
  verdict?: ProofResult["verdict"];
  /** The engine re-checked the last passed route on a new dist instead of ordering another tester. */
  recheck: boolean;
  /** The proof is of an older test dist than the newest test build. */
  stale: boolean;
  result: ProofResult | null;
  seq: number | null;
}

const NO_PROOF: ProofStatus = Object.freeze({
  state: "none",
  recheck: false,
  stale: false,
  result: null,
  seq: null,
});

export function proofStatus(s: BurrowState): ProofStatus {
  const p = s.studio.proof;
  if (!p) return NO_PROOF;
  return {
    state: p.result.passed ? "passed" : "failed",
    verdict: p.result.verdict,
    recheck: p.result.recheckOf !== undefined,
    stale: checkStale(s, p.seq, (t) => t.dist?.key !== p.result.key),
    result: p.result,
    seq: p.seq,
  };
}

export interface FuzzStatus {
  /** Failed = crashes or stuck runs. Wins do not fail a fuzz: they are findings. */
  state: "none" | "passed" | "failed";
  runs: number;
  crashes: number;
  stuck: number;
  /** Random play that won: the win check is suspect. */
  wins: number;
  stale: boolean;
  result: FuzzResult | null;
  seq: number | null;
}

const NO_FUZZ: FuzzStatus = Object.freeze({
  state: "none",
  runs: 0,
  crashes: 0,
  stuck: 0,
  wins: 0,
  stale: false,
  result: null,
  seq: null,
});

export function fuzzStatus(s: BurrowState): FuzzStatus {
  const f = s.studio.fuzz;
  if (!f) return NO_FUZZ;
  const r = f.result;
  return {
    state: r.passed ? "passed" : "failed",
    runs: r.runs,
    crashes: r.crashes.length,
    stuck: r.stuck.length,
    wins: r.wins.length,
    stale: checkStale(s, f.seq, (t) => t.dist?.key !== r.key),
    result: r,
    seq: f.seq,
  };
}

export interface StringsStatus {
  state: "none" | "checked";
  /** Strings extracted from the code, and text entries the proof replay captured. */
  extracted: number;
  captured: number;
  /** The check ran on an older project key than the newest test build. */
  stale: boolean;
  seq: number | null;
}

const NO_STRINGS: StringsStatus = Object.freeze({
  state: "none",
  extracted: 0,
  captured: 0,
  stale: false,
  seq: null,
});

export function stringsStatus(s: BurrowState): StringsStatus {
  const c = s.studio.strings;
  if (!c) return NO_STRINGS;
  return {
    state: "checked",
    extracted: c.extracted,
    captured: c.captured,
    stale: checkStale(s, c.seq, (t) => t.key !== c.key),
    seq: c.seq,
  };
}
