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
 * `checkBudgets` keeps the softer signals: the "few left" warnings, the bounce limit (a work item past its
 * bounces fails its order and goes to the Director) and the stall counter. The forced final turn comes from the stall counter reaching 3.
 *
 * The limits in force live in the workbench (`wb.limits`, WO12.B9b): the reducer lifts them on a "continue"
 * (`crew.resume` from a budget pause → `continueStep`) and on a host `budget.raise` (→ `applyRaise`). Every reader
 * (the engine, `validate`, the ledger) goes through `budgetLimits`.
 */

import type { OrderId } from "@ce/contracts";
import {
  CONTINUE_COST_STEP_SHARE,
  CONTINUE_ORDERS_STEP,
  CONTINUE_TURNS_STEP,
  MAX_BOUNCES_PER_WORK,
  MAX_DIRECTOR_TURNS,
  MAX_ORDERS,
  MIN_RUN_BUDGET_USD,
  STALL_FORCE_FINAL_TURNS,
} from "./constants";
import type { BudgetLimits, RunBudget, Workbench } from "./types";

export type { BudgetLimits } from "./types";

export type BudgetKind = "turns" | "orders" | "bounces";

/** One budget at or near its limit. @public */
export interface BudgetBreach {
  kind: BudgetKind;
  used: number;
  limit: number;
  /** `bounces` only: the work key (a module id, else the sorted folded writes). */
  work?: string;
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

/**
 * The limits in force for a build: what a "continue" or a host raise stored in `wb.limits`, else the config's hard
 * cap and the constants. Every reader (the engine, `validate`, the ledger) goes through this one function.
 */
export function budgetLimits(wb: Workbench): BudgetLimits {
  return (
    wb.limits ?? {
      hardCapUsd: wb.config.hardCapUsd,
      maxOrders: MAX_ORDERS,
      maxDirectorTurns: MAX_DIRECTOR_TURNS,
    }
  );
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
  // Within MIN_RUN_BUDGET_USD of the cap no run can start any more (Z-fix): that is the cap too.
  if (wb.costUsd + MIN_RUN_BUDGET_USD > limits.hardCapUsd) {
    return {
      pause: "budget",
      which: "cost",
      used: wb.costUsd,
      limit: limits.hardCapUsd,
      reason:
        wb.costUsd >= limits.hardCapUsd
          ? `spent ${usd(wb.costUsd)}, at or over the hard cap of ${usd(limits.hardCapUsd)}`
          : `spent ${usd(wb.costUsd)}, too close to the hard cap of ${usd(limits.hardCapUsd)} to start another run`,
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

const LIMIT_KEY: Readonly<Record<BudgetWhich, keyof BudgetLimits>> = {
  cost: "hardCapUsd",
  orders: "maxOrders",
  turns: "maxDirectorTurns",
};

/**
 * What a "continue" without a raise does: lifts the limit the pause is about by one step (cost: half the configured
 * hard cap; orders: 50; turns: 30) from `max(used, limit)`, so an overshoot (limit $10, spent $16) doesn't re-pause at
 * once and the build pauses again one step later. `limits` are the new limits (the reducer stores them on the
 * `crew.resume` that ends a budget pause); `text` is display text only (the engine journals it as a heads-up).
 * Undefined when nothing is at its limit.
 */
export function continueStep(
  wb: Workbench,
): { which: BudgetWhich; limit: number; limits: BudgetLimits; text: string } | undefined {
  const limits = budgetLimits(wb);
  const d = decideBudget(wb, limits);
  if (!("pause" in d)) return undefined;
  const from = Math.max(d.used, d.limit);
  const limit =
    d.which === "cost"
      ? Math.round((from + wb.config.hardCapUsd * CONTINUE_COST_STEP_SHARE) * 100) / 100
      : from + (d.which === "orders" ? CONTINUE_ORDERS_STEP : CONTINUE_TURNS_STEP);
  const shown = d.which === "cost" ? limit.toFixed(2) : String(limit);
  return {
    which: d.which,
    limit,
    limits: { ...limits, [LIMIT_KEY[d.which]]: limit },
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
 * sake). Breaches are listed in `BudgetKind` order, bounces by work key. `exceeded` means nothing more of
 * that kind is allowed (a work item past its bounces fails its order) and fails nothing.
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

  const failures = wb.failuresByWork ?? {};
  for (const work of Object.keys(failures).sort()) {
    const n = failures[work] ?? 0;
    if (n > MAX_BOUNCES_PER_WORK) {
      exceeded.push({
        kind: "bounces",
        used: n,
        limit: MAX_BOUNCES_PER_WORK,
        work,
        reason: `${work} failed or bounced ${n} times, past ${MAX_BOUNCES_PER_WORK} and its escalation`,
      });
    } else if (n === MAX_BOUNCES_PER_WORK) {
      warn.push({
        kind: "bounces",
        used: n,
        limit: MAX_BOUNCES_PER_WORK,
        work,
        reason: `${work} failed or bounced ${n} times; the next attempt is its one escalation`,
      });
    }
  }

  const stall = stallOf(wb);
  return { exceeded, warn, stall, forceFinal: stall >= STALL_FORCE_FINAL_TURNS };
}

// ── The hard cap as a reservation (Z-fix) ────────────────────────────────────────────────────

/** A reservation of `capUsd` that the order's provider runs spend from. @public */
export function createRunBudget(capUsd: number): RunBudget {
  let spent = 0;
  return {
    capUsd,
    get spentUsd() {
      return spent;
    },
    left: () => Math.max(0, capUsd - spent),
    spend(usd) {
      if (Number.isFinite(usd) && usd > 0) spent += usd;
    },
  };
}

/**
 * What a new order may still reserve: the hard cap less what the build spent and what the running orders reserved.
 * A reservation counts only while its order is `running` (once the order ends, its cost is in `wb.costUsd`).
 */
export function spendableUsd(wb: Workbench, reserved: ReadonlyMap<OrderId, number>): number {
  let held = 0;
  for (const [id, usd] of reserved) if (wb.orders[id]?.state === "running") held += usd;
  return Math.max(0, budgetLimits(wb).hardCapUsd - wb.costUsd - held);
}
