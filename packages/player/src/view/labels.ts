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
  side: "above" | "below" | "left" | "right";
}

/** Something a name must not be drawn over: a token (with its ring) or a pad. */
export type Blocker =
  | { kind: "circle"; cx: number; cy: number; r: number }
  | { kind: "rect"; l: number; t: number; w: number; h: number };

export interface LabelToken {
  cx: number;
  cy: number;
  w: number;
  h: number;
  /** Show the name even when every spot collides (someone standing right next to you). */
  force?: boolean;
}

const GAP = 3;
/** Clearance past a token's edge for its speaker ring and stroke. */
export const RING_CLEARANCE = 6;
type Box = { l: number; t: number; w: number; h: number };
const overlaps = (a: Box, b: Box) =>
  a.l < b.l + b.w && b.l < a.l + a.w && a.t < b.t + b.h && b.t < a.t + a.h;
const hitsBlocker = (box: Box, b: Blocker): boolean => {
  if (b.kind === "rect") return overlaps(box, b);
  const nx = Math.min(box.l + box.w, Math.max(box.l, b.cx));
  const ny = Math.min(box.t + box.h, Math.max(box.t, b.cy));
  return (nx - b.cx) ** 2 + (ny - b.cy) ** 2 < b.r * b.r;
};

/**
 * Where each name goes, or null when no spot is clear. Each name tries below its token, then
 * above, to the right, then to the left; a spot is clear when it stays inside the bounds and
 * touches no placed name, no other token and no blocker. A name with nowhere clear is hidden
 * (null) unless `force` is set, which takes the first spot inside the bounds. Placement is
 * greedy in the order given, so list the names that matter most first.
 */
export function layoutLabels(
  tokens: readonly LabelToken[],
  radius: number,
  bounds: { w: number; h: number },
  blockers: readonly Blocker[] = [],
): (LabelPlacement | null)[] {
  const discs: Blocker[] = tokens.map((t) => ({
    kind: "circle",
    cx: t.cx,
    cy: t.cy,
    r: radius + RING_CLEARANCE,
  }));
  const placed: Box[] = [];
  return tokens.map((tk, i) => {
    const half = tk.w / 2;
    const lo = half;
    const hi = bounds.w - half;
    const clampX = (x: number) => (lo > hi ? bounds.w / 2 : Math.min(hi, Math.max(lo, x)));
    const reach = radius + GAP;
    const candidates: LabelPlacement[] = [
      { cx: clampX(tk.cx), top: tk.cy + reach, side: "below" },
      { cx: clampX(tk.cx), top: tk.cy - reach - tk.h, side: "above" },
      { cx: tk.cx + reach + half, top: tk.cy - tk.h / 2, side: "right" },
      { cx: tk.cx - reach - half, top: tk.cy - tk.h / 2, side: "left" },
    ];
    const box = (p: LabelPlacement): Box => ({ l: p.cx - half, t: p.top, w: tk.w, h: tk.h });
    const inside = (p: LabelPlacement) => {
      const b = box(p);
      return b.l >= 0 && b.t >= 0 && b.l + b.w <= bounds.w && b.t + b.h <= bounds.h;
    };
    const clear = (p: LabelPlacement) => {
      const b = box(p);
      return (
        inside(p) &&
        !placed.some((o) => overlaps(b, o)) &&
        !discs.some((d, j) => j !== i && hitsBlocker(b, d)) &&
        !blockers.some((o) => hitsBlocker(b, o))
      );
    };
    const pick =
      candidates.find(clear) ?? (tk.force ? (candidates.find(inside) ?? candidates[0]) : undefined);
    if (!pick) return null;
    placed.push(box(pick));
    return pick;
  });
}
