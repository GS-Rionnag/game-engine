/**
 * Burrow quota pacing (WO11.B2d2). Pure: no clock, no timers, no I/O; every function takes `now`.
 *
 * AIMD on `rate_limit_event` utilization (design §4.5): a reading ≥ 0.8 halves the throttle (never
 * below 1) and restarts the clean timer; every full 2 clean minutes adds 1, up to the crew's running
 * cap. A `rejected` status pauses the crew until the window resets: at most 2 such waits, none
 * further than 24 h away, otherwise the build fails with a plain reason. A quota pause never counts
 * as a failure; the engine journals `crew.pause` / `crew.resume` and keeps `order.retry` out of it.
 *
 * `throttle` is the most orders the quota lets run at once; hand it to the scheduler's `throttle`.
 */

/** Utilization at or above this halves the throttle. */
const QUOTA_HIGH_UTILIZATION = 0.8;
/** One clean stretch of this length earns +1 throttle. */
export const QUOTA_CLEAN_MS = 2 * 60_000;
/** A pause that would last longer than this fails the build instead. */
export const QUOTA_MAX_WAIT_MS = 24 * 3_600_000;
/** Most quota waits per build; the next rejection fails. */
const QUOTA_MAX_WAITS = 2;
/** Pause length when a rejection names no reset time. */
const UNKNOWN_RESET_PAUSE_MS = 5 * 60_000;
/** Timestamps below this are epoch seconds (the CLI's unit), at or above it epoch milliseconds. */
const SECONDS_BELOW = 1e11;

export interface QuotaState {
  /** Max orders running at once the quota allows: 1 … cap. */
  throttle: number;
  /** Start of the current clean stretch (ms); advances by 2 minutes per +1 earned. */
  cleanSince: number;
  /** Rejection pauses taken so far. */
  waits: number;
}

/**
 * What the engine reads off one `rate_limit_event`: `utilization` is the highest of
 * `rate_limit_info.unifiedWindows.*.utilization`; `status` is `rate_limit_info.status`
 * ("allowed", "allowed_warning", "rejected", …); `resetsAt` is the matching window's reset time,
 * epoch seconds as the CLI sends it (epoch milliseconds are accepted too).
 */
export interface RateEvent {
  utilization?: number;
  status: string;
  resetsAt?: number;
}

export interface RateOutcome {
  q: QuotaState;
  /** Pause the crew until this time (ms). */
  pauseUntil?: number;
  /** Fail the build; a plain-language reason for the customer. */
  fail?: string;
}

/** Unthrottled, no waits. `cleanSince` is 0 until the first high reading sets it. */
export function initialQuota(cap: number): QuotaState {
  return { throttle: Math.max(1, cap), cleanSince: 0, waits: 0 };
}

const toMs = (t: number): number => (t < SECONDS_BELOW ? t * 1000 : t);

function halve(q: QuotaState, cap: number, cleanSince: number): QuotaState {
  const current = Math.min(q.throttle, Math.max(1, cap));
  return { ...q, throttle: Math.max(1, Math.floor(current / 2)), cleanSince };
}

/** Apply one rate-limit reading. */
export function onRateEvent(q: QuotaState, e: RateEvent, now: number, cap: number): RateOutcome {
  if (e.status === "rejected") {
    const resetMs = e.resetsAt === undefined ? now + UNKNOWN_RESET_PAUSE_MS : toMs(e.resetsAt);
    if (resetMs - now > QUOTA_MAX_WAIT_MS) {
      return {
        q,
        fail: "The usage limit won't reset for more than a day, so the build can't wait it out.",
      };
    }
    if (q.waits >= QUOTA_MAX_WAITS) {
      return {
        q: { ...q, waits: q.waits + 1 },
        fail: "The usage limit was hit again after waiting twice, so the build is stopping.",
      };
    }
    const pauseUntil = Math.max(resetMs, now);
    // Clean time only counts once the crew is back to work.
    const next = { ...q, waits: q.waits + 1, cleanSince: pauseUntil };
    const high = e.utilization !== undefined && e.utilization >= QUOTA_HIGH_UTILIZATION;
    return { q: high ? halve(next, cap, pauseUntil) : next, pauseUntil };
  }
  if (e.utilization !== undefined && e.utilization >= QUOTA_HIGH_UTILIZATION) {
    return { q: halve(q, cap, now) };
  }
  return { q };
}

/** Additive increase: +1 per full 2 clean minutes since `cleanSince`, up to `cap`. */
export function tick(q: QuotaState, now: number, cap: number): QuotaState {
  const limit = Math.max(1, cap);
  if (q.throttle >= limit) return q.throttle === limit ? q : { ...q, throttle: limit };
  const steps = Math.floor((now - q.cleanSince) / QUOTA_CLEAN_MS);
  if (steps <= 0) return q;
  return {
    ...q,
    throttle: Math.min(limit, q.throttle + steps),
    cleanSince: q.cleanSince + steps * QUOTA_CLEAN_MS,
  };
}
