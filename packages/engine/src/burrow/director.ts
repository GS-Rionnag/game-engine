/**
 * One Director turn, end to end (WO11.B2b4, spec §4.2, §4.4, §4.5): summary → runner (1 retry) →
 * validation → the `BurrowAction`s the turn produces. An I/O adapter by role, but everything comes in
 * by injection (runner, clock, signal); it journals nothing and reduces nothing into live state.
 *
 * Actions, in order: `director.turn` (the accepted turn, its rejections, `forced`, `consumedCustomer`),
 * `bot.spawn` per accepted spawn, `order.create` per accepted order, one `message` per accepted lookup,
 * then at most one build ending.
 *
 * Lookups (spec §4.4, WO11.B4-1): each accepted `lookup` is a free, deterministic Archivist query run
 * right here through the injected `DatasetLookup` (no bot run, no cost): `{ slug }` → that card,
 * `{ query }` → the best `LOOKUP_LIMIT` matches. The answer goes back as an engine `message` (kind
 * `result`) to the Director, so the next summary's delta carries it. Without `deps.lookup`, or on a
 * turn that ends the build, lookups are accepted and answer nothing.
 *
 * Finish: gates are evaluated on the workbench as this turn leaves it (its cancels, retires and waivers
 * applied). Passing → `build.finish`. Refused → the finish is dropped from the turn and each missing gate
 * becomes a `{ path: "finish", reason }` rejection; the caller schedules `missingChecks`. On a forced
 * turn a refused or absent finish → `build.fail` (never another loop). A turn that ends the build
 * creates no new bots, orders or question cards (they would never run); each is listed as a rejection.
 *
 * Director failure (a throw or a result that doesn't match `DirectorTurn`, twice) → `director.failed`,
 * then the deterministic fallback below, validated like any turn. It saw no customer messages, so it
 * consumes none. When the turn is forced, or budgets say `forceFinal`, the fallback is a finish attempt
 * on the forced-final path instead. An abort (the `signal`) rejects the promise and produces nothing.
 *
 * Fallback playbook (`fallbackTurn`): the first step not done, top to bottom. A step whose missing slot
 * is already being written by a live order (queued, admitted, running, input-required) waits: the
 * fallback issues nothing that turn.
 *
 * | # | step      | done when                                              | issues                                   |
 * |---|-----------|--------------------------------------------------------|------------------------------------------|
 * | 1 | lore      | the `lore` slot has ≥ 1 card                           | archivist → `lore`                       |
 * | 2 | plan      | `case` and `board` exist                               | planner → each missing one               |
 * | 3 | lock      | the case file is locked                                | nothing: the engine locks it; wait       |
 * | 4 | scribes   | every non-player cast member has `dialogue/<id>`       | one scribe order per missing member      |
 * | 5 | artist    | every `case.art[]` id has `art/<id>` (skipped when the  | artist → each missing `art/<id>`         |
 * |   |           | case file lists no art)                                |                                          |
 * | 6 | tinker    | `blueprint` exists                                     | tinker → `blueprint`                     |
 * | 7 | inspector | the Inspector has ruled (pass or fail) at `wb.version`  | inspector → `report`                     |
 * | 8 | finish    | —                                                      | `finish` (title/pitch from the blueprint, |
 * |   |           |                                                        | else the case file, else the request)    |
 *
 * Orders go to the first live bot of the type (by id); with none, the turn spawns one (`<Type>`, or
 * `<Type> 2`… when a live bot has that name) and predicts its id the way `validateTurn` assigns it. Order
 * ids are `fb<turn n>-<slot>` (slashes as dashes).
 *
 * Studio builds (`config.studio`, WO12.B7b, Phase N §2.3/§2.6): the fallback is `studioFallbackTurn` (its own table
 * below), validation and the finish gates run at `deps.keys` (§2.4), and a turn's studio parts become actions in this
 * order: `director.turn`, `questions.ask` (the round built from `ask.studio` with `deps.cards`; without a card context,
 * or beside a brief proposed in the same turn, the ask is rejected), `brief.propose` (by `director`, or `engine` for
 * the fallback), then `bot.spawn`, `order.create` and lookups — so a brief is always proposed before any order.
 */
import {
  type AskStudio,
  Brief,
  type CardContext,
  DirectorTurn,
  type EnumTopic,
  FREE_TOPICS,
  type FreeTopic,
  globCovers,
  type MakerBotType,
  NEW_PLAYER,
  type OrderSpec,
  type QuestionRound,
  REQUIRED_TOPICS,
  type RequiredTopic,
  ROUND_SIZE,
  type Slot,
  type StudioAnswer,
  type StudioQuestion,
} from "@ce/contracts";
import { approvedBrief, buildRound, canPropose } from "./brief-gate";
import { checkBudgets } from "./budgets";
import { evaluateFinish, type GateKeys, ledgerKeys } from "./gates";
import { buildDirectorSummary } from "./ledger";
import { isTerminal } from "./order-machine";
import { reduce } from "./state";
import type {
  BotRecord,
  BurrowAction,
  Clock,
  DatasetIndex,
  DirectorRunner,
  DirectorSummary,
  OrderRecord,
  Rejection,
  Workbench,
} from "./types";
import { designProblems, validateTurn } from "./validate";

/**
 * A dataset card as a lookup answers it. `DatasetEntity` has no `summary` field and `@ce/world` does not
 * export its overview helper (`entityText`), so the wiring (WO11.B4-10) must map each entity to
 * `{ slug, name, type, summary: <its overview text> }`, or `@ce/world` must export that helper first.
 */
export interface LookupCard {
  slug: string;
  name: string;
  type: string;
  summary?: string;
}

/**
 * The deterministic dataset queries behind the Director's free `lookup` (e.g. `@ce/world`'s
 * `bySlug` and `search` bound to the build's dataset). Pure reads: no LLM, no I/O.
 */
