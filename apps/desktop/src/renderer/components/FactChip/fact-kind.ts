/** Pure fact-kind logic (no React). Fact ids are `<prefix>.<slug>` (`@ce/contracts` FactId). */

export type FactKind = "character" | "place" | "object" | "event" | "rule";

const BY_PREFIX: Record<string, FactKind> = {
  char: "character",
  place: "place",
  obj: "object",
  event: "event",
  rule: "rule",
};

export const KIND_LABEL: Record<FactKind, string> = {
  character: "Character",
  place: "Place",
  object: "Object",
  event: "Event",
  rule: "Rule",
};

const CHIP_KINDS: ReadonlySet<string> = new Set(Object.keys(KIND_LABEL));

/** Kind of an id: the world source answers first (dataset slugs); legacy `<prefix>.<slug>` ids fall back to the prefix. */
export function factKind(
  id: string,
  world?: { kindOf(id: string): string | null },
): FactKind | null {
  const known = world?.kindOf(id);
  if (known) return CHIP_KINDS.has(known) ? (known as FactKind) : null;
  const dot = id.indexOf(".");
  if (dot <= 0) return null;
  return BY_PREFIX[id.slice(0, dot)] ?? null;
}
