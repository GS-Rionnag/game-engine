/**
 * Pure reveal logic for <TypeOn> (Burrow design 4.7 / 6; DESIGN.md 4.3). No DOM, no React, no timers: a caller feeds
 * it frame deltas and it says how much of the target to show.
 *
 * The rate is the base `cps` while the display is close behind the target, and rises in proportion to the backlog
 * (`remaining / maxLag`) so the lag holds near maxLag whatever the stream does. The rate is eased (not stepped)
 * so a burst of text speeds the typing up smoothly. Reconciliation keeps the longest common prefix instantly and
 * types the rest. Reveals whole grapheme clusters, so an emoji (surrogate pair, ZWJ sequence, skin tone, flag) is
 * never half-drawn.
 */

/** Base typing speed, characters per second. */
export const BASE_CPS = 45;
/**
 * Time constant of the catch-up: the rate is `backlog / MAX_LAG_MS`, so a live stream is trailed by about this long
 * (well under the ~1 s budget, with room for batching) and a backlog drains exponentially with this time constant.
 */
export const MAX_LAG_MS = 500;
/** Time constant for easing the rate toward its target, so a burst speeds typing up smoothly. */
export const RATE_EASE_MS = 120;
/** Longest frame gap honoured: a backgrounded tab resumes with a normal step instead of dumping the text. */
export const MAX_FRAME_MS = 100;

export interface RevealOptions {
  /** Base rate in characters per second. Default {@link BASE_CPS}. */
  cps?: number;
  /** Maximum lag behind the target, ms. Default {@link MAX_LAG_MS}. */
  maxLagMs?: number;
  /** Longest frame delta honoured, ms. Default {@link MAX_FRAME_MS}. */
  maxDtMs?: number;
}

export interface RevealState {
  /** What is currently on screen. Always a prefix of the last target (after reconciliation). */
  shown: string;
  /** Fractional characters earned but not yet revealed (0.75 chars a frame still adds up). */
  credit: number;
  /** Current eased rate, characters per second. */
  rate: number;
}