export interface DatasetLookup {
  bySlug(slug: string): LookupCard | undefined;
  /** Best matches first, at most `limit`. */
  search(query: string, limit: number): readonly LookupCard[];
}

/** Most cards a `{ query }` lookup answers with. */
export const LOOKUP_LIMIT = 5;
/** Where lookup answers go when no live Director bot is on the workbench. */
const DIRECTOR = "director";

export interface DirectorTurnDeps {
  runner: DirectorRunner;
  idx: DatasetIndex;
  /** Answers the turn's `lookup`s; without it they answer nothing. */
  lookup?: DatasetLookup;
  /** The compact world map for the summary's static prefix. */
  worldSummary: string;
  /** The Director's rules, catalogue and playbook for the static prefix. */
  staticRules?: string;
  clock: Clock;
  signal: AbortSignal;
  /** Studio: the project's current input keys (§2.4), for validation and the finish gates. */
  keys?: GateKeys;
  /** Studio: what the engine builds a round's cards from (sign-ins, characters); without it no round is asked. */
  cards?: CardContext;
}

const clip = (s: string, n: number): string => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length <= n ? t : `${t.slice(0, n - 1)}…`;
};

const errorText = (e: unknown): string => clip(e instanceof Error ? e.message : String(e), 300);

/** One runner call; a throw or a schema-invalid result comes back as `{ error }`. */
async function attempt(
  runner: DirectorRunner,
  summary: DirectorSummary,
  signal: AbortSignal,
): Promise<{ turn: DirectorTurn } | { error: string }> {
  let raw: unknown;
  try {
    raw = await runner(summary, signal);
  } catch (e) {
    if (signal.aborted) throw signal.reason ?? e;
    return { error: errorText(e) };
  }
  const parsed = DirectorTurn.safeParse(raw);
  if (parsed.success) return { turn: parsed.data };
  const issue = parsed.error.issues[0];
  const where = issue && issue.path.length > 0 ? ` at ${issue.path.join(".")}` : "";
  return { error: `the turn doesn't match the schema${where}: ${issue?.message ?? "invalid"}` };
}

/**
 * Runs one Director turn on `wb` and returns the actions it produces (see the module notes). `forced`:
 * this is the forced final turn (stall or last turn): it must finish validly or the build fails.
 */
export async function runDirectorTurn(
  wb: Workbench,
  deps: DirectorTurnDeps,
  forced: boolean,
): Promise<BurrowAction[]> {
  const summary = buildDirectorSummary(wb, {
    sinceSeq: wb.turns.at(-1)?.seq ?? 0,
    worldSummary: deps.worldSummary,
    ...(deps.staticRules !== undefined ? { staticRules: deps.staticRules } : {}),
    // Studio: records computed for other input keys show as stale in the ledger (§2.4, §8 B8 review).
    ...(deps.keys !== undefined ? { keys: ledgerKeys(deps.keys) } : {}),
  });
  // The ledger never drops customer messages: the summary holds every one pending right now.
  const consumedCustomer = wb.pendingCustomer.length;

  const first = await attempt(deps.runner, summary, deps.signal);
  const result = "turn" in first ? first : await attempt(deps.runner, summary, deps.signal);
  const now = deps.clock.now();
  if ("turn" in result) {
    return settle(wb, result.turn, {
      idx: deps.idx,
      now,
      forced,
      consumedCustomer,
      by: "director",
      ...(deps.lookup !== undefined ? { lookup: deps.lookup } : {}),
      ...studioDeps(deps),
    });
  }

  const reason =
    "error" in first && first.error !== result.error
      ? `the Director failed twice: ${first.error}; then ${result.error}`
      : `the Director failed twice: ${result.error}`;
  const failed: BurrowAction = { t: "director.failed", reason };
  const forceFinal = forced || checkBudgets(wb, now, now).forceFinal;
  const turn = forceFinal
    ? finishTurn(wb, "the Director failed on the forced final turn")
    : fallbackTurn(wb, deps.keys);
  return [
    failed,
    ...settle(wb, turn, {
      idx: deps.idx,
      now,
      forced: forceFinal,
      consumedCustomer: 0,
      by: "engine",
      ...studioDeps(deps),
    }),
  ];
}

const studioDeps = (deps: DirectorTurnDeps): Pick<SettleOpts, "keys" | "cards"> => ({
  ...(deps.keys !== undefined ? { keys: deps.keys } : {}),
  ...(deps.cards !== undefined ? { cards: deps.cards } : {}),
});

interface SettleOpts {
  idx: DatasetIndex;
  now: number;
  forced: boolean;
  consumedCustomer: number;
  lookup?: DatasetLookup;
  /** Who proposes the turn's brief: the Director, or the engine's fallback. */
  by: "director" | "engine";
  keys?: GateKeys;
  cards?: CardContext;
}

/** The live Director bot's id (lowest first), else the plain `director` address. */
function directorId(wb: Workbench): string {
  const d = Object.values(wb.bots)
    .filter((b) => b.alive && b.type === "director")
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))[0];
  return d?.id ?? DIRECTOR;
}

const cardLine = (c: LookupCard): string =>
  `${c.name} (${c.type})${c.summary?.trim() ? ` — ${c.summary}` : ""}`;

/** One lookup's plain answer: the card, or the matching slugs. */
function answerLookup(l: NonNullable<DirectorTurn["lookup"]>[number], ds: DatasetLookup): string {
  if (l.slug !== undefined) {
    const c = ds.bySlug(l.slug);
    return c ? `lookup ${l.slug}: ${cardLine(c)}` : `lookup ${l.slug}: no such card in the dataset`;
  }
  const q = clip(l.query ?? "", 120);
  const hits = ds.search(q, LOOKUP_LIMIT).slice(0, LOOKUP_LIMIT);
  if (hits.length === 0) return `lookup "${q}": no matching cards`;
  return `lookup "${q}": ${hits.map((c) => `${c.slug} (${c.type})`).join(", ")}`;
}

