/**
 * Event playout buffer (Burrow design §6): a small jitter buffer between the engine's event stream and the animated
 * renderer. Events wait `delayMs`, bursts coalesce, keyed events (hatching) are spaced `staggerMs` apart, and a capped
 * lane (flying notes) holds at most `laneCap` in flight. Pure and deterministic: the caller supplies `now`, there are
 * no timers and no DOM.
 *
 * Ordering: the queue is FIFO. An event that is not yet releasable (stagger, full lane) blocks later events of the
 * same key or lane from overtaking it; unrelated events keep flowing.
 */

export type PlayoutOptions<E> = {
  /** How long an event waits before release (~300). */
  delayMs: number;
  /** Merge `next` into a still-buffered `prev`; return `undefined` when they do not combine. */
  coalesce?: (prev: E, next: E) => E | undefined;
  /** Events sharing a key are released at least `staggerMs` apart. */
  staggerKey?: (e: E) => string | undefined;
  staggerMs?: number;
  /** Events in a lane have at most `laneCap` in flight (released, not yet settled). */
  lane?: (e: E) => string | undefined;
  laneCap?: number;
};

export type PlayoutBuffer<E> = {
  push(e: E, now: number): void;
  /** Events whose release time has come, in order. */
  drain(now: number): E[];
  /** The renderer finished playing a lane event; frees its lane slot. */
  settle(e: E): void;
  /** Earliest time a buffered event can be released on the clock alone; `undefined` if none (or all wait on settle). */
  nextDueAt(): number | undefined;
  size(): number;
};

type Entry<E> = { e: E; releaseAt: number };

export function createPlayoutBuffer<E>(opts: PlayoutOptions<E>): PlayoutBuffer<E> {
  const staggerMs = opts.staggerMs ?? 0;
  const laneCap = opts.laneCap ?? Number.POSITIVE_INFINITY;
  let queue: Entry<E>[] = [];
  const lastReleased = new Map<string, number>();
  const inFlight = new Map<string, number>();

  /**
   * Walk the queue in order, deciding for each entry the earliest time it could be released (or `undefined` when it
   * waits on a lane slot or behind a blocked same-key/lane event). Shared by `drain` and `nextDueAt`.
   */
  function plan(visit: (entry: Entry<E>, at: number, index: number) => void, now?: number): void {
    const projKey = new Map(lastReleased);
    const projLane = new Map(inFlight);
    const blockedKeys = new Set<string>();
    const blockedLanes = new Set<string>();
    queue.forEach((entry, index) => {
      const key = opts.staggerKey?.(entry.e);
      const lane = opts.lane?.(entry.e);
      const blocked =
        (key !== undefined && blockedKeys.has(key)) ||
        (lane !== undefined && (blockedLanes.has(lane) || (projLane.get(lane) ?? 0) >= laneCap));
      if (blocked) {
        if (key !== undefined) blockedKeys.add(key);
        if (lane !== undefined) blockedLanes.add(lane);
        return;
      }
      let at = entry.releaseAt;
      if (key !== undefined) {
        const last = projKey.get(key);
        if (last !== undefined) at = Math.max(at, last + staggerMs);
        // A released event is spaced from when it actually left, which may be later than it was due.
        projKey.set(key, now !== undefined && at <= now ? now : at);
      }
      if (lane !== undefined) projLane.set(lane, (projLane.get(lane) ?? 0) + 1);
      visit(entry, at, index);
    });
  }

  return {
    push(e, now) {
      if (opts.coalesce) {
        for (let i = queue.length - 1; i >= 0; i--) {
          const entry = queue[i];
          if (!entry) continue;
          const merged = opts.coalesce(entry.e, e);
          if (merged !== undefined) {
            entry.e = merged;
            return;
          }
        }
      }
      queue.push({ e, releaseAt: now + opts.delayMs });
    },

    drain(now) {
      const out: E[] = [];
      const released = new Set<number>();
      // A clock-late entry blocks later same-key events by the stagger rule; entries not yet due are not released,
      // but plan() treats them as scheduled, so re-check due-ness here and block what follows them.
      const skippedKeys = new Set<string>();
      const skippedLanes = new Set<string>();
      plan((entry, at, index) => {
        const key = opts.staggerKey?.(entry.e);
        const lane = opts.lane?.(entry.e);
        if (
          at > now ||
          (key !== undefined && skippedKeys.has(key)) ||
          (lane !== undefined && skippedLanes.has(lane))
        ) {
          if (key !== undefined) skippedKeys.add(key);
          if (lane !== undefined) skippedLanes.add(lane);
          return;
        }
        released.add(index);
        out.push(entry.e);
        if (key !== undefined) lastReleased.set(key, now);
        if (lane !== undefined) inFlight.set(lane, (inFlight.get(lane) ?? 0) + 1);
      }, now);
      if (released.size > 0) queue = queue.filter((_, i) => !released.has(i));
      return out;
    },

    settle(e) {
      const lane = opts.lane?.(e);
      if (lane === undefined) return;
      const n = inFlight.get(lane) ?? 0;
      if (n > 0) inFlight.set(lane, n - 1);
    },

    nextDueAt() {
      let min: number | undefined;
      plan((_, at) => {
        if (min === undefined || at < min) min = at;
      });
      return min;
    },

    size: () => queue.length,
  };
}
