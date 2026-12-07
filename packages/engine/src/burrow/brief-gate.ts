/**
 * The brief gate (WO12.B2, Phase N §2.3): pure checks on question rounds, answers, brief proposals and approvals. The
 * reducer (`state.ts`) refuses an action these refuse; B4's validate reuses them to reject a Director turn up front.
 * Pure: no I/O; never throws on any input; inputs are never mutated.
 *
 * - **Rounds.** One round is open at a time; rounds are numbered 1, 2, … in order. Free questions may not take an id
 *   starting `card-` (it would collide with an engine card); a card's id is always `card-<topic>`. `buildRound` turns
 *   the Director's `AskStudio` into a round, building each card from the `CardContext` (so "ai-image" only with a
 *   Codex sign-in, "ai-audio" only with a key, never "you decide" on the engine).
 * - **Propose.** No round open. Every REQUIRED_TOPIC answered — once a brief is approved (or imported by a remix) the
 *   approved brief answers every topic and only rounds answered after that approval count, so a customer's edits
 *   stand until a later round changes them; `briefMatchesAnswers` empty, every slug offered by a card (or already in
 *   the approved brief), art/sound sources offered by the latest card for that topic, the engine picked by the user.
 * - **Provenance (Z-L1).** The engine, not the model, marks each field's `decided`: `stampDecided` sets it from the
 *   answers ledger (the user's pick → "user", "you decide" → "director", a field not re-asked keeps the approved
 *   brief's mark, the engine is always the user's) before the checks run. A brief is never refused over a mark; it is
 *   refused when its values CONTRADICT an answer (the user picked "someone new" and the brief names a character…).
 * - **"You decide" on a picker (Z-L1).** When the latest `featured` (or `player-role`) answer is "you decide", the
 *   Director may name any entity of the world (`worldSlugs`, checked against the dataset by `validate.ts`), not only
 *   the card's options. An id the world doesn't know is still refused.
 * - **Origin.** Studio answers, approvals and imports come from the host only (state.ts enforces the first and last).
 * - **Approve.** Host origin only, the pending proposal only. "Approve with edits": the edited fields become
 *   `decided: "user"`; schema, slug and source checks run, topic coverage does not.
 * - **Orders (WO12.B4).** `orderGateProblem`: before the first approval only Archivist orders; a pending revision
 *   blocks every other new order. `validate.ts` calls it per Director order; the reducer must call it on every studio
 *   `order.create` too (engine-origin orders bypass validate).
 */
import {
  type AskStudio,
  BRIEF_FIELDS,
  Brief,
  BriefEdits,
  type BriefField,
  type BriefRecord,
  briefMatchesAnswers,
  buildEnumCard,
  CardContext,
  type Decided,
  type EnumTopic,
  QuestionRound,
  type QuestionTopic,
  REQUIRED_TOPICS,
  type RequiredTopic,
  type StudioAnswer,
  type StudioQuestion,
} from "@ce/contracts";
import type { JournalOrigin, Workbench } from "./types";

/** Why the gate refused. @public */
export type BriefGateCode =
  // rounds and answers
  | "invalid-round"
  | "invalid-context"
  | "round-number"
  | "round-open"
  | "card-id"
  | "no-round"
  | "round-answered"
  | "invalid-answers"
  // propose
  | "invalid-brief"
  | "topic-unanswered"
  | "mismatch"
  | "unknown-slug"
  | "source-unavailable"
  | "engine-not-user"
  // approve
  | "not-host"
  | "no-such-version"
  | "not-proposed"
  | "invalid-edits"
  // orders (WO12.B4)
  | "brief-not-approved"
  | "revision-pending";

/** @public */
export interface BriefGateReason {
  code: BriefGateCode;
  message: string;
}

/** Free question ids may not start with it: engine cards are `card-<topic>`. */
const CARD_ID_PREFIX = "card-";

const reason = (code: BriefGateCode, message: string): BriefGateReason => ({
  code,
  message: message.length <= 300 ? message : `${message.slice(0, 299)}…`,
});

const firstIssue = (e: { issues: readonly { message: string; path: PropertyKey[] }[] }): string => {
  const i = e.issues[0];
  if (!i) return "invalid";
  return i.path.length ? `${i.path.map(String).join(".")}: ${i.message}` : i.message;
};

const roundsOf = (wb: Workbench): readonly QuestionRound[] => wb.questions?.rounds ?? [];

// ── rounds ──────────────────────────────────────────────────────────────────────────────────────

