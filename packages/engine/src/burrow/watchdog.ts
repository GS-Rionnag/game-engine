/** Per-run inactivity watchdog (design spec §4.5). Time comes from the injected `Clock`. */
import type { Clock } from "./types";

export interface WatchdogOptions {
  /** No `touch` within this long of creation → fire (the run never started streaming). */
  startWindowMs: number;
  /** No `touch` for this long after the last one → fire. */
  idleMs: number;
}

export interface Watchdog {
  /** Any stream activity: restarts the idle window. No-op once stopped or fired. */
  touch(): void;
  /** Cancels the timer. Idempotent. */
  stop(): void;
}

/**
 * Fires `onFire` once, when the run shows no activity: no `touch` within `startWindowMs` of
 * creation, or none for `idleMs` after the last one. Firing stops the watchdog; `stop()` cancels it.
 */
export function createWatchdog(
  clock: Clock,
  { startWindowMs, idleMs }: WatchdogOptions,
  onFire: () => void,
): Watchdog {
  let done = false;
  let cancel: (() => void) | undefined;

  const arm = (ms: number): void => {
    cancel?.();
    cancel = clock.setTimer(ms, () => {
      if (done) return;
      done = true;
      cancel = undefined;
      onFire();
    });
  };

  arm(startWindowMs);

  return {
    touch() {
      if (!done) arm(idleMs);
    },
    stop() {
      done = true;
      cancel?.();
      cancel = undefined;
    },
  };
}
