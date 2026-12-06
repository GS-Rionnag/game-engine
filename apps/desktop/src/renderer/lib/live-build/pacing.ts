/**
 * The presentation queue (DESIGN.md 4.2). Events can burst; visual steps play at least 120 ms apart, 50 ms apart
 * with more than 6 queued, and with more than 20 queued the rest apply at once under one 200 ms cross-fade.
 */

const STEP_MS = 120;
const FAST_STEP_MS = 50;
const FAST_OVER = 6;
const FLUSH_OVER = 20;

export function pacingFor(pending: number): { delayMs: number; flush: boolean } {
  if (pending > FLUSH_OVER) return { delayMs: 0, flush: true };
  return { delayMs: pending > FAST_OVER ? FAST_STEP_MS : STEP_MS, flush: false };
}

/** Visual steps the presentation has not reached yet. */
export function pendingSteps(steps: readonly number[], cursor: number): number[] {
  return steps.filter((s) => s > cursor);
}