/** The id rule for one question: free → never `card-…`; a card → exactly `card-<topic>`. */
function idProblem(q: StudioQuestion): BriefGateReason | null {
  if (q.kind === "free") {
    return q.id.startsWith(CARD_ID_PREFIX)
      ? reason("card-id", `Free question "${q.id}" may not start with "${CARD_ID_PREFIX}"`)
      : null;
  }
  return q.id === `${CARD_ID_PREFIX}${q.topic}`
    ? null
    : reason("card-id", `The ${q.topic} card must have the id "${CARD_ID_PREFIX}${q.topic}"`);
}

/**
 * What is wrong with asking `round` next (empty = fine): a valid unanswered round, numbered after the asked ones,
 * no round still open, the id rules.
 */
export function roundProblems(wb: Workbench, round: unknown): BriefGateReason[] {
  const parsed = QuestionRound.safeParse(round);
  if (!parsed.success) return [reason("invalid-round", firstIssue(parsed.error))];
  const r = parsed.data;
  if (r.answers !== undefined) return [reason("invalid-round", "A round is asked without answers")];
  const rounds = roundsOf(wb);
  if (rounds.some((x) => x.answers === undefined)) {
    return [reason("round-open", "A question round is still open")];
  }
  if (r.n !== rounds.length + 1) {
    return [reason("round-number", `The next round is ${rounds.length + 1}, not ${r.n}`)];
  }
  return r.questions.map(idProblem).filter((x): x is BriefGateReason => x !== null);
}

/**
 * What is wrong with the Director's studio ask now (empty = fine): no round may be open, and no free question may
 * take an engine card's id. The cards themselves are built (and checked again) by `buildRound` with the context.
 */
export function studioAskProblems(wb: Workbench, ask: AskStudio): BriefGateReason[] {
  if (roundsOf(wb).some((x) => x.answers === undefined)) {
    return [reason("round-open", "A question round is still open; wait for its answers")];
  }
  return ask.questions.map(idProblem).filter((x): x is BriefGateReason => x !== null);
}

/**
 * The next round from the Director's ask: its free questions in order, then one engine-built card per topic. The
 * context decides which sources the art and sound cards offer.
 */
export function buildRound(
  wb: Workbench,
  ask: AskStudio,
  ctx: CardContext,
): { ok: true; round: QuestionRound } | { ok: false; reasons: BriefGateReason[] } {
  const context = CardContext.safeParse(ctx);
  if (!context.success) {
    return { ok: false, reasons: [reason("invalid-context", firstIssue(context.error))] };
  }
  const questions: StudioQuestion[] = [
    ...ask.questions,
    ...ask.cards.map((t: EnumTopic) => buildEnumCard(t, context.data)),
  ];
  const round = { n: roundsOf(wb).length + 1, questions };
  const reasons = roundProblems(wb, round);
  return reasons.length > 0 ? { ok: false, reasons } : { ok: true, round };
}

/** What is wrong with `answers` for round `n` (empty = fine): the round exists, is open, and every answer fits. */
export function answerProblems(
  wb: Workbench,
  n: number,
  answers: readonly StudioAnswer[],
): BriefGateReason[] {
  const r = roundsOf(wb).find((x) => x.n === n);
  if (!r) return [reason("no-round", `There is no question round ${n}`)];
  if (r.answers !== undefined) return [reason("round-answered", `Round ${n} is already answered`)];
  const parsed = QuestionRound.safeParse({ ...r, answers });
  return parsed.success ? [] : [reason("invalid-answers", firstIssue(parsed.error))];
}

// ── answers, cards and the approved brief ───────────────────────────────────────────────────────

/** The latest answer per topic over answered rounds, in round order (as `briefMatchesAnswers` reads them). */
function latestAnswers(
  rounds: readonly QuestionRound[],
): Map<QuestionTopic, StudioAnswer["answer"]> {
  const out = new Map<QuestionTopic, StudioAnswer["answer"]>();
  for (const r of [...rounds].sort((a, b) => a.n - b.n)) {
    for (const q of r.questions) {
      const a = r.answers?.find((x) => x.questionId === q.id);
      if (a) out.set(q.topic, a.answer);
    }
  }
  return out;
}

/** The latest card asked for `topic` (answered or not). */
function latestCard(wb: Workbench, topic: EnumTopic): StudioQuestion | undefined {
  let card: StudioQuestion | undefined;
  for (const r of [...roundsOf(wb)].sort((a, b) => a.n - b.n)) {
    const q = r.questions.find((x) => x.kind !== "free" && x.topic === topic);
    if (q) card = q;
  }
  return card;
}

