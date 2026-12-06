/**
 * Per-build budgets and the stall counter (WO11.B2b3, spec §4.5). Pure: reads a `Workbench` and the
 * times it is handed; no `node:*`, no timers.
 *
 * | kind      | warn                              | exceeded (used ≥ limit)                      | fatal |
 * |-----------|-----------------------------------|----------------------------------------------|-------|
 * | turns     | ≤ 2 turns left                    | all 16 used: no turn left                    | yes   |
 * | orders    | ≤ 5 orders left                   | all 30 used: no new orders                   | no    |
 * | softUsd   | spent ≥ soft cap (below the hard) | —                                            | —     |
 * | hardUsd   | —                                 | spent ≥ hard cap                             | yes   |
 * | wallClock | ≥ 80% of the cap elapsed          | the cap elapsed                              | yes   |
 * | bounces   | a slot at 2: escalation is next   | a slot past 2 (escalation failed too)        | no    |
 * | cards     | —                                 | both question cards used: no new card        | no    |
 *
 * `fatal` means the engine fails the build (`build.fail` with the reasons). A non-fatal `exceeded`
 * means nothing more of that kind is allowed: `validate` rejects new orders/cards, and a slot past its
 * bounces fails its order and goes to the Director.
 *
 * The forced final turn comes from two sources: the stall counter reaching 3, or the next Director
 * turn being the last one the turn budget allows (16th). An invalid finish on it → `build.failed`.
 */
import type { Slot } from "@ce/contracts";
import {
  MAX_BOUNCES_PER_SLOT,
  MAX_DIRECTOR_TURNS,
  MAX_ORDERS,
  MAX_QUESTION_CARDS,
  STALL_FORCE_FINAL_TURNS,
} from "./constants";
import type { Workbench } from "./types";

export type BudgetKind =
  | "turns"
  | "orders"
  | "softUsd"
  | "hardUsd"
  | "wallClock"
  | "bounces"
  | "cards";

/** One budget at or near its cap. @public */
export interface BudgetBreach {
  kind: BudgetKind;
  used: number;
  limit: number;
  /** `bounces` only: the slot. */
  slot?: Slot;
  /** The engine fails the build. */
  fatal: boolean;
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

/** Warn when this many Director turns or fewer are left. */
const TURNS_WARN_LEFT = 2;
/** Warn when this many orders or fewer are left (matches the forecast's > 25-order warning). */
const ORDERS_WARN_LEFT = 5;
/** Warn once this share of the wall-clock cap has elapsed. */
const WALL_CLOCK_WARN_SHARE = 0.8;

const usd = (n: number): string => `$${n.toFixed(2)}`;
const minutes = (ms: number): string => `${Math.round(ms / 60_000)} min`;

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
 * Every budget of the build at `now`. `startedAt` is when the build started (the `build.start`
 * journal record's `at`): the workbench doesn't hold it, and the wall clock runs from it. Breaches
 * are listed in `BudgetKind` order, bounces by slot.
 */
export function checkBudgets(wb: Workbench, now: number, startedAt: number): BudgetCheck {
  const exceeded: BudgetBreach[] = [];
  const warn: BudgetBreach[] = [];
  const cfg = wb.config;

  const turns = wb.turns.length;
  if (turns >= MAX_DIRECTOR_TURNS) {
    exceeded.push({
      kind: "turns",
      used: turns,
      limit: MAX_DIRECTOR_TURNS,
      fatal: true,
      reason: `all ${MAX_DIRECTOR_TURNS} Director turns are used`,
    });
  } else if (MAX_DIRECTOR_TURNS - turns <= TURNS_WARN_LEFT) {
    warn.push({
      kind: "turns",
      used: turns,
      limit: MAX_DIRECTOR_TURNS,
      fatal: false,
      reason: `${MAX_DIRECTOR_TURNS - turns} of ${MAX_DIRECTOR_TURNS} Director turns left; aim to finish`,
    });
  }

  const orders = Object.keys(wb.orders).length;
  if (orders >= MAX_ORDERS) {
    exceeded.push({
      kind: "orders",
      used: orders,
      limit: MAX_ORDERS,
      fatal: false,
      reason: `all ${MAX_ORDERS} orders are used; finish with what the crew has`,
    });
  } else if (MAX_ORDERS - orders <= ORDERS_WARN_LEFT) {
    warn.push({
      kind: "orders",
      used: orders,
      limit: MAX_ORDERS,
      fatal: false,
      reason: `${MAX_ORDERS - orders} of ${MAX_ORDERS} orders left`,
    });
  }

  if (wb.costUsd >= cfg.hardCapUsd) {
    exceeded.push({
      kind: "hardUsd",
      used: wb.costUsd,
      limit: cfg.hardCapUsd,
      fatal: true,
      reason: `spent ${usd(wb.costUsd)}, at or over the hard cap of ${usd(cfg.hardCapUsd)}`,
    });
  } else if (wb.costUsd >= cfg.softCapUsd) {
    warn.push({
      kind: "softUsd",
      used: wb.costUsd,
      limit: cfg.softCapUsd,
      fatal: false,
      reason: `spent ${usd(wb.costUsd)}, past the soft cap of ${usd(cfg.softCapUsd)} (hard cap ${usd(cfg.hardCapUsd)})`,
    });
  }

  const elapsed = Math.max(0, now - startedAt);
  if (elapsed >= cfg.wallClockMs) {
    exceeded.push({
      kind: "wallClock",
      used: elapsed,
      limit: cfg.wallClockMs,
      fatal: true,
      reason: `the build has run ${minutes(elapsed)}, at or over its ${minutes(cfg.wallClockMs)} limit`,
    });
  } else if (elapsed >= cfg.wallClockMs * WALL_CLOCK_WARN_SHARE) {
    warn.push({
      kind: "wallClock",
      used: elapsed,
      limit: cfg.wallClockMs,
      fatal: false,
      reason: `${minutes(cfg.wallClockMs - elapsed)} of the ${minutes(cfg.wallClockMs)} build time left`,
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
        fatal: false,
        reason: `${slot} failed or bounced ${n} times, past ${MAX_BOUNCES_PER_SLOT} and its escalation`,
      });
    } else if (n === MAX_BOUNCES_PER_SLOT) {
      warn.push({
        kind: "bounces",
        used: n,
        limit: MAX_BOUNCES_PER_SLOT,
        slot,
        fatal: false,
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
      fatal: false,
      reason: `both question cards are used; no more questions to the player`,
    });
  }

  const stall = stallOf(wb);
  const lastTurnNext = turns === MAX_DIRECTOR_TURNS - 1;
  return {
    exceeded,
    warn,
    stall,
    forceFinal: stall >= STALL_FORCE_FINAL_TURNS || lastTurnNext,
  };
}
