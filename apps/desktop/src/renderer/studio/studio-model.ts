/* The studio flow's pure rules (R5): the event feed that holds a build's events until the start answers, the round
   card's drafts and answers, the brief's display rows and "Approve with edits", the account gate on the start screen,
   the budget card's raise steps, the fuzz waiver, and the plain words for IPC refusals. No React, no DOM. */
import {
  type AccountStatus,
  type Brief,
  BriefEdits,
  type BriefField,
  type ClaudeAccount,
  type EngineEvent,
  type ListProjectFilesResponse,
  type Option,
  type ProjectRef,
  type StudioAnswer,
  type StudioQuestion,
} from "@ce/contracts";
import type { BurrowState } from "../burrow/model/burrow-state";
import type { BurrowEventSource } from "../screens/Burrow/burrow-pump";

/* ---------- the event feed ---------- */

export type EventSubscribe = (onEvent: (e: EngineEvent) => void) => () => void;

export interface BuildFeed {
  /** Start keeping every event (a start is on its way; its build id is not known yet). */
  capture(): void;
  /** The Burrow's source for one build: everything kept for it, then the live events. Stable per build id. */
  source(buildId: string): BurrowEventSource;
  dispose(): void;
}

/**
 * The host emits a build's first events while its start is still being answered (main issues the id; the renderer
 * learns it from the reply). The feed keeps events from `capture()` on, per build, so the Burrow sees the whole build.
 * At most `max` events are kept per build (oldest dropped: a pathological stream must not grow without bound).
 */
export function createBuildFeed(subscribe: EventSubscribe, max = 50_000): BuildFeed {
  const logs = new Map<string, EngineEvent[]>();
  const listeners = new Map<string, Set<(e: EngineEvent) => void>>();
  const sources = new Map<string, BurrowEventSource>();
  let capturing = false;
  const unsubscribe = subscribe((e) => {
    if (!capturing && !logs.has(e.buildId)) return;
    let log = logs.get(e.buildId);
    if (!log) {
      log = [];
      logs.set(e.buildId, log);
    }
    log.push(e);
    if (log.length > max) log.splice(0, log.length - max);
    for (const l of listeners.get(e.buildId) ?? []) l(e);
  });
  return {
    capture() {
      capturing = true;
    },
    source(buildId) {
      let src = sources.get(buildId);
      if (src) return src;
      // From now on only this build (and others already kept) are kept.
      capturing = false;
      if (!logs.has(buildId)) logs.set(buildId, []);
      for (const id of [...logs.keys()]) if (id !== buildId && !sources.has(id)) logs.delete(id);
      src = (onEvent) => {
        for (const e of logs.get(buildId) ?? []) onEvent(e);
        let set = listeners.get(buildId);
        if (!set) {
          set = new Set();
          listeners.set(buildId, set);
        }
        set.add(onEvent);
        return () => {
          set?.delete(onEvent);
        };
      };
      sources.set(buildId, src);
      return src;
    },
    dispose() {
      unsubscribe();
      listeners.clear();
      logs.clear();
    },
  };
}

const FEEDS = new WeakMap<object, BuildFeed>();

/**
 * The feed of one event source (`window.ce`) for the renderer's whole life, made on first use and never disposed by
 * a component. WO12.R5-bug1: the Studio screen made its feed per mount and disposed it on unmount; React's StrictMode
 * (development builds: `npm run dev`) mounts, unmounts and mounts again, so the feed was dead before the first
 * build and the Burrow never heard an event (no round card). A screen that mounts late, or again, subscribes through
 * `source(buildId)`, which replays everything kept for that build.
 */
export function feedFor(ce: { onEvent: EventSubscribe }): BuildFeed {
  let feed = FEEDS.get(ce);
  if (!feed) {
    feed = createBuildFeed((cb) => ce.onEvent(cb));
    FEEDS.set(ce, feed);
  }
  return feed;
}

/* ---------- the round card ---------- */

export interface Draft {
  /** Picked option values, in pick order. */
  picked: readonly string[];
  text: string;
  youDecide: boolean;
}

