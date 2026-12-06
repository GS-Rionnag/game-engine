/**
 * Burrow engine constants. Resource numbers follow the B0 calibration (docs/superpowers/research/2026-12-06-b0-*.md);
 * budgets follow the design spec §4.5. Pure: no `node:*`, no timers.
 */
import type { Slot } from "@ce/contracts";
import type { SlotKind } from "./types";

export { CREW_CAPS, PER_TYPE_RUNNING_CAPS } from "@ce/contracts";

// ── Resources (B0) ──────────────────────────────────────────────────────────────────────────────

/** Resident memory of one `claude` run. */
export const MEM_PER_RUN_MB = 600;
/** Extra memory of a run that also starts an MCP server. */
export const MCP_EXTRA_MB = 150;
/** Memory left free for the OS, the app and the renderer lane. */
export const MEM_RESERVE_MB = 1536;
/** At most one spawn per this many ms. */
export const SPAWN_STAGGER_MS = 300;
/** Same-prefix siblings wait at most this long for the first run's first stream event (prompt cache). */
export const SAME_PREFIX_HOLD_MS = 5000;
/** A run that shows no stream event within this window after spawn is treated as hung. */
export const START_WINDOW_MS = 30_000;
/** Inactivity watchdog: no stream event for this long kills the run tree (then retry ≤ 2). */
export const WATCHDOG_IDLE_MS = { noTools: 90_000, tools: 300_000 } as const;

/** How many runs fit in free memory: ⌊(freeMemMb − 1536) / perRunMb⌋, never negative. */
export function memoryCap(freeMemMb: number, perRunMb: number = MEM_PER_RUN_MB): number {
  return Math.max(0, Math.floor((freeMemMb - MEM_RESERVE_MB) / perRunMb));
}

// ── Director ────────────────────────────────────────────────────────────────────────────────────

/** Wake debounce: at most one pending Director turn, coalesced over this window. */
export const DIRECTOR_DEBOUNCE_MS = 2000;
/** Token cap of the Director summary (spec: ~6–8K). */
export const LEDGER_CAP_TOKENS = 7000;

// ── Budgets per build (spec §4.5) ───────────────────────────────────────────────────────────────

/** Director turns before the crew pauses for the player (Phase N §2.5; no cap fails a build). */
export const MAX_DIRECTOR_TURNS = 150;
/** Orders before the crew pauses for the player (Phase N §2.5). */
export const MAX_ORDERS = 200;
/** A "continue" without a raise lifts the hard $ cap by this share of the configured hard cap. */
export const CONTINUE_COST_STEP_SHARE = 0.5;
/** A "continue" lifts the order limit by this many orders. */
export const CONTINUE_ORDERS_STEP = 50;
/** A "continue" lifts the Director turn limit by this many turns. */
export const CONTINUE_TURNS_STEP = 30;
/** Bounces (and failures) per slot before the one escalation, then fail. */
export const MAX_BOUNCES_PER_SLOT = 2;
export const MAX_QUESTION_CARDS = 2;
/** Director turns in a row with no accepted write before a stall notice. */
export const STALL_NOTICE_TURNS = 2;
/** Director turns in a row with no accepted write before the forced final turn. */
export const STALL_FORCE_FINAL_TURNS = 3;

/** The soft $ cap as a share of the hard cap. */
const SOFT_CAP_RATIO = 0.5;
/** Default $ hard cap: the crew pauses and the player chooses (continue / raise / stop); the build never fails on it. */
export const DEFAULT_HARD_CAP_USD = 10;
/**
 * Default $ soft cap: one notice to the Director. A typical build (4–7 maker runs, 4–6 Director
 * turns, an Inspector, a critic panel) reports roughly $1–3 of `total_cost_usd`; $5 leaves room for
 * fix rounds.
 */
export const DEFAULT_SOFT_CAP_USD = DEFAULT_HARD_CAP_USD * SOFT_CAP_RATIO;
/**
 * Default wall-clock cap. No longer enforced (Phase N §2.5: time never stops a build); the field
 * stays required in `BurrowConfig` until D1e drops it.
 */
export const DEFAULT_WALL_CLOCK_MS = 45 * 60_000;

// ── Slots ───────────────────────────────────────────────────────────────────────────────────────

/** The kind of a slot: `"dialogue/moth-warden"` → `"dialogue"`, `"case"` → `"case"`. */
export function slotKind(slot: Slot): SlotKind {
  const slash = slot.indexOf("/");
  return (slash === -1 ? slot : slot.slice(0, slash)) as SlotKind;
}
