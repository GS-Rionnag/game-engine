/**
 * Per-build budgets and the stall counter (WO11.B2b3, spec §4.5; Phase N §2.5 / WO12.B9). Pure: reads a
 * `Workbench`; no `node:*`, no timers.
 *
 * No cap ever fails a build, and time never stops one (`wallClockMs` is not read). `decideBudget` turns
 * the three hard limits and the soft $ cap into one decision:
 *
 * | which  | limit                    | decision                                              |
 * |--------|--------------------------|-------------------------------------------------------|
 * | cost   | spent ≥ hard cap         | `pause` (continue / raise / stop is the player's call) |
 * | orders | orders ≥ `maxOrders`     | `pause`                                               |
 * | turns  | turns ≥ `maxDirectorTurns` | `pause`                                             |
 * | cost   | spent ≥ soft cap         | `notice` (once, to the Director)                      |
 *
 * `checkBudgets` keeps the softer signals: the "few left" warnings, the bounce and card limits (a slot
 * past its bounces fails its order and goes to the Director; no new card past the second) and the
 * stall counter. The forced final turn comes from the stall counter reaching 3.
 *
 * `applyRaise` validates a `budget.raise` against the current limits; the reducer wires it (B1b).
 */
import type { Slot } from "@ce/contracts";
import {
  CONTINUE_COST_STEP_SHARE,
  CONTINUE_ORDERS_STEP,
  CONTINUE_TURNS_STEP,
  MAX_BOUNCES_PER_SLOT,
  MAX_DIRECTOR_TURNS,
  MAX_ORDERS,
  MAX_QUESTION_CARDS,
  STALL_FORCE_FINAL_TURNS,
} from "./constants";
import type { Workbench } from "./types";

export type BudgetKind = "turns" | "orders" | "bounces" | "cards";

/** One budget at or near its limit. @public */
export interface BudgetBreach {
  kind: BudgetKind;
  used: number;
  limit: number;
  /** `bounces` only: the slot. */
  slot?: Slot;
  /** Plain words for the Director's ledger. */
  reason: string;
}

/** @public */
export type StallCount = 0 | 1 | 2 | 3;

export interface BudgetCheck {
  exceeded: BudgetBreach[];
  warn: BudgetBreach[];
  /**
   * Trailing Director turns with no accepted write after them, capped at 3. At
   * `STALL_NOTICE_TURNS` (2) the Director gets a notice; at `STALL_FORCE_FINAL_TURNS` (3) the next
   * turn is forced final.
   */
  stall: StallCount;
  forceFinal: boolean;
}

/** The limits a `budget.raise` can lift. @public */
export interface BudgetLimits {
  hardCapUsd: number;
  maxOrders: number;
  maxDirectorTurns: number;
}

/** What a budget pause is about. @public */
export type BudgetWhich = "cost" | "orders" | "turns";

/** @public */
export type BudgetDecision =
  | { ok: true }
  /** The soft $ cap is reached: tell the Director (once; the engine remembers). */
  | { notice: "soft"; used: number; limit: number; reason: string }
  /** A hard limit is reached: `crew.pause { reason: "budget" }`, never a failure. */
  | { pause: "budget"; which: BudgetWhich; used: number; limit: number; reason: string };

/** A `budget.raise` as the action carries it. @public */
export type BudgetRaise = Partial<BudgetLimits>;

/** @public */
export type RaiseResult = { ok: true; limits: BudgetLimits } | { ok: false; reason: string };

/** Warn when this many Director turns or fewer are left. */
const TURNS_WARN_LEFT = 2;
/** Warn when this many orders or fewer are left. */
const ORDERS_WARN_LEFT = 5;

const usd = (n: number): string => `$${n.toFixed(2)}`;

/** Starts the engine message that records a lifted limit: `Budget limit orders: 250. …`. */
const LIMIT_TAG = /^Budget limit (cost|orders|turns): (\d+(?:\.\d+)?)\./;

