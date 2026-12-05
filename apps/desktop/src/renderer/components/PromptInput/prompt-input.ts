type CountLevel = "ok" | "near" | "over";

export interface PromptStatus {
  count: number;
  /** Characters left before the limit; negative when over. */
  remaining: number;
  level: CountLevel;
  canSubmit: boolean;
}

/** Share of the limit at which the counter starts to warn. */
const NEAR_RATIO = 0.9;

/** Pure rules for the prompt box: the limit is soft (paste is never truncated), submit needs real text. */
export function promptStatus(text: string, max: number): PromptStatus {
  const count = text.length;
  const remaining = max - count;
  const level: CountLevel = count > max ? "over" : count >= max * NEAR_RATIO ? "near" : "ok";
  return { count, remaining, level, canSubmit: text.trim().length > 0 && level !== "over" };
}

/** Plain-words message for the polite live region and the inline error. Empty while the count is fine. */
export function countMessage(status: PromptStatus): string {
  if (status.level === "over") {
    const n = -status.remaining;
    return `Shorten this by ${n} ${n === 1 ? "character" : "characters"} to continue.`;
  }
  if (status.level === "near") {
    const n = status.remaining;
    return `${n} ${n === 1 ? "character" : "characters"} left.`;
  }
  return "";
}
