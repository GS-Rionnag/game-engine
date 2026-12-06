import type { Blueprint, GetWorldResponse } from "@ce/contracts";
import type { FactQuote } from "../../shared/player-protocol";

/** Every fact id the game cites: dialogue cites, plus the facts behind each mystery clue. */
export function citedFactIds(bp: Blueprint): string[] {
  const ids = new Set<string>();
  for (const graph of bp.dialogue) {
    for (const node of graph.nodes) for (const id of node.cites) ids.add(id);
  }
  if (bp.gameType === "mystery") {
    for (const clue of bp.mystery.clues) {
      const p = clue.provenance;
      for (const id of p.kind === "canon" ? p.facts : p.buildsOn) ids.add(id);
    }
  }
  return [...ids];
}

/** The book line (first source) and chapter for each cited fact the world pack knows. */
export function factQuotes(bp: Blueprint, world: GetWorldResponse): Record<string, FactQuote> {
  const { pack, chapters } = world;
  const titles = new Map(chapters.map((c) => [c.chapter, c.title]));
  const sources = new Map<string, GetWorldResponse["pack"]["rules"][number]["sources"]>();
  for (const e of [
    ...pack.characters,
    ...pack.places,
    ...pack.objects,
    ...pack.events,
    ...pack.rules,
  ]) {
    sources.set(e.id, e.sources);
  }
  const out: Record<string, FactQuote> = {};
  for (const id of citedFactIds(bp)) {
    const first = sources.get(id)?.[0];
    if (!first) continue;
    const title = titles.get(first.chapter);
    out[id] = {
      quote: first.quote,
      chapter: first.chapter,
      ...(title ? { chapterTitle: title } : {}),
    };
  }
  return out;
}