/**
 * The limits in force for a build: the config's hard cap and the constants, then every limit a
 * "continue" lifted (the engine journals each as a `Budget limit …` message, so a replay agrees; the
 * last one per limit wins). B1b keeps raised limits in the workbench and reads them here; every
 * reader (the engine, `validate`) goes through this one function.
 */
export function budgetLimits(wb: Workbench): BudgetLimits {
  const limits: BudgetLimits = {
    hardCapUsd: wb.config.hardCapUsd,
    maxOrders: MAX_ORDERS,
    maxDirectorTurns: MAX_DIRECTOR_TURNS,
  };
  for (const m of wb.messages) {
    if (m.from !== "engine" || m.kind !== "heads-up") continue;
    const hit = LIMIT_TAG.exec(m.text);
    if (!hit) continue;
    const value = Number(hit[2]);
    if (hit[1] === "cost") limits.hardCapUsd = value;
    else if (hit[1] === "orders") limits.maxOrders = value;
    else limits.maxDirectorTurns = value;
  }
  return limits;
}

/**
 * Pause, notice or nothing. All three hard limits are checked (cost, then orders, then turns) and the
 * first one at its limit pauses; a hard limit wins over the soft notice. Never fails the build.
 */
export function decideBudget(
  wb: Workbench,
  limits: BudgetLimits = budgetLimits(wb),
): BudgetDecision {
  const cfg = wb.config;
  const orders = Object.keys(wb.orders).length;
  const turns = wb.turns.length;
  if (wb.costUsd >= limits.hardCapUsd) {
    return {
      pause: "budget",
      which: "cost",
      used: wb.costUsd,
      limit: limits.hardCapUsd,
      reason: `spent ${usd(wb.costUsd)}, at or over the hard cap of ${usd(limits.hardCapUsd)}`,
    };
  }
  if (orders >= limits.maxOrders) {
    return {
      pause: "budget",
      which: "orders",
      used: orders,
      limit: limits.maxOrders,
      reason: `all ${limits.maxOrders} orders are used`,
    };
  }
  if (turns >= limits.maxDirectorTurns) {
    return {
      pause: "budget",
      which: "turns",
      used: turns,
      limit: limits.maxDirectorTurns,
      reason: `all ${limits.maxDirectorTurns} Director turns are used`,
    };
  }
  if (wb.costUsd >= cfg.softCapUsd) {
    return {
      notice: "soft",
      used: wb.costUsd,
      limit: cfg.softCapUsd,
      reason: `spent ${usd(wb.costUsd)}, past the soft cap of ${usd(cfg.softCapUsd)} (hard cap ${usd(limits.hardCapUsd)})`,
    };
  }
  return { ok: true };
}

/**
 * What a "continue" without a raise does: lifts the limit the pause is about by one step (cost: half
 * the configured hard cap; orders: 50; turns: 30), so the build pauses again one step later. The text
 * is the engine message that records it (`budgetLimits` reads it back). Undefined when nothing is at
 * its limit.
 */
export function continueStep(
  wb: Workbench,
): { which: BudgetWhich; limit: number; text: string } | undefined {
  const d = decideBudget(wb);
  if (!("pause" in d)) return undefined;
  const limit =
    d.which === "cost"
      ? Math.round((d.limit + wb.config.hardCapUsd * CONTINUE_COST_STEP_SHARE) * 100) / 100
      : d.limit + (d.which === "orders" ? CONTINUE_ORDERS_STEP : CONTINUE_TURNS_STEP);
  const shown = d.which === "cost" ? limit.toFixed(2) : String(limit);
  return {
    which: d.which,
    limit,
    text: `Budget limit ${d.which}: ${shown}. The player continued the build; the crew pauses again there.`,
  };
}

const LIMIT_FIELDS: readonly {
  key: keyof BudgetLimits;
  name: string;
  integer: boolean;
}[] = [
  { key: "hardCapUsd", name: "the hard cap", integer: false },
  { key: "maxOrders", name: "the order limit", integer: true },
  { key: "maxDirectorTurns", name: "the Director turn limit", integer: true },
];

/**
 * A `budget.raise` against the current limits: at least one field, each given value a finite number
 * above the current one (counts: whole numbers). Returns the new limits, or why it is refused. Pure.
 */
