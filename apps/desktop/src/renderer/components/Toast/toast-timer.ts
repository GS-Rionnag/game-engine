export interface DismissTimer {
  /** Stop the clock and keep the time that is left. No-op when already paused or finished. */
  pause(): void;
  /** Restart the clock with the time that was left. No-op when running or finished. */
  resume(): void;
  /** Never fire. */
  cancel(): void;
}

/**
 * A pausable countdown. The toast pauses it while hovered, focused or while the window is hidden (DESIGN.md 5),
 * and resumes with the time that remained instead of starting over.
 */
export function createDismissTimer(ms: number, onDone: () => void): DismissTimer {
  let remaining = ms;
  let startedAt = 0;
  let handle: ReturnType<typeof setTimeout> | undefined;
  let finished = false;

  const run = () => {
    startedAt = Date.now();
    handle = setTimeout(() => {
      handle = undefined;
      finished = true;
      onDone();
    }, remaining);
  };
  run();

  return {
    pause() {
      if (handle === undefined) return;
      clearTimeout(handle);
      handle = undefined;
      remaining = Math.max(0, remaining - (Date.now() - startedAt));
    },
    resume() {
      if (handle !== undefined || finished) return;
      run();
    },
    cancel() {
      if (handle !== undefined) clearTimeout(handle);
      handle = undefined;
      finished = true;
    },
  };
}
