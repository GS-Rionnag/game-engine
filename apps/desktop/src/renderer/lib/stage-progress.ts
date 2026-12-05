/** What each stage is doing, in plain words, while it runs. */
export const RUNNING_LINE: Record<string, string> = {
  director: "Reading your idea…",
  lorekeeper: "Choosing characters and places…",
  designer: "Designing the mystery…",
  writer: "Writing dialogue…",
  builder: "Assembling the game…",
  checks: "Checking it's solvable and true to the book…",
};

const SNIPPET_MAX = 90;
const SNIPPET_KEYS = "text|line|title|why|logline|motive";
// The last value of a recognised key, closed or still streaming (no closing quote yet).
const FIELD = new RegExp(`"(?:${SNIPPET_KEYS})"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)("?)`, "g");

function unescapeJson(raw: string): string {
  return raw
    .replace(/\\n|\\t/g, " ")
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, h: string) => String.fromCharCode(Number.parseInt(h, 16)))
    .replace(/\\(.)/g, "$1");
}

/**
 * Pulls the latest human-readable string out of partially streamed JSON, tolerating a cut-off
 * value. Never returns braces, quotes or keys; returns null when nothing readable is there yet.
 */
export function latestSnippet(partialJson: string): string | null {
  let last: string | null = null;
  for (const m of partialJson.matchAll(FIELD)) last = m[1] ?? null;
  if (last === null) return null;
  const text = unescapeJson(last)
    .replace(/[{}[\]"]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length < 3) return null;
  return text.length > SNIPPET_MAX ? `…${text.slice(-SNIPPET_MAX)}` : text;
}

/** Compact "1.2k" style counter for streamed characters. */
export function formatCount(chars: number): string {
  if (chars < 1000) return `${chars}`;
  return `${(chars / 1000).toFixed(chars < 10000 ? 1 : 0)}k`;
}

const asRecord = (v: unknown): Record<string, unknown> | null =>
  typeof v === "object" && v !== null ? (v as Record<string, unknown>) : null;
const len = (v: unknown): number => (Array.isArray(v) ? v.length : 0);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** One-line result of a finished stage. Never mentions who the culprit is. */
export function summarizeOutput(stage: string, output: unknown): string | null {
  const o = asRecord(output);
  if (!o) return null;
  switch (stage) {
    case "director":
      return typeof o.title === "string" && o.title ? o.title : null;
    case "lorekeeper":
      return `${plural(len(o.characters), "character")}, ${plural(len(o.places), "place")}, ${plural(len(o.objects), "object")}`;
    case "designer": {
      const clues = len(asRecord(o.mystery)?.clues);
      return `${plural(len(o.rooms), "room")} · ${plural(clues, "clue")} · culprit hidden`;
    }
    case "writer":
      return plural(len(o.dialogue), "conversation");
    default:
      return null;
  }
}
