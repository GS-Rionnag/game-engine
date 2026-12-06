import { useEffect, useState } from "react";
import { type PassageRef, type TidyPassage, tidyPassage } from "../../lib/live-build/passages";
import type { BookSource } from "./book-source";

export type Loaded = TidyPassage | "error";

/** Passages are immutable book text, so they are cached for the session (by world and passage key). */
const cache = new Map<string, Promise<Loaded>>();

function load(book: BookSource, ref: PassageRef): Promise<Loaded> {
  const id = `${book.worldId}/${ref.key}`;
  let hit = cache.get(id);
  if (!hit) {
    hit = book
      .getPassage(ref.chapter, ref.start, ref.end, ref.context)
      .then((p) =>
        tidyPassage(p, {
          // getPassage clamps the window to the chapter; a clamped edge is the chapter's own edge.
          atChapterStart: ref.context === 0 || p.start > ref.start - ref.context,
          atChapterEnd: ref.context === 0 || p.end < ref.end + ref.context,
        }),
      )
      .catch((): Loaded => {
        cache.delete(id);
        return "error";
      });
    cache.set(id, hit);
  }
  return hit;
}

/** Text for each passage key once fetched (missing while loading). */
export function usePassages(
  book: BookSource,
  refs: readonly PassageRef[],
): ReadonlyMap<string, Loaded> {
  const [loaded, setLoaded] = useState<ReadonlyMap<string, Loaded>>(new Map());
  const keys = refs.map((r) => r.key).join("|");
  // biome-ignore lint/correctness/useExhaustiveDependencies: refs are identified by their keys
  useEffect(() => {
    let live = true;
    for (const ref of refs) {
      if (loaded.has(ref.key)) continue;
      void load(book, ref).then((p) => {
        if (live) setLoaded((prev) => new Map(prev).set(ref.key, p));
      });
    }
    return () => {
      live = false;
    };
  }, [book, keys]);
  return loaded;
}