/** The engine messages that answer a turn's accepted lookups (none without a `DatasetLookup`). */
function lookupAnswers(wb: Workbench, turn: DirectorTurn, ds?: DatasetLookup): BurrowAction[] {
  if (!ds || !turn.lookup?.length) return [];
  const to = directorId(wb);
  return turn.lookup.map(
    (l): BurrowAction => ({
      t: "message",
      msg: { from: "engine", to, kind: "result", text: clip(answerLookup(l, ds), 600) },
    }),
  );
}

/** Validates a turn (the Director's or the fallback's) and turns it into actions. */
function settle(wb: Workbench, turn: DirectorTurn, o: SettleOpts): BurrowAction[] {
  const v = validateTurn(turn, wb, o.idx, o.now, o.keys);
  const rejections: Rejection[] = [...v.rejections];
  const { finish, ...rest } = v.accepted;
  let accepted: DirectorTurn = rest;
  // Studio: the round and the proposal this turn makes (validated; journaled after `director.turn`).
  const studio = wb.config.studio === true;
  const proposal = studio ? accepted.brief : undefined;
  let round: QuestionRound | undefined;
  if (studio && accepted.ask?.studio) {
    const why = proposal
      ? "ask once the customer has answered the brief proposed this turn"
      : !o.cards
        ? "the engine has no card context to build the round"
        : undefined;
    const built =
      why === undefined && o.cards ? buildRound(wb, accepted.ask.studio, o.cards) : undefined;
    if (built?.ok) round = built.round;
    else {
      const reason =
        why ?? (built && !built.ok ? built.reasons.map((r) => r.message).join("; ") : "");
      rejections.push({ path: "ask.studio", reason });
      const { ask: _a, ...noAsk } = accepted;
      accepted = noAsk;
    }
  }
  const record = (t: DirectorTurn): BurrowAction => ({
    t: "director.turn",
    turn: t,
    rejections,
    forced: o.forced,
    consumedCustomer: o.consumedCustomer,
  });

  let ending: BurrowAction | undefined;
  if (finish) {
    const after = reduce(wb, record(rest)).wb;
    const verdict = evaluateFinish(after, o.keys);
    if (verdict.ok) {
      ending = { t: "build.finish", title: finish.title, pitch: finish.pitch };
    } else {
      for (const m of verdict.missing) rejections.push({ path: "finish", reason: m.reason });
      if (o.forced) {
        ending = {
          t: "build.fail",
          reason: `the forced final turn's finish was refused: ${verdict.missing.map((m) => m.reason).join("; ")}`,
        };
      }
    }
  } else if (o.forced) {
    ending = { t: "build.fail", reason: "the forced final turn did not finish the game" };
  }

  if (ending) {
    // The build ends with this turn: new bots, orders, questions and proposals would never be used.
    const { spawn, orders, ask, brief, ...kept } = accepted;
    const why = "the build ends with this turn";
    if (ask) rejections.push({ path: "ask", reason: `no question card: ${why}` });
    if (brief) rejections.push({ path: "brief", reason: `no brief proposed: ${why}` });
    for (const s of spawn ?? [])
      rejections.push({ path: "spawn", reason: `${s.name} not hired: ${why}` });
    for (const x of orders ?? [])
      rejections.push({ path: "orders", reason: `order ${x.id} not issued: ${why}` });
    accepted = kept;
    if (ending.t === "build.finish") accepted = { ...accepted, ...(finish ? { finish } : {}) };
    return [record(accepted), ending];
  }
  return [
    record(accepted),
    ...(round ? [{ t: "questions.ask", round } as const] : []),
    // The proposal comes before any order (§8 B4 review): the gate holds makers while it waits.
    ...(proposal ? [{ t: "brief.propose", brief: proposal, by: o.by } as const] : []),
    ...v.bots.map((bot): BurrowAction => ({ t: "bot.spawn", bot })),
    ...v.orders.map((order): BurrowAction => ({ t: "order.create", order })),
    ...lookupAnswers(wb, accepted, o.lookup),
  ];
}

// ── Fallback ────────────────────────────────────────────────────────────────────────────────────

const LIVE = (wb: Workbench, slot: Slot): boolean =>
  Object.values(wb.orders).some((x) => x.slot === slot && !isTerminal(x.state));

const BOT_NAMES: Partial<Record<MakerBotType, string>> = {
  archivist: "Archivist",
  planner: "Planner",
  scribe: "Scribe",
  artist: "Artist",
  tinker: "Tinker",
  tuner: "Tuner",
  inspector: "Inspector",
  critic: "Critic",
};

/** The fallback's name for a hired bot: the table's, else the type title-cased (`ui-designer` → `Ui Designer`). */
export function botNameOf(type: MakerBotType): string {
  const known = Object.hasOwn(BOT_NAMES, type) ? BOT_NAMES[type] : undefined;
  return (
    known ??
    type
      .split(/[-_\s]+/)
      .filter((w) => w !== "")
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(" ")
  );
}

const TASKS: Record<string, (wb: Workbench, slot: Slot) => string> = {
  lore: (wb) =>
    `Gather the lore cards this game needs from the dataset. The request: ${clip(wb.request.prompt, 600)}`,
  case: (wb) =>
    `Write the case file from the lore cards: the culprit, the motive, the cast and at least three clues. The request: ${clip(wb.request.prompt, 600)}`,
  board: () =>
    "Lay out the board for the case: the rooms, how they connect and where the clues sit.",
  dialogue: (_wb, slot) =>
    `Write the dialogue of ${slot.slice("dialogue/".length)}, true to the lore cards and the locked case file.`,
  art: (_wb, slot) => `Paint ${slot.slice("art/".length)} for the game, in the house style.`,
  blueprint: () =>
    "Assemble the blueprint from the case file, the board, the dialogue and the art.",
  report: () => "Inspect the lore of every content slot and rule on the canon warnings.",
};

const STYLE_NOTE = "Keep one consistent voice and style, true to the lore cards and the case file.";