/** The approved brief record, if any. */
export function approvedBrief(wb: Workbench): BriefRecord | undefined {
  const b = wb.brief;
  if (b?.approved === undefined) return undefined;
  return b.records.find((r) => r.version === b.approved);
}

/** True while a proposal waits for the customer: new maker orders (Archivist excepted) wait with it (§2.3). */
export function pendingRevisionBlocksMakers(wb: Workbench): boolean {
  return wb.brief?.records.some((r) => r.status === "proposed") ?? false;
}

/**
 * Why a new order for a `type` bot may not be created now (§2.3), or null. The Archivist is always allowed; every other
 * role waits for the first approved brief, and for any pending revision. `pending` adds a proposal not yet recorded
 * (a brief proposed in the same Director turn). Pure; the reducer calls it on every studio `order.create`.
 * @public (state.ts, B10/B9b)
 */
export function orderGateProblem(
  wb: Workbench,
  type: string,
  pending?: "this-turn",
): BriefGateReason | null {
  if (type === "archivist") return null;
  if (approvedBrief(wb) === undefined) {
    return reason(
      "brief-not-approved",
      `No brief is approved yet: only Archivist orders until the customer approves one (not a ${type} order)`,
    );
  }
  const proposed = wb.brief?.records.find((r) => r.status === "proposed");
  if (proposed) {
    return reason(
      "revision-pending",
      `Brief version ${proposed.version} waits for the customer's approval: no new ${type} orders until then`,
    );
  }
  if (pending === "this-turn") {
    return reason(
      "revision-pending",
      `The brief proposed this turn waits for the customer's approval: no new ${type} orders until then`,
    );
  }
  return null;
}

function briefSlugs(b: Brief): string[] {
  const r = b.playerRole.value;
  return [...(r.kind === "character" ? [r.slug] : []), ...b.featured.value];
}

/** Slugs a card offered (player-role, featured) plus those already in the approved brief and `extra`. */
function knownSlugs(wb: Workbench, extra?: Brief): Set<string> {
  const out = new Set<string>();
  for (const r of roundsOf(wb)) {
    for (const q of r.questions) {
      if (q.topic === "player-role" || q.topic === "featured") {
        for (const o of q.options) out.add(o.value);
      }
    }
  }
  const approved = approvedBrief(wb)?.brief;
  for (const s of approved ? briefSlugs(approved) : []) out.add(s);
  for (const s of extra ? briefSlugs(extra) : []) out.add(s);
  return out;
}

/** World entities the Director may name per picker topic: only where the latest answer was "you decide" (Z-L1). */
function youDecideWorld(
  answers: ReadonlyMap<QuestionTopic, StudioAnswer["answer"]>,
  worldSlugs: readonly string[],
): { player: ReadonlySet<string>; featured: ReadonlySet<string> } {
  const world = new Set(worldSlugs);
  const none = new Set<string>();
  return {
    player: answers.get("player-role")?.kind === "you-decide" ? world : none,
    featured: answers.get("featured")?.kind === "you-decide" ? world : none,
  };
}

function slugProblems(
  b: Brief,
  known: ReadonlySet<string>,
  world: { player: ReadonlySet<string>; featured: ReadonlySet<string> } = {
    player: new Set(),
    featured: new Set(),
  },
): BriefGateReason[] {
  const r = b.playerRole.value;
  const out: BriefGateReason[] = [];
  if (r.kind === "character" && !known.has(r.slug) && !world.player.has(r.slug)) {
    out.push(reason("unknown-slug", `The player "${r.slug}" was never offered`));
  }
  const missing = b.featured.value.filter((s) => !known.has(s) && !world.featured.has(s));
  if (missing.length > 0) {
    out.push(reason("unknown-slug", `Featured ${missing.join(", ")} were never offered`));
  }
  return out;
}

/**
 * Art and sound values outside what was available: the latest card's options, plus `fallback` (the values already
 * approved or proposed). With no card and no fallback nothing is checked (topic coverage reports that).
 */
