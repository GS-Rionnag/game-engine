/** Book-pane passages (DESIGN.md 6): the Lorekeeper's picks grouped by chapter, nearby picks sharing one passage. */
import type { GetPassageResponse } from "@ce/contracts";
import type { SelectedFact } from "./model";

export interface PassageRef {
  /** Stable cache key for getPassage. */
  key: string;
  chapter: number;
  /** Book offsets spanning every pick in the passage. */
  start: number;
  end: number;
  /** Characters of surrounding text requested either side. */
  context: number;
  /** Picks in this passage, in selection order. */
  factIds: string[];
}

export interface ChapterGroup {
  chapter: number;
  passages: PassageRef[];
}

/** Rules render as one-line quotes: just the cited words. */
const isRule = (factId: string) => factId.startsWith("rule.");

/**
 * Groups by chapter, ordered by each chapter's first pick; within a chapter, picks whose surrounding text would
 * overlap share one passage. Picks without a source are left out (nothing to quote).
 */
export function groupPassages(
  facts: readonly Pick<SelectedFact, "factId" | "source">[],
  { context }: { context: number },
): ChapterGroup[] {
  const groups: { chapter: number; picks: { factId: string; start: number; end: number }[] }[] = [];
  for (const f of facts) {
    if (!f.source) continue;
    const { chapter, start, end } = f.source;
    let g = groups.find((x) => x.chapter === chapter);
    if (!g) {
      g = { chapter, picks: [] };
      groups.push(g);
    }
    g.picks.push({ factId: f.factId, start, end });
  }

  return groups.map(({ chapter, picks }) => {
    const drafts: Draft[] = [];
    const prose = picks
      .map((p, order) => ({ ...p, order }))
      .filter((p) => !isRule(p.factId))
      .sort((a, b) => a.start - b.start);
    let current: Draft | null = null;
    for (const p of prose) {
      if (current && p.start - current.end <= context * 2) {
        current.end = Math.max(current.end, p.end);
        current.order = Math.min(current.order, p.order);
        current.ids.push(p);
      } else {
        current = { start: p.start, end: p.end, context, order: p.order, ids: [p] };
        drafts.push(current);
      }
    }
    picks.forEach((p, order) => {
      if (isRule(p.factId)) drafts.push({ ...p, context: 0, order, ids: [{ ...p, order }] });
    });
    return {
      chapter,
      passages: drafts
        .sort((a, b) => a.order - b.order)
        .map((d) => ({
          key: `${chapter}:${d.start}-${d.end}:${d.context}`,
          chapter,
          start: d.start,
          end: d.end,
          context: d.context,
          factIds: [...d.ids].sort((a, b) => a.order - b.order).map((x) => x.factId),
        })),
    };
  });
}

interface Draft {
  start: number;
  end: number;
  context: number;
  order: number;
  ids: { factId: string; order: number }[];
}

export interface TidyPassage {
  text: string;
  /** Maps a book offset inside the window to an offset in `text`. */
  toLocal(bookOffset: number): number;
}

const ELLIPSIS = "…";

/**
 * Makes a getPassage window readable: hard-wrapped lines become spaces (same length, so offsets hold), paragraph
 * breaks stay, and a window cut mid-word starts and ends on a whole word with an ellipsis.
 */
export function tidyPassage(
  passage: GetPassageResponse,
  { atChapterStart, atChapterEnd }: { atChapterStart: boolean; atChapterEnd: boolean },
): TidyPassage {
  const unwrapped = passage.text
    .replace(/\r/g, " ")
    .replace(/([^\n])\n(?!\n)/g, "$1 ")
    .replace(/^\n(?!\n)/, " ")
    // Project Gutenberg marks italics with underscores: hide them (word joiner) without moving any offset.
    .replace(/_/g, "⁠");
  let from = 0;
  let to = unwrapped.length;
  let prefix = "";
  let suffix = "";
  if (atChapterStart) {
    // The chapter's own heading ("CHAPTER I." and its title line): the quote card already carries it.
    const heading = /^\s*CHAPTER [IVXLC]+\.\n[^\n]*\n+/.exec(passage.text);
    if (heading && heading[0].length <= passage.quoteStart) from = heading[0].length;
  } else {
    const ws = unwrapped.search(/\s/);
    if (ws >= 0 && ws < passage.quoteStart) {
      from = ws + 1;
      prefix = `${ELLIPSIS} `;
    }
  }
  if (!atChapterEnd) {
    const ws = unwrapped.slice(passage.quoteEnd).search(/\s\S*$/);
    if (ws >= 0) {
      to = passage.quoteEnd + ws;
      suffix = ` ${ELLIPSIS}`;
    }
  }
  const body = unwrapped.slice(from, to).replace(/^\s+/, (m) => {
    from += m.length;
    return "";
  });
  return {
    text: `${prefix}${body.trimEnd()}${suffix}`,
    toLocal: (bookOffset) => bookOffset - passage.start - from + prefix.length,
  };
}
