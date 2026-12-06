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

export const MAX_DIRECTOR_TURNS = 16;
export const MAX_ORDERS = 30;
/** Bounces (and failures) per slot before the one escalation, then fail. */
export const MAX_BOUNCES_PER_SLOT = 2;
export const MAX_QUESTION_CARDS = 2;
/** Director turns in a row with no accepted write before a stall notice. */
export const STALL_NOTICE_TURNS = 2;
/** Director turns in a row with no accepted write before the forced final turn. */
export const STALL_FORCE_FINAL_TURNS = 3;

/**
 * Default $ soft cap: warns the Director. A typical build (4–7 maker runs, 4–6 Director turns, an
 * Inspector, a critic panel) reports roughly $1–3 of `total_cost_usd`; $5 leaves room for fix rounds.
 */
export const DEFAULT_SOFT_CAP_USD = 5;
/** Default $ hard cap: the build fails rather than spend more. Twice the soft cap. */
export const DEFAULT_HARD_CAP_USD = 10;
/**
 * Default wall-clock cap. Typical builds finish in 10–20 minutes; 45 minutes allows a quota pause
 * or a retry storm without letting a stuck build run all evening.
 */
export const DEFAULT_WALL_CLOCK_MS = 45 * 60_000;

// ── Slots ───────────────────────────────────────────────────────────────────────────────────────

/** The kind of a slot: `"dialogue/moth-warden"` → `"dialogue"`, `"case"` → `"case"`. */
export function slotKind(slot: Slot): SlotKind {
  const slash = slot.indexOf("/");
  return (slash === -1 ? slot : slot.slice(0, slash)) as SlotKind;
}
