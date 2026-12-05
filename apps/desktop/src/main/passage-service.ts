import { readFile } from "node:fs/promises";
import path from "node:path";
import { GetPassageRequest, type GetPassageResponse } from "@ce/contracts";
import { z } from "zod";

const DEFAULT_CONTEXT = 240;

const Chapters = z.array(
  z.object({
    chapter: z.number(),
    title: z.string(),
    start: z.number().int(),
    end: z.number().int(),
  }),
);

type Span = { start: number; end: number };

/**
 * The quote plus up to `context` characters either side, clamped to the chapter so the window never
 * bleeds into a neighbouring chapter. `quoteStart`/`quoteEnd` are offsets of the quote within `text`.
 */
export function passageWindow(
  book: string,
  quote: Span,
  chapter: Span,
  context: number,
): GetPassageResponse {
  if (quote.start > quote.end) throw new Error("Passage start is after its end");
  if (quote.start < chapter.start || quote.end > chapter.end || quote.end > book.length) {
    throw new Error("Passage is outside its chapter");
  }
  const start = Math.max(chapter.start, quote.start - context);
  const end = Math.min(chapter.end, quote.end + context, book.length);
  return {
    text: book.slice(start, end),
    start,
    end,
    quoteStart: quote.start - start,
    quoteEnd: quote.end - start,
  };
}

/** Serves quote cards: a passage from `<worldsDir>/<worldId>/sources/book.txt` with surrounding text. */
export function createPassageService(
  worldsDir: string,
): (payload: unknown) => Promise<GetPassageResponse> {
  return async (payload) => {
    // The slug check keeps separators, dots and drive letters out of the path.
    const req = GetPassageRequest.parse(payload);
    const sources = path.join(worldsDir, req.worldId, "sources");
    const chapters = Chapters.parse(
      JSON.parse(await readFile(path.join(sources, "chapters.json"), "utf8")),
    );
    const chapter = chapters.find((c) => c.chapter === req.chapter);
    if (!chapter) throw new Error("Unknown chapter");
    const book = await readFile(path.join(sources, "book.txt"), "utf8");
    return passageWindow(book, req, chapter, req.context ?? DEFAULT_CONTEXT);
  };
}
