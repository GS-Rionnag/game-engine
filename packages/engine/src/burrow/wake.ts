/**
 * When the Director takes its next turn (WO11.B2b4, spec §4.2 "Wake rules"). Pure: the engine shell
 * feeds it times and arms one timer at `dueAt`; no `node:*`, no timers here.
 *
 * - At most one pending Director turn: triggers coalesce, and the turn is due `debounceMs` after the
 *   FIRST trigger (a stream of triggers can't push it back forever).
 * - A trigger while a turn runs queues exactly one follow-up (however many arrive); it becomes due
 *   `debounceMs` after that turn ends.
 * - A turn is never due while one is running.
 */
import { DIRECTOR_DEBOUNCE_MS } from "./constants";

export interface WakeState {
  /** A Director turn is running now. */
  readonly running: boolean;
  /** One turn is wanted (next, or after the running one). */
  readonly pending: boolean;
  /** When the pending turn may start; set only while idle and pending. */
  readonly dueAt?: number;
}

/** No turn running, none wanted. */
export const WAKE_IDLE: WakeState = Object.freeze({ running: false, pending: false });

/** A turn trigger arrived at `now` (an order ended, a customer message, a gate refusal…). */
export function onTrigger(
  s: WakeState,
  now: number,
  debounceMs: number = DIRECTOR_DEBOUNCE_MS,
): WakeState {
  if (s.running) return s.pending ? s : { running: true, pending: true };
  if (s.pending && s.dueAt !== undefined) return s; // coalesce: keep the earliest dueAt
  return { running: false, pending: true, dueAt: now + debounceMs };
}

/** The pending turn started at `now`; triggers from here on queue the one follow-up. */
export function onTurnStart(_s: WakeState, _now: number): WakeState {
  return { running: true, pending: false };
}

/** The running turn ended at `now`; a queued follow-up becomes due after the debounce. */
export function onTurnEnd(
  s: WakeState,
  now: number,
  debounceMs: number = DIRECTOR_DEBOUNCE_MS,
): WakeState {
  return s.pending ? { running: false, pending: true, dueAt: now + debounceMs } : WAKE_IDLE;
}

/** Whether the pending turn may start at `now`. */
export function due(s: WakeState, now: number): boolean {
  return !s.running && s.pending && s.dueAt !== undefined && now >= s.dueAt;
}