function sourceProblems(
  wb: Workbench,
  b: Brief,
  fallback?: Brief,
  only?: ReadonlySet<BriefField>,
): BriefGateReason[] {
  const out: BriefGateReason[] = [];
  const checks = [
    ["art", "art-source", b.art.value, fallback?.art.value],
    ["sound", "sound-source", b.sound.value, fallback?.sound.value],
  ] as const;
  for (const [field, topic, values, before] of checks) {
    if (only && !only.has(field)) continue;
    const card = latestCard(wb, topic);
    if (!card && !before) continue;
    const allowed = new Set<string>([
      ...(card?.options.map((o) => o.value) ?? []),
      ...(before ?? []),
    ]);
    const off = values.filter((v) => !allowed.has(v));
    if (off.length > 0) {
      out.push(reason("source-unavailable", `${field}: ${off.join(", ")} was not available`));
    }
  }
  return out;
}

/** The topic whose answer decides a brief field (title, pitch and notes have none). */
const FIELD_TOPIC: Readonly<Partial<Record<BriefField, QuestionTopic>>> = {
  coreLoop: "core-loop",
  goal: "goal",
  win: "win-lose",
  lose: "win-lose",
  tone: "tone",
  engine: "engine",
  art: "art-source",
  sound: "sound-source",
  controls: "controls",
  length: "length",
  difficulty: "difficulty",
  playerRole: "player-role",
  featured: "featured",
};

/** The round without its answers to `topics` (a customer's later edit of those fields outranks them). */
function withoutTopics(r: QuestionRound, topics: ReadonlySet<QuestionTopic>): QuestionRound {
  if (topics.size === 0) return r;
  const ids = new Set(r.questions.filter((q) => topics.has(q.topic)).map((q) => q.id));
  return { ...r, answers: (r.answers ?? []).filter((a) => !ids.has(a.questionId)) };
}

// ── propose ─────────────────────────────────────────────────────────────────────────────────────

/**
 * What a proposal is checked against: the approved brief (a revision, or a remix after `project.import`), which stands
 * in for every topic not re-asked, and the rounds answered since it (an edited field drops its older answers).
 */
function proposalContext(wb: Workbench): {
  parent: Brief | undefined;
  answered: QuestionRound[];
  answers: Map<QuestionTopic, StudioAnswer["answer"]>;
} {
  const approved = approvedBrief(wb);
  const parent = approved?.brief;
  const since = parent ? (wb.brief?.roundsAtApproval ?? 0) : 0;
  const editsAt = parent ? wb.brief?.editsAt : undefined;
  const edited = new Set((approved?.editedFields ?? []).flatMap((f) => FIELD_TOPIC[f] ?? []));
  const answered = roundsOf(wb)
    .filter((r) => r.answers !== undefined && r.n > since)
    .map((r) => (editsAt !== undefined && r.n <= editsAt ? withoutTopics(r, edited) : r));
  return { parent, answered, answers: latestAnswers(answered) };
}

/** The marked fields each topic decides (title, pitch and notes carry no mark). */
const TOPIC_MARKED: Readonly<Record<RequiredTopic, readonly MarkedField[]>> = {
  "game-kind": [],
  "core-loop": ["coreLoop"],
  goal: ["goal"],
  "win-lose": ["win", "lose"],
  tone: ["tone"],
  engine: ["engine"],
  "art-source": ["art"],
  "sound-source": ["sound"],
  controls: ["controls"],
  length: ["length"],
  difficulty: ["difficulty"],
  "player-role": ["playerRole"],
  featured: ["featured"],
};

type MarkedField = Exclude<BriefField, "title" | "pitch" | "userNotes">;

/**
 * `brief` with every `decided` mark set by the engine from the answers (Z-L1): the latest answer's kind decides it
 * ("you decide" → "director", a pick or a text → "user"); a topic not re-asked since an approval keeps the approved
 * brief's mark; the engine is always "user". Whatever the model wrote there is overwritten. Values are untouched.
 * Pure; works on any object shaped like a brief (the schema check comes after), anything else comes back as is.
 */
export function stampDecided(wb: Workbench, brief: unknown): unknown {
  // Stamped before validation: a brief whose only problem is a mark (an engine marked "director") must pass.
  if (typeof brief !== "object" || brief === null || Array.isArray(brief)) return brief;
  const b = { ...(brief as Record<string, unknown>) };
  const { parent, answers } = proposalContext(wb);
  const mark = (f: MarkedField, decided: Decided): void => {
    const field = b[f];
    if (typeof field === "object" && field !== null && !Array.isArray(field)) {
      b[f] = { ...(field as Record<string, unknown>), decided };
    }
  };
  for (const topic of REQUIRED_TOPICS) {
    const a = answers.get(topic);
    for (const f of TOPIC_MARKED[topic]) {
      if (f === "engine") mark(f, "user");
      else if (a !== undefined) mark(f, a.kind === "you-decide" ? "director" : "user");
      else if (parent !== undefined) mark(f, parent[f].decided);
    }
  }
  return b;
}