function castOf(wb: Workbench): { id: string; player: boolean }[] {
  const cast = wb.slots.case?.value.cast;
  if (!Array.isArray(cast)) return [];
  return cast.flatMap((c) => {
    const m = c as { id?: unknown; role?: unknown } | null;
    return typeof m?.id === "string" ? [{ id: m.id, player: m.role === "player" }] : [];
  });
}

/** The art ids the case file asks for (`art: [{ id } | "id"]`); empty when it lists none. */
function artIds(wb: Workbench): string[] {
  const art = wb.slots.case?.value.art;
  if (!Array.isArray(art)) return [];
  return art.flatMap((a) => {
    const id = typeof a === "string" ? a : (a as { id?: unknown } | null)?.id;
    return typeof id === "string" ? [id] : [];
  });
}

const str = (v: unknown): string | undefined =>
  typeof v === "string" && v.trim() !== "" ? v : undefined;

/**
 * A deterministic finish: title and pitch from the blueprint's meta, else the case file, else the request (a studio
 * build: from the approved brief).
 */
function finishTurn(wb: Workbench, note: string): DirectorTurn {
  if (wb.config.studio) return studioFinishTurn(wb, note);
  const meta = wb.slots.blueprint?.value.meta as Record<string, unknown> | undefined;
  const c = wb.slots.case?.value ?? {};
  const title = str(meta?.title) ?? str(c.title) ?? str(wb.request.prompt) ?? "Untitled mystery";
  const pitch =
    str(meta?.logline) ?? str(c.pitch) ?? str(c.logline) ?? str(wb.request.prompt) ?? title;
  return {
    assessment: { satisfied: true, progressing: false, looping: false, note: clip(note, 400) },
    finish: { title: clip(title, 80), pitch: clip(pitch, 400) },
  };
}

/** The steps' missing slots, in playbook order; `wait` = blocked on the engine (the case lock). */
function nextStep(
  wb: Workbench,
): { step: string; type: MakerBotType; slots: Slot[] } | "wait" | "finish" {
  const has = (s: string) => wb.slots[s] !== undefined;
  const cards = wb.slots.lore?.value.cards;
  if (!Array.isArray(cards) || cards.length === 0)
    return { step: "lore", type: "archivist", slots: ["lore"] };
  const plan = (["case", "board"] as const).filter((s) => !has(s));
  if (plan.length > 0) return { step: "plan", type: "planner", slots: plan };
  if (!wb.slots.case?.locked) return "wait";
  const talk = castOf(wb)
    .filter((m) => !m.player)
    .map((m): Slot => `dialogue/${m.id}`)
    .filter((s) => !has(s));
  if (talk.length > 0) return { step: "scribes", type: "scribe", slots: talk };
  const art = artIds(wb)
    .map((id): Slot => `art/${id}`)
    .filter((s) => !has(s));
  if (art.length > 0) return { step: "artist", type: "artist", slots: art };
  if (!has("blueprint")) return { step: "tinker", type: "tinker", slots: ["blueprint"] };
  if (wb.gates.inspector?.atVersion !== wb.version) {
    return { step: "inspector", type: "inspector", slots: ["report"] };
  }
  return "finish";
}

/** The live bot of `type` the fallback uses, or the one it hires (with its predicted id). */
function botFor(wb: Workbench, type: MakerBotType): { bot: BotRecord; hire?: { name: string } } {
  const live = Object.values(wb.bots)
    .filter((b) => b.alive && b.type === type)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))[0];
  if (live) return { bot: live };
  const taken = new Set(
    Object.values(wb.bots)
      .filter((b) => b.alive)
      .map((b) => b.name.trim().toLowerCase()),
  );
  const base = botNameOf(type);
  let name = base;
  for (let k = 2; taken.has(name.toLowerCase()); k++) name = `${base} ${k}`;
  let n = 1;
  while (wb.bots[`${type}-${n}`]) n++;
  const bot: BotRecord = {
    id: `${type}-${n}`,
    type,
    name,
    lead: false,
    variant: 0,
    alive: true,
    ordersIssued: 0,
  };
  return { bot, hire: { name } };
}

/**
 * The engine's stand-in for a failed Director turn: the next default-playbook step (see the table in
 * the module notes; a studio build: `studioFallbackTurn`, at `keys`). Pure and deterministic; validate it like any
 * turn.
 */
export function fallbackTurn(wb: Workbench, keys?: GateKeys): DirectorTurn {
  if (wb.config.studio) return studioFallbackTurn(wb, keys);
  const n = wb.turns.length + 1;
  const step = nextStep(wb);
  const quiet = (note: string): DirectorTurn => ({
    assessment: { satisfied: false, progressing: true, looping: false, note },
  });
  if (step === "wait")
    return quiet("Director unavailable; waiting for the engine to lock the case file.");
  if (step === "finish")
    return finishTurn(wb, "Director unavailable; the playbook is done, attempting to finish.");

  const todo = step.slots.filter((s) => !LIVE(wb, s));
  if (todo.length === 0) {
    return quiet(`Director unavailable; waiting for the ${step.step} step already in progress.`);
  }
  const { bot, hire } = botFor(wb, step.type);
  // A turn holds at most 12 orders (the schema's cap); the rest follow on the next fallback turn.
  const orders = todo.slice(0, 12).map((slot): OrderSpec => {
    const kind = slot.includes("/") ? slot.slice(0, slot.indexOf("/")) : slot;
    const task = TASKS[kind]?.(wb, slot) ?? `Write ${slot}.`;
    return {
      id: `fb${n}-${slot.replace("/", "-")}`.slice(0, 64),
      to: bot.id,
      task: clip(task, 1200),
      slot,
      ...(bot.lead ? { styleNote: STYLE_NOTE } : {}),
    };
  });
  return {
    assessment: {
      satisfied: false,
      progressing: true,
      looping: false,
      note: `Director unavailable; the engine took the next playbook step: ${step.step}.`,
    },
    ...(hire ? { spawn: [{ type: step.type, name: hire.name }] } : {}),
    orders,
  };
}

