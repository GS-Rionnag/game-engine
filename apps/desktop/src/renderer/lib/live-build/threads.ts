/**
 * Pure geometry and selection for the red thread overlay (DESIGN.md 4.1 "Fact → thread", 4.4, 6 "Threads").
 * No DOM: callers read rects first, pass plain numbers in, and write the results out.
 */
import type { ThreadSpec } from "./view";

export interface Point {
  x: number;
  y: number;
}

/** The parts of a DOMRect the geometry needs (viewport or overlay coordinates, as long as all agree). */
export interface Box {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export const THREAD = {
  /** With "Show all threads": paths drawn at once at most; older threads collapse to their knots (DESIGN.md 4.4). */
  cap: 40,
  /** At rest only the newest few fresh threads keep a path (plus any still drawing and the pointed-at ones). */
  maxFresh: 3,
  /** Threads drawing at the same time at most; the rest fade in. */
  maxDrawing: 3,
  /** A patch citing several facts draws one thread per fact, this far apart. */
  stagger: 60,
  /** A fresh thread stays at full opacity (and the newest keeps its glow) this long after it lands. */
  freshMs: 2400,
  /** A quote scrolled out of view attaches here: inside the top edge, and above the bottom fade. */
  edgeTop: 6,
  edgeBottom: 30,
  /** Those quotes attach along the edge in book order, this far apart at most, within this band. */
  edgeStep: 7,
  edgeBand: 56,
  /** How far the curve eases out of the edge and into the element (the mockup's 90 / 120 px). */
  easeOut: 90,
  easeIn: 120,
} as const;

export interface ThreadStart {
  /** Where the thread leaves the book pane (its right edge). */
  x: number;
  y: number;
  /** Where the lead begins, just after the span's last word; null when the start is clamped or flush. */
  leadX: number | null;
  /** The quote is scrolled out of view and the start sits on this edge. */
  edge: "top" | "bottom" | null;
}

/**
 * Where a thread leaves the book pane: the pane's right edge, level with the quote's last line (a little below its
 * middle, like an underline). A quote above or below the visible pane clamps to that edge.
 */
export function threadStart(
  quote: (Box & { height: number }) | null,
  pane: Box,
): ThreadStart | null {
  if (!quote) return null;
  const y = quote.top + quote.height / 2 + Math.min(7, quote.height * 0.32);
  const x = pane.right;
  if (y < pane.top + THREAD.edgeTop)
    return { x, y: pane.top + THREAD.edgeTop, leadX: null, edge: "top" };
  if (y > pane.bottom - THREAD.edgeBottom)
    return { x, y: pane.bottom - THREAD.edgeBottom, leadX: null, edge: "bottom" };
  const leadX = quote.right + 3;
  return { x, y, leadX: leadX < x - 4 ? leadX : null, edge: null };
}

/**
 * Quotes scrolled out of view attach along the book pane's edge in book order (`order`: the quote's top), not all
 * at one point: above the pane, the furthest quote attaches at the very top and nearer ones just below it; below the
 * pane, the nearest attaches highest. Returns each quote's start y by `key`.
 */
export function edgeSlots(
  quotes: readonly { key: string; edge: "top" | "bottom"; order: number }[],
  pane: { top: number; bottom: number },
): Map<string, number> {
  const out = new Map<string, number>();
  const band = Math.min(THREAD.edgeBand, Math.max(0, (pane.bottom - pane.top) * 0.2));
  for (const edge of ["top", "bottom"] as const) {
    const seen = new Map<string, number>();
    for (const q of quotes) if (q.edge === edge && !seen.has(q.key)) seen.set(q.key, q.order);
    const sorted = [...seen.entries()].sort((a, b) => a[1] - b[1]);
    const n = sorted.length;
    const step = n > 1 ? Math.min(THREAD.edgeStep, band / (n - 1)) : 0;
    sorted.forEach(([key], i) => {
      const y =
        edge === "top"
          ? pane.top + THREAD.edgeTop + i * step
          : pane.bottom - THREAD.edgeBottom - (n - 1 - i) * step;
      out.set(key, Math.round(y * 10) / 10);
    });
  }
  return out;
}

const r1 = (n: number) => Math.round(n * 10) / 10;

/**
 * The thread's path: a lead from the span to the pane edge, then one cubic that leaves level and arrives level,
 * easing out 90 px and in 120 px (scaled down when the element is close, so the curve never loops).
 */
export function threadPath(start: ThreadStart, end: Point): string {
  const dx = Math.abs(end.x - start.x);
  const c1 = start.x + Math.min(THREAD.easeOut, dx * 0.3);
  const c2 = end.x - Math.min(THREAD.easeIn, dx * 0.4);
  const head =
    start.leadX === null
      ? `M${r1(start.x)} ${r1(start.y)}`
      : `M${r1(start.leadX)} ${r1(start.y)}H${r1(start.x)}`;
  return `${head}C${r1(c1)} ${r1(start.y)} ${r1(c2)} ${r1(end.y)} ${r1(end.x)} ${r1(end.y)}`;
}

/** The thread token: `clamp(500, distancePx × 0.9, 900)` ms (DESIGN.md 4). */
export function drawDuration(from: Point, to: Point): number {
  const d = Math.hypot(to.x - from.x, to.y - from.y);
  return Math.round(Math.min(900, Math.max(500, d * 0.9)));
}

/**
 * Knot offsets from the element's anchor, in screen px, by element kind (the key's prefix): on the rim of a 38 px
 * token or a 30 px object, up-left; on a clue's ring; beside the speech mark above a speaker; just above a room's top wall, so a
 * thread arrives clear of the room's name (top-left, inside the wall) instead of running through it.
 */
const KNOT_AT: Record<string, Point> = {
  room: { x: 0, y: -14 },
  cast: { x: -15, y: -15 },
  object: { x: -15, y: -15 },
  clue: { x: -20, y: -20 },
  dialogue: { x: -14, y: -33 },
};
const KNOT_STEP = 16;
/** Knots fan out this far at most; further ones stack on the last (a room can rest on many facts). */
const KNOT_FAN = 3;

/**
 * Where a thread's knot sits: beside the piece (up-left, as in the mockup), one knot width left per extra fact.
 * `exact`: the anchor is already where the knot goes (a sketch's left edge).
 */
export function knotPoint(anchor: Point, elementKey: string, index: number, exact = false): Point {
  const kind = elementKey.slice(0, elementKey.indexOf(":"));
  const off = exact ? { x: 0, y: 0 } : (KNOT_AT[kind] ?? { x: -15, y: -15 });
  return { x: anchor.x + off.x - Math.min(index, KNOT_FAN) * KNOT_STEP, y: anchor.y + off.y };
}

/** Each thread's index among its element's threads (for `knotPoint`). */
export function knotIndexes(threads: readonly ThreadSpec[]): Map<string, number> {
  const count = new Map<string, number>();
  const out = new Map<string, number>();
  for (const t of threads) {
    const i = count.get(t.elementKey) ?? 0;
    out.set(t.id, i);
    count.set(t.elementKey, i + 1);
  }
  return out;
}

/** What the user points at or focuses: a quote (its fact) or a board element. */
export type ThreadHover = { factId: string } | { elementKey: string } | null;

export interface ThreadLook {
  /** Draw the path (else only the knot shows). */
  path: boolean;
  /** Full opacity (and its numeral) for a while after landing, while among the newest few. */
  fresh: boolean;
  /** The one path with a glow (dark mode): the newest fresh thread. */
  glow: boolean;
  /** Matches the hover: shown at 1 while the rest drop back. */
  hot: boolean;
}

/**
 * How each thread shows (DESIGN.md 4.4, 5 "Thread overlay"). The board stays calm: a thread keeps its path while it
 * draws, while it is one of the newest `maxFresh` fresh threads, or while the user points at its quote or element;
 * every other thread settles to its knot. "Show all threads" brings back the newest `cap` paths at the settled
 * opacity. One glow at most, on the newest fresh thread.
 */
export function threadLooks(
  threads: readonly ThreadSpec[],
  {
    hover,
    fresh,
    drawing,
    showAll,
  }: {
    hover: ThreadHover;
    fresh: ReadonlySet<string>;
    drawing: ReadonlySet<string>;
    showAll: boolean;
  },
): Map<string, ThreadLook> {
  const byAge = threads.map((t, i) => ({ t, i })).sort((a, b) => b.t.seq - a.t.seq || b.i - a.i);
  const newest = new Set(showAll ? byAge.slice(0, THREAD.cap).map(({ t }) => t.id) : []);
  const recent = new Set(
    byAge
      .filter(({ t }) => fresh.has(t.id))
      .slice(0, THREAD.maxFresh)
      .map(({ t }) => t.id),
  );
  const glow = byAge.find(({ t }) => fresh.has(t.id))?.t.id;
  const out = new Map<string, ThreadLook>();
  for (const t of threads) {
    const hot =
      hover !== null &&
      ("factId" in hover ? t.factId === hover.factId : t.elementKey === hover.elementKey);
    const lit = recent.has(t.id) || (drawing.has(t.id) && fresh.has(t.id));
    out.set(t.id, {
      path: lit || drawing.has(t.id) || hot || newest.has(t.id),
      fresh: lit,
      glow: t.id === glow,
      hot,
    });
  }
  return out;
}

/**
 * Which new threads draw on and which fade in: at most `maxDrawing` draw at once (counting ones still drawing),
 * overlapped `stagger` ms apart; `delay: null` means fade in, settled (knot only). `instant` (reduced motion, a burst applied at once)
 * fades all of them; a burst larger than `maxDrawing` lands settled except its newest thread, so it doesn't flare.
 * Returns the updated end times of draws in flight.
 */
export function planDraws(
  items: readonly { id: string; duration: number }[],
  now: number,
  activeEnds: readonly number[],
  { instant = false }: { instant?: boolean } = {},
): { plans: { id: string; delay: number | null; fresh: boolean }[]; activeEnds: number[] } {
  const ends = activeEnds.filter((e) => e > now);
  if (instant) {
    const burst = items.length > THREAD.maxDrawing;
    return {
      plans: items.map(({ id }, i) => ({
        id,
        delay: null,
        fresh: !burst || i === items.length - 1,
      })),
      activeEnds: ends,
    };
  }
  let drawn = 0;
  const plans = items.map(({ id, duration }) => {
    // Past the draws at once it lands settled (its knot fades in): the board shows a few strong threads, not many.
    if (ends.length >= THREAD.maxDrawing) return { id, delay: null, fresh: false };
    const delay = drawn * THREAD.stagger;
    drawn++;
    ends.push(now + delay + duration);
    return { id, delay, fresh: true };
  });
  return { plans, activeEnds: ends };
}