const EMPTY: Draft = Object.freeze({ picked: [], text: "", youDecide: false });

/** The engine's cards preselect their recommended value (DESIGN.md 5: the suggestion is preselected); free ones start empty. */
export function initialDraft(q: StudioQuestion): Draft {
  if (q.kind !== "free" && q.recommended !== undefined)
    return { ...EMPTY, picked: [q.recommended] };
  return EMPTY;
}

/** The card's pick bounds: exactly one when `multi` is null. */
export const pickBounds = (q: StudioQuestion): { min: number; max: number } =>
  q.multi ?? { min: 1, max: 1 };

/** A pick: replaces in a single card, toggles in a multi one (never past `max`); "no sound" stands alone. */
export function togglePick(q: StudioQuestion, d: Draft, value: string): Draft {
  const { max } = pickBounds(q);
  if (max === 1) return { ...d, picked: d.picked[0] === value ? [] : [value], youDecide: false };
  if (d.picked.includes(value)) {
    return { ...d, picked: d.picked.filter((v) => v !== value), youDecide: false };
  }
  if (q.topic === "sound-source") {
    if (value === "none") return { ...d, picked: ["none"], youDecide: false };
    const rest = d.picked.filter((v) => v !== "none");
    return rest.length >= max ? d : { ...d, picked: [...rest, value], youDecide: false };
  }
  return d.picked.length >= max ? d : { ...d, picked: [...d.picked, value], youDecide: false };
}

/** One line, as the engine stores answers and edits (N4: line breaks are stripped). */
const oneLine = (s: string): string =>
  s
    .replace(/[\r\n\t]+/g, " ")
    .replace(/ {2,}/g, " ")
    .trim();

/** The answer a draft gives, or null while it gives none that fits the card. */
export function draftAnswer(q: StudioQuestion, d: Draft): StudioAnswer | null {
  if (d.youDecide) {
    return q.allowYouDecide ? { questionId: q.id, answer: { kind: "you-decide" } } : null;
  }
  const text = oneLine(d.text).slice(0, 500);
  if (d.picked.length > 0) {
    const { min, max } = pickBounds(q);
    if (d.picked.length < min || d.picked.length > max) return null;
    return { questionId: q.id, answer: { kind: "options", values: [...d.picked] } };
  }
  if (q.allowText && text.length > 0) {
    return { questionId: q.id, answer: { kind: "text", value: text } };
  }
  return null;
}

/** The round's answers once every question has one; `missing` counts the ones still open. */
export function roundAnswers(
  questions: readonly StudioQuestion[],
  drafts: Readonly<Record<string, Draft>>,
): { answers: StudioAnswer[] | null; missing: number } {
  const answers: StudioAnswer[] = [];
  for (const q of questions) {
    const a = draftAnswer(q, drafts[q.id] ?? initialDraft(q));
    if (a) answers.push(a);
  }
  const missing = questions.length - answers.length;
  return { answers: missing === 0 ? answers : null, missing };
}

/** A picker's search: label or explanation, case- and accent-insensitive, every word. */
export function filterOptions(options: readonly Option[], query: string): Option[] {
  const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...options];
  return options.filter((o) => {
    const hay = fold(`${o.label} ${o.explain ?? ""} ${o.value}`);
    return words.every((w) => hay.includes(w));
  });
}

/** What a card asks for, in a few words (under the question). */
export function cardHint(q: StudioQuestion): string {
  const { min, max } = pickBounds(q);
  const parts: string[] = [];
  if (q.options.length > 0) {
    parts.push(
      max === 1
        ? "Pick one"
        : min === max
          ? `Pick ${max}`
          : min === 1
            ? `Pick up to ${max}`
            : `Pick ${min} to ${max}`,
    );
  }
  if (q.allowText) parts.push(q.options.length > 0 ? "or write your own" : "Write your answer");
  return parts.join(" ");
}

/* ---------- the brief ---------- */

