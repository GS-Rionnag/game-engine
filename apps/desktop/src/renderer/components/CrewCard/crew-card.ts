/** Pure crew-card logic (no React). Visual contract: docs/design/DESIGN.md sections 1, 4.1 and 5. */

export type CrewState = "waiting" | "working" | "repairing" | "done" | "failed";
export type CrewCue = "off" | "standby" | "go" | "clear";
export type Suit = "spade" | "heart" | "diamond" | "club";

/** How a world dresses one crew role. Quillbarrow: playing cards whose ranks rise along the pipeline. */
export interface CrewRole {
  name: string;
  rank: string;
  suit: Suit;
}

export const QUILLBARROW_CREW = {
  director: { name: "Director", rank: "A", suit: "spade" },
  lorekeeper: { name: "Lorekeeper", rank: "2", suit: "club" },
  designer: { name: "Designer", rank: "5", suit: "diamond" },
  writer: { name: "Writer", rank: "7", suit: "heart" },
  builder: { name: "Builder", rank: "9", suit: "spade" },
  checks: { name: "Checks", rank: "10", suit: "club" },
} as const satisfies Record<string, CrewRole>;

/** Off = waiting, standby = next up (or fixing), go = working, clear = done. A failed card's light goes off. */
export function cueFor(state: CrewState, standby: boolean): CrewCue {
  switch (state) {
    case "waiting":
      return standby ? "standby" : "off";
    case "working":
      return "go";
    case "repairing":
      return "standby";
    case "done":
      return "clear";
    case "failed":
      return "off";
  }
}

/** The badge always pairs the cue light with words, so colour is never the only signal. */
export function badgeFor(state: CrewState, standby: boolean): string {
  switch (state) {
    case "waiting":
      return standby ? "Next up" : "Waiting";
    case "working":
      return "Working";
    case "repairing":
      return "Fixing";
    case "done":
      return "Done";
    case "failed":
      return "Stopped";
  }
}

/** Lower-cases a sentence's first letter unless it starts a proper noun, "I" or an acronym. */
function sentenceTail(text: string): string {
  const first = text[0];
  const second = text[1];
  if (first === undefined) return text;
  const keep = second === undefined || second === " " || second === second.toUpperCase();
  return keep ? text : first.toLowerCase() + text.slice(1);
}

/** "Designer, working: seating twelve stallholders" (DESIGN.md 5). */
export function crewAriaLabel(name: string, badge: string, status: string): string {
  const head = `${name}, ${badge.toLowerCase()}`;
  const tail = status.trim();
  return tail ? `${head}: ${sentenceTail(tail)}` : head;
}

/** Standby is derived: the first waiting stage after the live (working or repairing) one. */
export function deriveStandby(states: readonly CrewState[]): boolean[] {
  const live = states.findIndex((s) => s === "working" || s === "repairing");
  const out = states.map(() => false);
  if (live < 0) return out;
  const next = states.findIndex((s, i) => i > live && s === "waiting");
  if (next >= 0) out[next] = true;
  return out;
}
