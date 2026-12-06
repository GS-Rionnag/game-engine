/**
 * Pure geometry for the red thread (DESIGN.md 4.1 "Fact → thread", 6 "Threads"): the curve and its draw time.
 * No DOM: callers read rects first and pass plain numbers in. The dataset drawer's flight reuses it.
 */

export interface Point {
  x: number;
  y: number;
}

export const THREAD = {
  /** How far the curve eases out of its start and into the end (the mockup's 90 / 120 px). */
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
