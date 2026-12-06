/** Pure stage-progress logic (no React). DESIGN.md 5: indeterminate is a static 30 % segment, never a shimmer. */

export const INDETERMINATE_FRACTION = 0.3;

/** 0..1 once `stage.progress` gives done/total; null while indeterminate. */
export function progressFraction(
  done: number | undefined,
  total: number | undefined,
): number | null {
  if (done === undefined || total === undefined || total <= 0) return null;
  return Math.min(1, Math.max(0, done / total));
}

/** Plain words for the accessible value: "3 of 7 checks". */
export function progressText(
  done: number | undefined,
  total: number | undefined,
  unit?: string,
): string {
  if (progressFraction(done, total) === null) return "Started";
  return unit ? `${done} of ${total} ${unit}` : `${done} of ${total}`;
}
