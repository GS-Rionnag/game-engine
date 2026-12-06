/** An NPC name is shown only while the player is within this many tiles (Chebyshev). */
export const LABEL_RANGE = 2;

/**
 * Name labels are noisy when several tokens stand close together, so only the people near the
 * player are named; the dialogue box names whoever you are talking to. The player's own token is
 * never labelled (it has the facing arrow and the cyan colour).
 */
export function labelVisible(
  token: { x: number; y: number },
  player: { x: number; y: number },
): boolean {
  return Math.max(Math.abs(token.x - player.x), Math.abs(token.y - player.y)) <= LABEL_RANGE;
}

export interface LabelPlacement {
  /** Horizontal centre, clamped to stay inside the bounds. */
  cx: number;
  /** Top edge of the label. */
  top: number;
  side: "above" | "below";
}

const GAP = 3;
const overlaps = (
  a: { l: number; t: number; w: number; h: number },
  b: { l: number; t: number; w: number; h: number },
) => a.l < b.l + b.w && b.l < a.l + a.w && a.t < b.t + b.h && b.t < a.t + a.h;

/**
 * Where each name goes. Below its token unless that clips the bottom edge or lands on a name
 * already placed, then above; the fallback is below. Placement is greedy in the order given.
 */
export function layoutLabels(
  tokens: readonly { cx: number; cy: number; w: number; h: number }[],
  radius: number,
  bounds: { w: number; h: number },
): LabelPlacement[] {
  const placed: { l: number; t: number; w: number; h: number }[] = [];
  return tokens.map((tk) => {
    const half = tk.w / 2;
    const lo = half;
    const hi = bounds.w - half;
    const cx = lo > hi ? bounds.w / 2 : Math.min(hi, Math.max(lo, tk.cx));
    const below = { cx, top: tk.cy + radius + GAP, side: "below" as const };
    const above = { cx, top: tk.cy - radius - GAP - tk.h, side: "above" as const };
    const box = (p: LabelPlacement) => ({ l: p.cx - half, t: p.top, w: tk.w, h: tk.h });
    const fits = (p: LabelPlacement) =>
      p.top >= 0 && p.top + tk.h <= bounds.h && !placed.some((o) => overlaps(box(p), o));
    const pick = [below, above].find(fits) ?? below;
    placed.push(box(pick));
    return pick;
  });
}