export function initialReveal(cps: number = BASE_CPS): RevealState {
  return { shown: "", credit: 0, rate: cps };
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

/** Longest common prefix of `a` and `b`, never ending between the halves of a surrogate pair. */
export function commonPrefix(a: string, b: string): string {
  const max = Math.min(a.length, b.length);
  let i = 0;
  while (i < max && a.charCodeAt(i) === b.charCodeAt(i)) i++;
  if (i > 0 && isHighSurrogate(a.charCodeAt(i - 1))) i--;
  return a.slice(0, i);
}

/** The rate (chars/s) that holds the lag at `maxLagMs` for a backlog of `remaining` chars; never below the base. */
export function targetRate(remaining: number, opts: RevealOptions = {}): number {
  const cps = opts.cps ?? BASE_CPS;
  const maxLagMs = opts.maxLagMs ?? MAX_LAG_MS;
  return Math.max(cps, (remaining * 1000) / maxLagMs);
}

// Cached: building a Segmenter is the expensive part. Falls back to code points if the runtime lacks it.
const segmenter: Intl.Segmenter | null =
  typeof Intl !== "undefined" && "Segmenter" in Intl
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : null;

/** Plain BMP text below the combining marks: a boundary after it is certain, so skip segmentation. */
function isPlain(code: number): boolean {
  return code < 0x300 && code !== 0x0d; // CR can pair with LF
}

/** Largest grapheme boundary at or before `index` in `text`. */
function boundaryAtOrBefore(text: string, index: number): number {
  if (index <= 0) return 0;
  if (index >= text.length) return text.length;
  if (isPlain(text.charCodeAt(index - 1)) && isPlain(text.charCodeAt(index))) return index;
  const start = Math.max(0, index - 32);
  let boundary = start;
  if (segmenter) {
    for (const { index: at } of segmenter.segment(text.slice(start, index + 32))) {
      if (start + at > index) break;
      boundary = start + at;
    }
  } else {
    boundary = isHighSurrogate(text.charCodeAt(index - 1)) ? index - 1 : index;
  }
  return boundary;
}

/** The index reached by revealing `count` more grapheme clusters from `from` (a boundary), capped at `limit`. */
function advanceGraphemes(text: string, from: number, count: number, limit: number): number {
  if (count <= 0 || from >= limit) return from;
  let end = from;
  let left = count;
  const rest = text.slice(from, limit);
  if (segmenter) {
    for (const { segment } of segmenter.segment(rest)) {
      end += segment.length;
      if (--left === 0) break;
    }
  } else {
    for (const ch of rest) {
      end += ch.length;
      if (--left === 0) break;
    }
  }
  return end;
}

/**
 * The part of `target` that may be revealed: a trailing lone high surrogate (a stream chunk that ended mid-emoji)
 * waits for its other half rather than flashing a replacement glyph.
 */
export function settledTarget(target: string): string {
  const n = target.length;
  return n > 0 && isHighSurrogate(target.charCodeAt(n - 1)) ? target.slice(0, n - 1) : target;
}

/** True once the display shows everything it may show of `target`. */
export function isCaughtUp(state: RevealState, target: string): boolean {
  return state.shown === settledTarget(target);
}

/**
 * One animation step. Reconciles first (if the target no longer starts with what is shown, falls back to the longest
 * common prefix at once, snapped to a character boundary), then reveals `rate * dt` more characters, carrying the
 * fraction to the next frame. Pure: returns a new state.
 */
export function advance(
  state: RevealState,
  target: string,
  dtMs: number,
  opts: RevealOptions = {},
): RevealState {
  const goal = settledTarget(target);
  const cps = opts.cps ?? BASE_CPS;
  const dt = Math.max(0, Math.min(dtMs, opts.maxDtMs ?? MAX_FRAME_MS));

  let shown = state.shown;
  if (!goal.startsWith(shown)) {
    shown = commonPrefix(shown, goal);
    shown = shown.slice(0, boundaryAtOrBefore(goal, shown.length));
  } else if (shown.length > 0 && shown.length < goal.length) {
    // The stream may have extended the final cluster since last frame (👨‍ then +👩): never split it.
    const safe = boundaryAtOrBefore(goal, shown.length);
    if (safe < shown.length) shown = shown.slice(0, safe);
  }
  if (shown.length >= goal.length) return { shown: goal, credit: 0, rate: state.rate };

  const remaining = goal.length - shown.length;
  const desired = targetRate(remaining, opts);
  const rate = state.rate + (desired - state.rate) * (1 - Math.exp(-dt / RATE_EASE_MS));
  // Sub-base rates are never used: a slow stream is simply caught up, never slowed below the base.
  const effective = Math.max(rate, cps);

  const earned = state.credit + (effective * dt) / 1000;
  const whole = Math.floor(earned);
  if (whole <= 0) return { shown, credit: earned, rate };

  const end = advanceGraphemes(goal, shown.length, whole, goal.length);
  const next = goal.slice(0, end);
  return { shown: next, credit: end >= goal.length ? 0 : earned - whole, rate };
}

/**
 * Stateless convenience over {@link advance}: what to show after `dtMs`, given what is shown now. The rate is not
 * eased and no fractional credit is carried, so use {@link advance} inside a frame loop; this suits one-off steps
 * and tests. Frame-gap clamping is off (the caller chose `dtMs`).
 */
export function nextShown(
  shown: string,
  target: string,
  dtMs: number,
  opts: RevealOptions = {},
): string {
  const goal = settledTarget(target);
  const remaining = Math.max(0, goal.length - commonPrefix(shown, goal).length);
  const rate = targetRate(remaining, opts);
  const state: RevealState = { shown, credit: 0, rate };
  return advance(state, target, dtMs, { ...opts, maxDtMs: Number.POSITIVE_INFINITY }).shown;
}
