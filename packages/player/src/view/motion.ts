/** How long a one-tile move takes. Short enough to keep up with a held key. */
export const MOVE_MS = 130;

/** Fast start, long settle: the strong ease-out of the design's motion tokens. */
export function easeOutStrong(t: number): number {
  const c = Math.min(1, Math.max(0, t));
  return 1 - (1 - c) ** 4;
}

/** Eased progress after `elapsed` of `duration` ms. A zero duration (reduced motion) is already done. */
export function tweenStep(elapsed: number, duration: number): number {
  if (duration <= 0) return 1;
  return easeOutStrong(elapsed / duration);
}

export function lerpPoint(
  from: { x: number; y: number },
  to: { x: number; y: number },
  p: number,
): { x: number; y: number } {
  return { x: from.x + (to.x - from.x) * p, y: from.y + (to.y - from.y) * p };
}

let reducedMotionOverride: boolean | undefined;

/** The host app's effective motion setting. `undefined` goes back to the OS media query. */
export function setReducedMotionOverride(reduced: boolean | undefined): void {
  reducedMotionOverride = reduced;
}

/** True when motion should be reduced: the host app's setting if it sent one, else the OS. Safe without `matchMedia`. */
export function prefersReducedMotion(): boolean {
  if (reducedMotionOverride !== undefined) return reducedMotionOverride;
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** True when the user asked for opaque surfaces instead of glass. */
export function prefersReducedTransparency(): boolean {
  return (
    typeof matchMedia === "function" && matchMedia("(prefers-reduced-transparency: reduce)").matches
  );
}
