/** Pure passage logic for quote cards (no React). */

const ROMAN: readonly [number, string][] = [
  [1000, "M"],
  [900, "CM"],
  [500, "D"],
  [400, "CD"],
  [100, "C"],
  [90, "XC"],
  [50, "L"],
  [40, "XL"],
  [10, "X"],
  [9, "IX"],
  [5, "V"],
  [4, "IV"],
  [1, "I"],
];

export function toRoman(n: number): string {
  if (!Number.isInteger(n) || n < 1 || n > 3999) return String(n);
  let rest = n;
  let out = "";
  for (const [value, glyph] of ROMAN) {
    while (rest >= value) {
      out += glyph;
      rest -= value;
    }
  }
  return out;
}

/** The world's citation style (DESIGN.md 3): Quillbarrow is "Chapter" with roman numerals. */
export interface Citation {
  unit?: "Chapter" | "Episode" | "Entry";
  numerals?: "roman" | "arabic";
}

export function chapterLabel(chapter: number, citation: Citation = {}): string {
  const { unit = "Chapter", numerals = "roman" } = citation;
  return `${unit} ${numerals === "roman" ? toRoman(chapter) : chapter}`;
}

export interface SpanRange {
  id: string;
  /** Offsets into the passage text, end exclusive. */
  start: number;
  end: number;
}

export type Segment =
  | { kind: "text"; text: string }
  /** `last` is false for the leading parts of a span split by a paragraph break; only the last part gets the footnote. */
  | { kind: "span"; spanId: string; text: string; last: boolean };

const PARAGRAPH = "\n\n";

/**
 * Splits `text` into paragraphs (blank-line separated) of plain runs and cited spans. Offsets are clamped; empty
 * spans and spans overlapping an earlier one are dropped, so the output always reproduces the text exactly once.
 */
export function segmentPassage(text: string, spans: readonly SpanRange[]): Segment[][] {
  const sorted = spans
    .map((s) => ({
      id: s.id,
      start: Math.max(0, Math.min(text.length, s.start)),
      end: Math.max(0, Math.min(text.length, s.end)),
    }))
    .filter((s) => s.end > s.start)
    .sort((a, b) => a.start - b.start);

  const flat: { text: string; spanId: string | null }[] = [];
  let at = 0;
  for (const s of sorted) {
    if (s.start < at) continue;
    if (s.start > at) flat.push({ text: text.slice(at, s.start), spanId: null });
    flat.push({ text: text.slice(s.start, s.end), spanId: s.id });
    at = s.end;
  }
  if (at < text.length || flat.length === 0) flat.push({ text: text.slice(at), spanId: null });

  const paragraphs: Segment[][] = [[]];
  for (const run of flat) {
    const parts = run.text.split(PARAGRAPH);
    parts.forEach((part, i) => {
      if (i > 0) paragraphs.push([]);
      if (part === "") return;
      const current = paragraphs[paragraphs.length - 1] as Segment[];
      current.push(
        run.spanId === null
          ? { kind: "text", text: part }
          : { kind: "span", spanId: run.spanId, text: part, last: i === parts.length - 1 },
      );
    });
  }
  return paragraphs.filter((p) => p.length > 0);
}
