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
 */
import { DirectorTurn, type MakerBotType, type OrderSpec, type Slot } from "@ce/contracts";
import { checkBudgets } from "./budgets";
import { evaluateFinish } from "./gates";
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
  Rejection,
  Workbench,
} from "./types";
import { validateTurn } from "./validate";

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
      ...(deps.lookup !== undefined ? { lookup: deps.lookup } : {}),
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
    : fallbackTurn(wb);
  return [
    failed,
    ...settle(wb, turn, { idx: deps.idx, now, forced: forceFinal, consumedCustomer: 0 }),
  ];
}

interface SettleOpts {
  idx: DatasetIndex;
  now: number;
  forced: boolean;
  consumedCustomer: number;
  lookup?: DatasetLookup;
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
  const v = validateTurn(turn, wb, o.idx, o.now);
  const rejections: Rejection[] = [...v.rejections];
  const { finish, ...rest } = v.accepted;
  let accepted: DirectorTurn = rest;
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
    const verdict = evaluateFinish(after);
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
    // The build ends with this turn: new bots, orders and questions would never be used.
    const { spawn, orders, ask, ...kept } = accepted;
    const why = "the build ends with this turn";
    if (ask) rejections.push({ path: "ask", reason: `no question card: ${why}` });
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

/** A deterministic finish: title and pitch from the blueprint's meta, else the case file, else the request. */
function finishTurn(wb: Workbench, note: string): DirectorTurn {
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
 * the module notes). Pure and deterministic; validate it like any turn.
 */
export function fallbackTurn(wb: Workbench): DirectorTurn {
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
