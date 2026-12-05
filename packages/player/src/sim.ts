/** Fixed simulation step (ms) used to chunk time so results never depend on frame pacing. */
const SIM_STEP_MS = 1000 / 60;

/** Splits `ms` into chunks of at most `maxStep` that sum to exactly `ms`. */
export function chunkSteps(ms: number, maxStep = SIM_STEP_MS): number[] {
  if (!Number.isFinite(ms) || ms <= 0) return [];
  const out: number[] = [];
  let left = ms;
  while (left > 0) {
    const dt = Math.min(maxStep, left);
    out.push(dt);
    left -= dt;
  }
  return out;
}

/** Eases `cur` toward `target` over `dt` ms; never overshoots. */
export function easeToward(cur: number, target: number, dt: number): number {
  const k = Math.min(1, 0.03 * dt);
  return cur + (target - cur) * k;
}

/** Labels go above a token unless that would clip the top edge of the canvas. */
export function labelSide(
  centerY: number,
  tileSize: number,
  labelHeight: number,
): "above" | "below" {
  return centerY - tileSize * 0.4 - labelHeight < 0 ? "below" : "above";
}

/** Clamps a label's centre x so a label of half-width `halfW` stays within [min, max]. */
export function clampLabelX(cx: number, halfW: number, min: number, max: number): number {
  const lo = min + halfW;
  const hi = max - halfW;
  if (lo > hi) return (min + max) / 2;
  return Math.min(hi, Math.max(lo, cx));
}

/** Uniform scale fitting a w x h world into a container, keeping aspect. */
export function fitScale(w: number, h: number, cw: number, ch: number): number {
  if (w <= 0 || h <= 0 || cw <= 0) return 1;
  if (ch <= 0) return cw / w;
  return Math.min(cw / w, ch / h);
}