// ── Studio fallback (WO12.B7b, Phase N §2.6) ────────────────────────────────────────────────────

/** A free question per free topic (the fallback's own words; the Director writes better ones). */
const FREE_TEXT: Readonly<Record<FreeTopic, string>> = {
  "game-kind": "What kind of game should this be? Describe it in a sentence.",
  "core-loop": "What does the player do, moment to moment?",
  goal: "What is the player trying to achieve?",
  "win-lose": "How does the player win, and how do they lose?",
  tone: "What should the game feel like?",
};

/** Template defaults for a "you decide" answer (marked `decided: "director"`; never the engine, the user picks it). */
const DEFAULTS = {
  coreLoop: "Move through the level, avoid the hazards and reach the goal.",
  goal: "Reach the end of the level.",
  win: "Reach the goal.",
  lose: "Lose every life to the hazards.",
  tone: "Light and playful.",
  art: ["code"],
  sound: ["procedural"],
  controls: ["keyboard"],
  length: "short",
  difficulty: "normal",
  newPlayer: "A new hero made for this game",
} as const;

const FREE_TOPIC_SET: ReadonlySet<string> = new Set(FREE_TOPICS);

/** The brief field a topic decides, and back (for re-asking the topics of fields that don't parse). */
const TOPIC_FIELDS: Readonly<Record<RequiredTopic, readonly string[]>> = {
  "game-kind": ["title", "pitch"],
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

type Answer = StudioAnswer["answer"];

/** The latest answer per topic over `rounds` (answered ones, in order). */
function answersOf(rounds: readonly QuestionRound[]): Map<string, Answer> {
  const out = new Map<string, Answer>();
  for (const r of [...rounds].sort((a, b) => a.n - b.n)) {
    for (const q of r.questions) {
      const a = r.answers?.find((x) => x.questionId === q.id);
      if (a) out.set(q.topic, a.answer);
    }
  }
  return out;
}

/** The answered rounds a new proposal is built from: all of them, or after an approval only the later ones. */
function roundsForProposal(wb: Workbench): QuestionRound[] {
  const since = approvedBrief(wb) ? (wb.brief?.roundsAtApproval ?? 0) : 0;
  return (wb.questions?.rounds ?? []).filter((r) => r.answers !== undefined && r.n > since);
}

const highestAnswered = (wb: Workbench): number =>
  (wb.questions?.rounds ?? []).reduce(
    (m, r) => (r.answers !== undefined ? Math.max(m, r.n) : m),
    0,
  );

/** The highest round any recorded proposal already accounted for (−1 with none). */
const proposedThrough = (wb: Workbench): number =>
  Object.values(wb.brief?.roundsAt ?? {}).reduce((m, n) => Math.max(m, n), -1);

/**
 * The required topics with no usable answer yet: unanswered, or (the engine) not picked from its card. A remix's
 * approved brief answers every topic.
 */
function openTopics(wb: Workbench): RequiredTopic[] {
  if (approvedBrief(wb)) return [];
  const answers = answersOf(roundsForProposal(wb));
  return REQUIRED_TOPICS.filter((t) => {
    const a = answers.get(t);
    return !a || (t === "engine" && a.kind !== "options");
  });
}

/** One round over `topics` (free questions first, within ROUND_SIZE); the rest wait for the next round. */
function askFor(n: number, topics: readonly RequiredTopic[]): AskStudio {
  const free = topics.filter((t): t is FreeTopic => FREE_TOPIC_SET.has(t)).slice(0, 5);
  const cards = topics
    .filter((t): t is EnumTopic => !FREE_TOPIC_SET.has(t))
    .slice(0, ROUND_SIZE.max - free.length);
  return {
    questions: free.map(
      (t): StudioQuestion => ({
        id: `fb${n}-${t}`,
        text: FREE_TEXT[t],
        topic: t,
        kind: "free",
        options: [],
        multi: null,
        allowText: true,
        allowYouDecide: true,
      }),
    ),
    cards,
  };
}

/** A free answer as text: what was typed, or the picked options in words; undefined for "you decide". */
const textOf = (a: Answer | undefined, max: number): string | undefined =>
  a?.kind === "text"
    ? clip(a.value, max)
    : a?.kind === "options"
      ? clip(a.values.map((v) => v.replace(/-+/g, " ")).join(", "), max)
      : undefined;
const picked = (a: Answer | undefined): string[] | undefined =>
  a?.kind === "options" ? [...a.values] : undefined;

/** A free-topic field from its answer: the text (`user`), else the template default (`director`). */
function freeField(a: Answer | undefined, fallback: string, max: number) {
  const text = textOf(a, max);
  return text !== undefined
    ? { value: text, decided: "user" as const }
    : { value: fallback, decided: "director" as const };
}

/** An enum field from its answer: the picked values (`user`), else the default (`director`). */
function enumField<T>(a: Answer | undefined, fromPick: (vs: string[]) => T, fallback: T) {
  const vs = picked(a);
  return vs !== undefined
    ? { value: fromPick(vs), decided: "user" as const }
    : { value: fallback, decided: "director" as const };
}

const CONTROL_LABELS: Readonly<Record<string, string>> = {
  keyboard: "Keyboard",
  mouse: "Mouse",
  gamepad: "Gamepad",
};

/**
 * The brief the fallback proposes, from the answers of `rounds` over `base` (the approved brief in a revision or a
 * remix): text and picks as given (`user`), "you decide" → the template default (`director`). The engine is only ever
 * the user's pick. Topics not answered in `rounds` keep `base`'s value and mark. Not validated here.
 */
function briefFromAnswers(wb: Workbench, rounds: readonly QuestionRound[], base?: Brief): unknown {
  const a = answersOf(rounds);
  const has = (t: RequiredTopic) => a.has(t) || base === undefined;
  const pick = <K extends keyof Brief>(t: RequiredTopic, k: K, make: () => Brief[K]): Brief[K] =>
    has(t) || base === undefined ? make() : base[k];
  const kind = textOf(a.get("game-kind"), 300);
  const prompt = clip(wb.request.prompt, 300);
  const schemes = (vs: string[]) => vs;
  return {
    title: base && !a.has("game-kind") ? base.title : clip(kind ?? prompt, 80) || "Untitled game",
    pitch: base && !a.has("game-kind") ? base.pitch : (kind ?? (prompt || "A small game.")),
    coreLoop: pick("core-loop", "coreLoop", () =>
      freeField(a.get("core-loop"), DEFAULTS.coreLoop, 400),
    ),
    goal: pick("goal", "goal", () => freeField(a.get("goal"), DEFAULTS.goal, 300)),
    win: pick("win-lose", "win", () => freeField(a.get("win-lose"), DEFAULTS.win, 300)),
    lose: pick("win-lose", "lose", () => freeField(a.get("win-lose"), DEFAULTS.lose, 300)),
    tone: pick("tone", "tone", () => freeField(a.get("tone"), DEFAULTS.tone, 200)),
    // The user always picks the engine (its card has no "you decide"): only an options answer makes it.
    engine: pick("engine", "engine", () => ({
      value: (picked(a.get("engine"))?.[0] ?? "") as Brief["engine"]["value"],
      decided: "user" as const,
    })),
    art: pick("art-source", "art", () =>
      enumField(a.get("art-source"), (vs) => vs as Brief["art"]["value"], [...DEFAULTS.art]),
    ),
    sound: pick("sound-source", "sound", () =>
      enumField(a.get("sound-source"), (vs) => vs as Brief["sound"]["value"], [...DEFAULTS.sound]),
    ),
    controls: pick("controls", "controls", () => {
      const f = enumField(a.get("controls"), schemes, [...DEFAULTS.controls] as string[]);
      const names = f.value.map((s) => CONTROL_LABELS[s] ?? s);
      return {
        value: {
          schemes: f.value as Brief["controls"]["value"]["schemes"],
          summary: `${names.join(" and ")} controls.`,
        },
        decided: f.decided,
      };
    }),
    length: pick("length", "length", () =>
      enumField(a.get("length"), (vs) => vs[0] as Brief["length"]["value"], DEFAULTS.length),
    ),
    difficulty: pick("difficulty", "difficulty", () =>
      enumField(
        a.get("difficulty"),
        (vs) => vs[0] as Brief["difficulty"]["value"],
        DEFAULTS.difficulty,
      ),
    ),
    playerRole: pick("player-role", "playerRole", () =>
      enumField<Brief["playerRole"]["value"]>(
        a.get("player-role"),
        (vs) =>
          vs[0] === NEW_PLAYER || vs[0] === undefined
            ? { kind: "new", description: DEFAULTS.newPlayer }
            : { kind: "character", slug: vs[0] },
        { kind: "new", description: DEFAULTS.newPlayer },
      ),
    ),
    featured: pick("featured", "featured", () =>
      enumField(a.get("featured"), (vs) => vs, [] as string[]),
    ),
    userNotes: base?.userNotes ?? [],
  };
}

/** The topics whose fields failed the schema (so the fallback asks them again instead of proposing). */
function topicsOfIssues(paths: readonly PropertyKey[][]): RequiredTopic[] {
  const fields = new Set(paths.map((p) => String(p[0] ?? "")));
  return REQUIRED_TOPICS.filter((t) => TOPIC_FIELDS[t].some((f) => fields.has(f)));
}

const LIVE_MAKERS: ReadonlySet<string> = new Set([
  "designer",
  "coder",
  "artist",
  "sound",
  "scribe",
  "builder",
]);

const liveOf = (wb: Workbench, pred: (o: Workbench["orders"][string]) => boolean): boolean =>
  Object.values(wb.orders).some((o) => !isTerminal(o.state) && pred(o));

/** A design module with no live file under any of its paths yet. */
function moduleHasFiles(wb: Workbench, paths: readonly string[]): boolean {
  return Object.values(wb.files ?? {}).some(
    (f) =>
      !f.deleted &&
      paths.some((g) => {
        try {
          return globCovers(g, f.path);
        } catch {
          return false;
        }
      }),
  );
}

const STUDIO_TASKS = {
  designer: (wb: Workbench, brief: Brief) =>
    `Write design.md for the approved brief "${brief.title}": the modules (owner, paths, purpose), the controls, the win and lose checks and the physics (on ${brief.engine.value}). The request: ${clip(wb.request.prompt, 400)}`,
  module: (m: { id: string; purpose: string }) =>
    `Build module ${m.id} as design.md describes it: ${clip(m.purpose, 300)}`,
  builder: () => "Fix the test build: correct exactly the errors it reports, and nothing else.",
  tester: () =>
    "Play the test build and win it: record a route the engine can replay with its seed, then report.",
  inspector: (wb: Workbench) =>
    `Rule on the game's text against the dataset: adjudicate every canon warning by its issue id (${plural(wb.canon?.report.warnings.length ?? 0, "warning")}).`,
} as const;

const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? "" : "s"}`;

/** A finish from the approved brief (title and pitch), else the request. */
function studioFinishTurn(wb: Workbench, note: string): DirectorTurn {
  const b = approvedBrief(wb)?.brief;
  const title = b?.title ?? str(wb.request.prompt) ?? "Untitled game";
  const pitch = b?.pitch ?? str(wb.request.prompt) ?? title;
  return {
    assessment: { satisfied: true, progressing: false, looping: false, note: clip(note, 400) },
    finish: { title: clip(title, 80), pitch: clip(pitch, 400) },
  };
}

/**
 * The studio stand-in for a failed Director turn (§2.6): the first step not done, top to bottom.
 *
 * | # | step     | when                                                        | issues                                   |
 * |---|----------|-------------------------------------------------------------|------------------------------------------|
 * | 1 | cards    | a required topic has no usable answer (no approved brief)   | a round: free questions, then cards      |
 * | 2 | brief    | answers newer than any proposal, and no round open          | `brief` (you-decide → template default)  |
 * | 3 | approval | a proposal waits, or a round is open                        | nothing: wait for the customer           |
 * | 4 | designer | no design, or it doesn't fit the approved brief             | designer → design.md                     |
 * | 5 | modules  | a design module has no files yet                            | one order per module, to its owner role  |
 * | 6 | builder  | the test build fails (makers done)                          | builder → the diagnosed files            |
 * | 7 | tester   | no passed route yet, or the re-check failed on this build   | tester                                   |
 * | 8 | inspector| canon is clean at its key and the Inspector hasn't ruled    | inspector                                |
 * | 9 | finish   | —                                                           | `finish` (refused: the engine runs the   |
 * |   |          |                                                             | re-check, fuzz, strings, canon, critics) |
 *
 * It never proposes with stale answers (the brief is built from the latest answers and passes `canPropose`, else
 * the topics it fails on are asked again); the engine card never offers "you decide", and the engine is never the
 * fallback's choice. A step already being worked by a live order waits. Steps 4–6 stop after
 * `FALLBACK_NO_PROGRESS` completed orders without progress (designer orders since the approval with no fitting
 * design; a module's orders with still no files; Builder orders in a row with the build still failing) and escalate:
 * a note and a `say` to the customer instead of another order.
 */
function studioFallbackTurn(wb: Workbench, keys?: GateKeys): DirectorTurn {
  const n = wb.turns.length + 1;
  const quiet = (note: string): DirectorTurn => ({
    assessment: { satisfied: false, progressing: true, looping: false, note: clip(note, 400) },
  });
  const step = (name: string, rest: Omit<DirectorTurn, "assessment">): DirectorTurn => ({
    assessment: {
      satisfied: false,
      progressing: true,
      looping: false,
      note: `Director unavailable; the engine took the next playbook step: ${name}.`,
    },
    ...rest,
  });
  const rounds = wb.questions?.rounds ?? [];
  if (rounds.some((r) => r.answers === undefined)) {
    return quiet("Director unavailable; waiting for the customer's answers.");
  }
  const pending = wb.brief?.records.find((r) => r.status === "proposed");
  if (pending) {
    return quiet(
      `Director unavailable; waiting for the customer to approve brief version ${pending.version}.`,
    );
  }

  // 1. cards for open topics.
  const open = openTopics(wb);
  if (open.length > 0) return step("cards", { ask: { studio: askFor(n, open) } });

  // 2. a brief from the answers, once they are newer than every proposal.
  const approved = approvedBrief(wb);
  if (!approved || highestAnswered(wb) > proposedThrough(wb)) {
    const rs = roundsForProposal(wb);
    if (!approved || rs.length > 0) {
      const parsed = Brief.safeParse(briefFromAnswers(wb, rs, approved?.brief));
      if (!parsed.success) {
        const again = topicsOfIssues(parsed.error.issues.map((i) => i.path));
        return again.length > 0
          ? step("cards", { ask: { studio: askFor(n, again) } })
          : quiet("Director unavailable; the answers don't make a brief yet.");
      }
      const refused = canPropose(wb, parsed.data);
      if (refused.length === 0) return step("brief", { brief: parsed.data });
      // The answers don't make an acceptable brief: ask the topics it fails on again (never wait forever).
      const again = topicsOfReasons(refused);
      if (again.length > 0) return step("cards", { ask: { studio: askFor(n, again) } });
      if (!approved) return quiet("Director unavailable; the answers don't make a brief yet.");
    }
  }
  // 3. nothing more without an approved brief.
  const brief = approvedBrief(wb)?.brief;
  if (!brief) return quiet("Director unavailable; waiting for an approved brief.");

  // 4. the designer.
  if (!wb.design || designProblems(wb.design, brief).length > 0) {
    if (liveOf(wb, (o) => o.botType === "designer")) {
      return quiet("Director unavailable; waiting for the designer.");
    }
    const since = Date.parse(approvedBrief(wb)?.at ?? "");
    const tries = completedWhere(
      wb,
      (o) => o.botType === "designer" && !(Number.isFinite(since) && (o.endedAt ?? since) < since),
    ).length;
    if (tries >= FALLBACK_NO_PROGRESS) {
      return escalate(
        `${plural(tries, "designer order")} completed without a design that fits the approved brief`,
      );
    }
    return orderStep(wb, n, "designer", [
      { key: "design", task: STUDIO_TASKS.designer(wb, brief), spec: {} },
    ]);
  }

  // 5. one order per module without files (a module whose orders keep completing without files is escalated).
  const empty = wb.design.modules.filter(
    (m) => !moduleHasFiles(wb, m.paths) && !liveOf(wb, (o) => (o.module ?? o.spec.module) === m.id),
  );
  const triesOn = (id: string) =>
    completedWhere(wb, (o) => (o.module ?? o.spec.module) === id).length;
  const todo = empty.filter((m) => triesOn(m.id) < FALLBACK_NO_PROGRESS);
  const stuck = empty.filter((m) => triesOn(m.id) >= FALLBACK_NO_PROGRESS);
  if (todo.length === 0 && stuck.length > 0 && !liveOf(wb, (o) => LIVE_MAKERS.has(o.botType))) {
    return escalate(
      `module ${stuck.map((m) => m.id).join(", ")} still has no files after ${FALLBACK_NO_PROGRESS} completed orders each`,
    );
  }
  if (todo.length > 0) {
    return orderStep(
      wb,
      n,
      "modules",
      todo.slice(0, 12).map((m) => ({
        key: m.id,
        type: m.owner,
        task: STUDIO_TASKS.module(m),
        spec: { module: m.id },
      })),
    );
  }
  if (liveOf(wb, (o) => LIVE_MAKERS.has(o.botType))) {
    return quiet("Director unavailable; waiting for the makers to finish.");
  }

  // 6. the Builder on a failing test build (of the current files, when the keys are known).
  const test = wb.build?.test;
  const current = test !== undefined && (keys?.project === undefined || test.key === keys.project);
  if (current && !test.ok) {
    const tries = builderStreak(wb);
    if (tries >= FALLBACK_NO_PROGRESS) {
      return escalate(
        `${plural(tries, "Builder order")} in a row completed and the test build still fails`,
      );
    }
    return orderStep(wb, n, "builder", [{ key: "fix", task: STUDIO_TASKS.builder(), spec: {} }]);
  }

  // 7. a tester: no passed route yet, or the re-check of it failed on this build.
  const dist = keys?.dist ?? test?.dist?.key;
  const proof = wb.proof;
  const atDist = proof !== undefined && dist !== undefined && proof.key === dist;
  const needTester =
    current &&
    test.ok &&
    (atDist ? !proof.passed && proof.recheckOf !== undefined : !wb.passedProof?.route);
  if (needTester) {
    if (liveOf(wb, (o) => o.botType === "tester"))
      return quiet("Director unavailable; waiting for the tester.");
    return orderStep(wb, n, "tester", [{ key: "test", task: STUDIO_TASKS.tester(), spec: {} }]);
  }

  // 8. the Inspector, once canon is clean on the current text.
  const c = wb.canon;
  const canonNow = c !== undefined && keys?.canon !== undefined && c.key === keys.canon;
  const ruled = keys?.inspector !== undefined && wb.gates.inspector?.key === keys.inspector;
  if (canonNow && c.report.errors.length === 0 && keys?.inspector !== undefined && !ruled) {
    if (liveOf(wb, (o) => o.botType === "inspector")) {
      return quiet("Director unavailable; waiting for the Inspector.");
    }
    return orderStep(wb, n, "inspector", [
      { key: "inspect", task: STUDIO_TASKS.inspector(wb), spec: {} },
    ]);
  }

  // 9. finish: a refused finish has the engine run what is missing.
  return studioFinishTurn(wb, "Director unavailable; the playbook is done, attempting to finish.");
}

/** Completed orders a step re-orders before the fallback stops and escalates instead (no progress). */
export const FALLBACK_NO_PROGRESS = 2;

const completedWhere = (wb: Workbench, pred: (o: OrderRecord) => boolean): OrderRecord[] =>
  Object.values(wb.orders).filter((o) => o.state === "completed" && pred(o));

const endOrder = (a: OrderRecord, b: OrderRecord): number =>
  (a.endedAt ?? 0) - (b.endedAt ?? 0) || a.createdSeq - b.createdSeq;

/** Builder orders completed since the last other maker's completion (a maker's write may have broken the build anew). */
function builderStreak(wb: Workbench): number {
  let n = 0;
  for (const o of completedWhere(wb, (x) => LIVE_MAKERS.has(x.botType)).sort(endOrder)) {
    n = o.botType === "builder" ? n + 1 : 0;
  }
  return n;
}

/** The fallback stops re-ordering a step that makes no progress and tells the customer (a stall follows). */
function escalate(what: string): DirectorTurn {
  const text = `The crew is stuck: ${what}. The engine stopped re-ordering it; the plan needs a change.`;
  return {
    assessment: {
      satisfied: false,
      progressing: false,
      looping: true,
      note: clip(`Director unavailable; escalating: ${what}.`, 400),
    },
    say: clip(text, 600),
  };
}

/** The topics a `canPropose` refusal points at (its codes and field names), to ask again. */
function topicsOfReasons(reasons: readonly { code: string; message: string }[]): RequiredTopic[] {
  const out = new Set<RequiredTopic>();
  const byField = (field: string) => {
    for (const t of REQUIRED_TOPICS) {
      if (t === field || TOPIC_FIELDS[t].includes(field)) out.add(t);
    }
  };
  for (const r of reasons) {
    if (r.code === "engine-not-user") out.add("engine");
    else if (r.code === "unknown-slug")
      out.add(r.message.startsWith("Featured") ? "featured" : "player-role");
    else if (r.code === "topic-unanswered") {
      for (const t of r.message.replace(/^[^:]*:/, "").split(",")) byField(t.trim());
    } else if (r.code === "mismatch" || r.code === "source-unavailable") {
      byField(r.message.split(":")[0]?.trim() ?? "");
    }
  }
  return REQUIRED_TOPICS.filter((t) => out.has(t));
}

/** One playbook step's orders, each to the first live bot of its role (hired when there is none). */
function orderStep(
  wb: Workbench,
  n: number,
  name: string,
  items: { key: string; type?: MakerBotType; task: string; spec: { module?: string } }[],
): DirectorTurn {
  const type0 = name as MakerBotType;
  const spawn: { type: MakerBotType; name: string }[] = [];
  const hired = new Map<MakerBotType, BotRecord>();
  const orders: OrderSpec[] = [];
  let view = wb;
  for (const it of items) {
    const type = it.type ?? type0;
    let bot = hired.get(type);
    if (!bot) {
      const got = botFor(view, type);
      bot = got.bot;
      hired.set(type, bot);
      if (got.hire) {
        spawn.push({ type, name: got.hire.name });
        // The next hire sees this one (names and ids stay unique, as validateTurn assigns them).
        view = { ...view, bots: { ...view.bots, [bot.id]: bot } };
      }
    }
    orders.push({
      id: `fb${n}-${it.key}`.slice(0, 64),
      to: bot.id,
      task: clip(it.task, 1200),
      ...(it.spec.module !== undefined ? { module: it.spec.module } : {}),
      ...(bot.lead ? { styleNote: STYLE_NOTE } : {}),
    });
  }
  return {
    assessment: {
      satisfied: false,
      progressing: true,
      looping: false,
      note: `Director unavailable; the engine took the next playbook step: ${name}.`,
    },
    ...(spawn.length > 0 ? { spawn } : {}),
    orders,
  };
}