const ENGINE: Readonly<Record<string, string>> = {
  phaser: "Phaser",
  pixi: "PixiJS",
  three: "Three.js",
  canvas: "Canvas",
};
const ART: Readonly<Record<string, string>> = {
  code: "Drawn in code",
  "ai-image": "AI images",
  uploads: "Your uploads",
};
const SOUND: Readonly<Record<string, string>> = {
  procedural: "Made in code",
  "ai-audio": "AI audio",
  internet: "Free sounds from the internet",
  uploads: "Your uploads",
  none: "No sound",
};
const SCHEME: Readonly<Record<string, string>> = {
  keyboard: "Keyboard",
  mouse: "Mouse",
  gamepad: "Gamepad",
};
const LEVEL: Readonly<Record<string, string>> = {
  short: "Short",
  medium: "Medium",
  long: "Long",
  easy: "Easy",
  normal: "Normal",
  hard: "Hard",
};

/** A slug as words ("copper-heron" → "Copper heron"); the sheet has no dataset at hand. */
function slugWords(slug: string): string {
  const s = slug.replace(/-/g, " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Same words, ignoring case, spacing and a final full stop. */
export function sameWords(a: string, b: string): boolean {
  const norm = (x: string) =>
    oneLine(x)
      .toLowerCase()
      .replace(/[.!]+$/, "");
  return norm(a) === norm(b);
}

/** The controls' summary, plus the schemes it does not already name ("Keyboard controls." stays as it is). */
function controlsText(summary: string, schemes: readonly string[]): string {
  const missing = schemes
    .map((sc) => SCHEME[sc] ?? sc)
    .filter((label) => !summary.toLowerCase().includes(label.toLowerCase()));
  return missing.length ? `${summary} (${missing.join(", ")})` : summary;
}

export interface BriefRow {
  field: BriefField;
  label: string;
  value: string;
  /** The Director chose it (the customer left it to them). */
  director: boolean;
}

/** The sheet's rows after the title and the pitch, in the brief's order. */
export function briefRows(b: Brief): BriefRow[] {
  const row = (field: BriefField, label: string, value: string, decided: string): BriefRow => ({
    field,
    label,
    value,
    director: decided === "director",
  });
  const role = b.playerRole.value;
  const rows = [
    row("coreLoop", "Core loop", b.coreLoop.value, b.coreLoop.decided),
    row("goal", "Goal", b.goal.value, b.goal.decided),
    // One answer can name both (the engine's fallback playbook fills win and lose from one "win-lose" answer):
    // then it is one row, not the same words twice.
    ...(sameWords(b.win.value, b.lose.value)
      ? [row("win", "Win / lose", b.win.value, b.win.decided)]
      : [
          row("win", "Win", b.win.value, b.win.decided),
          row("lose", "Lose", b.lose.value, b.lose.decided),
        ]),
    row(
      "controls",
      "Controls",
      controlsText(b.controls.value.summary, b.controls.value.schemes),
      b.controls.decided,
    ),
    row("tone", "Tone", b.tone.value, b.tone.decided),
    row(
      "playerRole",
      "You play",
      role.kind === "new" ? `Someone new: ${role.description}` : slugWords(role.slug),
      b.playerRole.decided,
    ),
    row(
      "featured",
      "Featuring",
      b.featured.value.length ? b.featured.value.map(slugWords).join(", ") : "Nobody in particular",
      b.featured.decided,
    ),
    row("engine", "Built with", ENGINE[b.engine.value] ?? b.engine.value, b.engine.decided),
    row("art", "Art", b.art.value.map((v) => ART[v] ?? v).join(", "), b.art.decided),
    row("sound", "Sound", b.sound.value.map((v) => SOUND[v] ?? v).join(", "), b.sound.decided),
    row("length", "Length", LEVEL[b.length.value] ?? b.length.value, b.length.decided),
    row(
      "difficulty",
      "Difficulty",
      LEVEL[b.difficulty.value] ?? b.difficulty.value,
      b.difficulty.decided,
    ),
  ];
  if (b.userNotes.length) {
    rows.push(row("userNotes", "Your notes", b.userNotes.join(" · "), "user"));
  }
  return rows;
}

/** The words a brief field had, for the revision diff's labels. */
export const FIELD_LABEL: Readonly<Record<BriefField, string>> = {
  title: "Title",
  pitch: "Pitch",
  coreLoop: "Core loop",
  goal: "Goal",
  win: "Win",
  lose: "Lose",
  tone: "Tone",
  engine: "Built with",
  art: "Art",
  sound: "Sound",
  controls: "Controls",
  length: "Length",
  difficulty: "Difficulty",
  playerRole: "You play",
  featured: "Featuring",
  userNotes: "Your notes",
};

/** The text fields "Approve with edits" offers, with their limits (the brief's own). */
export const EDITABLE: readonly { field: EditableField; label: string; max: number }[] = [
  { field: "title", label: "Title", max: 80 },
  { field: "pitch", label: "Pitch", max: 300 },
  { field: "coreLoop", label: "Core loop", max: 400 },
  { field: "goal", label: "Goal", max: 300 },
  { field: "win", label: "Win", max: 300 },
  { field: "lose", label: "Lose", max: 300 },
  { field: "controls", label: "Controls", max: 300 },
  { field: "tone", label: "Tone", max: 200 },
];
export type EditableField =
  | "title"
  | "pitch"
  | "coreLoop"
  | "goal"
  | "win"
  | "lose"
  | "controls"
  | "tone";

export function editableText(b: Brief, f: EditableField): string {
  switch (f) {
    case "title":
    case "pitch":
      return b[f];
    case "controls":
      return b.controls.value.summary;
    default:
      return b[f].value;
  }
}

/**
 * "Approve with edits": the changed fields (line breaks stripped, N4), each decided by the user, or why not.
 * `edits` is null when nothing changed or an edit breaks the brief's rules (empty, too long).
 */
export function briefEdits(
  b: Brief,
  draft: Readonly<Partial<Record<EditableField, string>>>,
): { edits: BriefEdits | null; changed: EditableField[]; problem?: string } {
  const e: Record<string, unknown> = {};
  const changed: EditableField[] = [];
  for (const { field, label, max } of EDITABLE) {
    const raw = draft[field];
    if (raw === undefined) continue;
    const text = oneLine(raw);
    if (text === oneLine(editableText(b, field))) continue;
    if (text.length === 0) return { edits: null, changed, problem: `${label} can't be empty.` };
    if (text.length > max) {
      return { edits: null, changed, problem: `${label} is at most ${max} characters.` };
    }
    changed.push(field);
    if (field === "title" || field === "pitch") e[field] = text;
    else if (field === "controls") {
      e.controls = { value: { schemes: b.controls.value.schemes, summary: text }, decided: "user" };
    } else e[field] = { value: text, decided: "user" };
  }
  if (changed.length === 0) return { edits: null, changed };
  const parsed = BriefEdits.safeParse(e);
  return parsed.success
    ? { edits: parsed.data, changed }
    : { edits: null, changed, problem: "These edits don't fit the brief's rules." };
}

/* ---------- the account gate (start screen, WO10.5) ---------- */

export type AccountCheck = AccountStatus | "checking" | undefined;

export interface StartGate {
  account: ClaudeAccount | null;
  canBuild: boolean;
  /** Why Build is off, in plain words (none while it is on). */
  reason?: string;
  cue: "go" | "standby" | "off" | "error";
  /** The account's state in two words. */
  state: string;
}

/** The account a build runs on (the pick, else the default, else the first enabled) and whether it can build now. */
export function startGate(o: {
  accounts: readonly ClaudeAccount[];
  defaultId?: string;
  pickedId?: string;
  check: AccountCheck;
}): StartGate {
  const enabled = o.accounts.filter((a) => a.enabled);
  const account =
    enabled.find((a) => a.id === o.pickedId) ??
    enabled.find((a) => a.id === o.defaultId) ??
    enabled[0] ??
    null;
  if (!account) {
    return {
      account: null,
      canBuild: false,
      reason: "Add a Claude account to start building.",
      cue: "off",
      state: "No account",
    };
  }
  const c = o.check;
  if (c === undefined || c === "checking") {
    return {
      account,
      canBuild: false,
      reason: `Checking ${account.displayName}…`,
      cue: "standby",
      state: "Checking…",
    };
  }
  if (!c.installed) {
    return {
      account,
      canBuild: false,
      reason: "Claude Code isn't installed on this computer.",
      cue: "error",
      state: "CLI missing",
    };
  }
  if (c.loggedIn !== true) {
    return {
      account,
      canBuild: false,
      reason: `${account.displayName} is signed out. Sign in from Manage accounts.`,
      cue: "off",
      state: "Signed out",
    };
  }
  return { account, canBuild: true, cue: "go", state: "Signed in" };
}

/* ---------- needs-you: budget and fuzz waiver ---------- */

/** Three raises above what is spent (and above the cap when known), in whole dollars. */
export function raiseSteps(spentUsd: number, hardCapUsd?: number): number[] {
  const base = Math.max(spentUsd, hardCapUsd ?? 0);
  return [2, 5, 10].map((step) => Math.ceil(base) + step);
}

/** Dollars: whole amounts without cents ("$7"), others with them ("$1.17"). */
export const usd = (n: number): string => `$${Number.isInteger(n) ? n : n.toFixed(2)}`;

export interface FuzzWaiver {
  findingId: string;
  claim: string;
  wins: number;
  runs: number;
}

/**
 * A fuzz win waiting for the customer's call (the only way to waive one): the newest open fuzz finding the engine
 * announced (`critic.finding`, persona "fuzz", verified, not dropped). No card while no such finding is known: the
 * id is never guessed.
 */
export function fuzzWaiver(s: BurrowState, waived: ReadonlySet<string>): FuzzWaiver | null {
  const known = [...s.findingIds]
    .reverse()
    .map((id) => s.findings[id])
    .find(
      (x) => x?.persona === "fuzz" && x.status === "verified" && !x.resolved && !waived.has(x.id),
    );
  if (!known) return null;
  const r = s.studio.fuzz?.result;
  return {
    findingId: known.id,
    claim: known.claim,
    wins: r?.wins.length ?? 1,
    runs: r?.runs ?? 1,
  };
}

/* ---------- words and urls ---------- */

const REFUSALS: Readonly<Record<string, string>> = {
  refused: "The studio didn't take that. It may have moved on; look at the board.",
  "unknown-build": "This build isn't running any more.",
  busy: "This game is already open in another build.",
  unsupported: "This build was made by an older studio and can't continue here.",
  "no-kit": "Game building is off in this copy of the app (the game kit is missing).",
  timeout: "The studio didn't answer in time. Try again.",
  stopped: "The studio stopped. Try again.",
  failed: "That didn't work. Try again.",
};

/** Plain words for an IPC rejection: a refusal code's sentence, else main's own message without Electron's prefix. */
export function ipcErrorText(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e);
  const msg = raw
    .replace(/^Error invoking remote method '[^']*': /, "")
    .replace(/^[A-Za-z]*Error: /, "")
    .trim();
  return REFUSALS[msg] ?? (msg.length > 0 && msg.length < 200 ? msg : (REFUSALS.failed ?? ""));
}

/** The board's game page: a play dist on the `ce-game:` scheme (main serves it read-only, C22). */
export function gameFrameUrl(ref: ProjectRef, distKey: string): string {
  return `ce-game://game/${ref.worldId}/${ref.gameId}/${distKey}/index.html`;
}

/**
 * Peek's fallback file for a bot (Z): the newest live file one of its orders wrote, from the game's listing (the
 * screen's recent writes no longer hold it). No earlier version is named, so Peek shows the text whole.
 */
export function newestFileBy(
  files: ListProjectFilesResponse["files"],
  orderIds: ReadonlySet<string>,
): { path: string; hash: string } | undefined {
  let best: ListProjectFilesResponse["files"][number] | undefined;
  for (const f of files) {
    if (f.deleted === true || !orderIds.has(f.by)) continue;
    if (!best || f.version > best.version) best = f;
  }
  return best ? { path: best.path, hash: best.hash } : undefined;
}