export function applyRaise(limits: BudgetLimits, raise: BudgetRaise): RaiseResult {
  const next = { ...limits };
  let changed = 0;
  for (const f of LIMIT_FIELDS) {
    const v = raise[f.key];
    if (v === undefined) continue;
    if (typeof v !== "number" || !Number.isFinite(v)) {
      return { ok: false, reason: `${f.name} must be a number` };
    }
    if (f.integer && !Number.isInteger(v)) {
      return { ok: false, reason: `${f.name} must be a whole number` };
    }
    if (v <= limits[f.key]) {
      return { ok: false, reason: `${f.name} must be above the current ${limits[f.key]}` };
    }
    next[f.key] = v;
    changed++;
  }
  if (changed === 0) return { ok: false, reason: "raise at least one limit" };
  return { ok: true, limits: next };
}

/**
 * Consecutive Director turns, newest first, after which no write was accepted: a turn's writes are
 * the accepted writes between it and the next turn (or now, for the latest turn).
 */
function stallOf(wb: Workbench): StallCount {
  let stall = 0;
  let after = wb.appliedWrites;
  for (let i = wb.turns.length - 1; i >= 0 && stall < STALL_FORCE_FINAL_TURNS; i--) {
    const before = wb.turns[i]?.appliedWritesBefore ?? 0;
    if (after > before) break;
    stall++;
    after = before;
  }
  return stall as StallCount;
}

/**
 * The softer budget signals of the build. Time is not a budget (the arguments stay for the callers'
 * sake). Breaches are listed in `BudgetKind` order, bounces by slot. `exceeded` means nothing more of
 * that kind is allowed (a slot past its bounces fails its order; no new question card) and fails nothing.
 */
export function checkBudgets(
  wb: Workbench,
  _now: number,
  _startedAt: number,
  limits: BudgetLimits = budgetLimits(wb),
): BudgetCheck {
  const exceeded: BudgetBreach[] = [];
  const warn: BudgetBreach[] = [];

  const turns = wb.turns.length;
  const turnsLeft = limits.maxDirectorTurns - turns;
  if (turnsLeft > 0 && turnsLeft <= TURNS_WARN_LEFT) {
    warn.push({
      kind: "turns",
      used: turns,
      limit: limits.maxDirectorTurns,
      reason: `${turnsLeft} of ${limits.maxDirectorTurns} Director turns left; the crew then pauses for the player`,
    });
  }

  const orders = Object.keys(wb.orders).length;
  const ordersLeft = limits.maxOrders - orders;
  if (ordersLeft > 0 && ordersLeft <= ORDERS_WARN_LEFT) {
    warn.push({
      kind: "orders",
      used: orders,
      limit: limits.maxOrders,
      reason: `${ordersLeft} of ${limits.maxOrders} orders left`,
    });
  }

  for (const slot of Object.keys(wb.failuresBySlot).sort()) {
    const n = wb.failuresBySlot[slot] ?? 0;
    if (n > MAX_BOUNCES_PER_SLOT) {
      exceeded.push({
        kind: "bounces",
        used: n,
        limit: MAX_BOUNCES_PER_SLOT,
        slot,
        reason: `${slot} failed or bounced ${n} times, past ${MAX_BOUNCES_PER_SLOT} and its escalation`,
      });
    } else if (n === MAX_BOUNCES_PER_SLOT) {
      warn.push({
        kind: "bounces",
        used: n,
        limit: MAX_BOUNCES_PER_SLOT,
        slot,
        reason: `${slot} failed or bounced ${n} times; the next attempt is its one escalation`,
      });
    }
  }

  const cards = wb.questionCards.used;
  if (cards >= MAX_QUESTION_CARDS) {
    exceeded.push({
      kind: "cards",
      used: cards,
      limit: MAX_QUESTION_CARDS,
      reason: `both question cards are used; no more questions to the player`,
    });
  }

  const stall = stallOf(wb);
  return { exceeded, warn, stall, forceFinal: stall >= STALL_FORCE_FINAL_TURNS };
}