/**
 * Why `brief` may not be proposed now (empty = it may). With an approved brief (a revision, or a remix after
 * `project.import`) that brief stands in for every topic not re-asked in a round answered since its approval.
 * `worldSlugs`: entities the engine found in the world's dataset; they count as offered for a picker topic whose
 * latest answer was "you decide" (Z-L1). Call it on a `stampDecided` brief: the marks are the engine's job.
 */
export function canPropose(
  wb: Workbench,
  brief: unknown,
  worldSlugs: readonly string[] = [],
): BriefGateReason[] {
  const parsed = Brief.safeParse(brief);
  if (!parsed.success) return [reason("invalid-brief", firstIssue(parsed.error))];
  const b = parsed.data;
  if (roundsOf(wb).some((r) => r.answers === undefined)) {
    return [reason("round-open", "A question round is still waiting for answers")];
  }
  // After an approval (or an import) the approved brief stands in for every topic; only later rounds' answers count.
  const { parent, answered, answers } = proposalContext(wb);
  const out: BriefGateReason[] = [];

  const missing = parent ? [] : REQUIRED_TOPICS.filter((t) => !answers.has(t));
  if (missing.length > 0) {
    out.push(reason("topic-unanswered", `Not answered yet: ${missing.join(", ")}`));
  }
  const engine = answers.get("engine");
  if (engine !== undefined && engine.kind !== "options") {
    out.push(reason("engine-not-user", "The user picks the engine on its card"));
  }
  const skip = new Set<string>(missing);
  for (const m of briefMatchesAnswers(b, answered, parent)) {
    if (!skip.has(m.field)) out.push(reason("mismatch", `${m.field}: ${m.reason}`));
  }
  out.push(...slugProblems(b, knownSlugs(wb, parent), youDecideWorld(answers, worldSlugs)));
  out.push(...sourceProblems(wb, b, parent));
  return out;
}

// ── approve ─────────────────────────────────────────────────────────────────────────────────────

/** `brief` with `edits` applied: each edited marked field becomes `decided: "user"`. Fields in `BRIEF_FIELDS` order. */
export function mergeEdits(
  brief: Brief,
  edits: BriefEdits,
): { brief: Brief; editedFields: BriefField[] } {
  const next: Record<string, unknown> = { ...brief };
  const editedFields: BriefField[] = [];
  for (const f of BRIEF_FIELDS) {
    const v = (edits as Record<string, unknown>)[f];
    if (v === undefined) continue;
    editedFields.push(f);
    next[f] =
      typeof v === "object" && v !== null && !Array.isArray(v) && "decided" in v
        ? { ...(v as object), decided: "user" }
        : v;
  }
  return { brief: next as Brief, editedFields };
}

/**
 * Why `brief.approve { version, edits }` may not apply (empty = it may): only the host approves, only the pending
 * proposal, and edits pass the schema plus the slug and source checks on the fields they change.
 */
export function canApprove(
  wb: Workbench,
  version: number,
  edits: BriefEdits | undefined,
  origin: JournalOrigin | undefined,
): BriefGateReason[] {
  if (origin !== "host")
    return [reason("not-host", "Only the customer approves a brief (host origin)")];
  const rec = wb.brief?.records.find((r) => r.version === version);
  if (!rec) return [reason("no-such-version", `There is no brief version ${version}`)];
  if (rec.status !== "proposed") {
    return [reason("not-proposed", `Brief version ${version} is ${rec.status}, not proposed`)];
  }
  if (edits === undefined) return [];
  const e = BriefEdits.safeParse(edits);
  if (!e.success) return [reason("invalid-edits", firstIssue(e.error))];
  const merged = mergeEdits(rec.brief, e.data);
  const b = Brief.safeParse(merged.brief);
  if (!b.success) return [reason("invalid-edits", firstIssue(b.error))];
  const edited = new Set(merged.editedFields);
  const out: BriefGateReason[] = [];
  if (edited.has("playerRole") || edited.has("featured")) {
    out.push(...slugProblems(b.data, knownSlugs(wb, rec.brief)));
  }
  out.push(...sourceProblems(wb, b.data, rec.brief, edited));
  return out;
}
