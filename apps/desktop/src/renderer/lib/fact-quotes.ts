import type { Blueprint, DatasetEntity, DatasetWorld, GetWorldResponse } from "@ce/contracts";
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

/** Dataset slugs have no dot; legacy FactIds are `kind.name`. */
const isSlug = (id: string) => !id.includes(".");

/** The cited ids that are dataset slugs. */
export const citedSlugs = (bp: Blueprint): string[] => citedFactIds(bp).filter(isSlug);

/** True when every cite is a dataset slug (so the legacy world pack is not needed). */
export const citesOnlySlugs = (bp: Blueprint): boolean => {
  const ids = citedFactIds(bp);
  return ids.length > 0 && ids.every(isSlug);
};

const TYPE_NAMES: Record<DatasetEntity["type"], string> = {
  world: "World",
  faction: "Faction",
  location: "Location",
  landmark: "Landmark",
  character: "Character",
  object: "Object",
  event: "Event",
  narrative: "Narrative",
};

/** The entity's gist: the first summary-like field its type carries. */
function entityGist(e: DatasetEntity): string {
  const d = e.data;
  const pick = [
    d.characterOverview?.characterDescription,
    d.eventOverview?.summary,
    d.landmarkOverview?.summary,
    d.locationOverview?.summary,
    d.objectOverview?.summary,
    d.factionOverview?.summary,
    d.worldOverview?.description,
    d.narrativeOverview?.summary,
    d.loreHighlights?.originStory,
  ].find((t) => typeof t === "string" && t.trim() !== "");
  return (pick ?? "").trim().slice(0, 4000);
}

/** The gist and a "Name · Type" label for each cited dataset slug the dataset knows. */
export function datasetQuotes(bp: Blueprint, world: DatasetWorld): Record<string, FactQuote> {
  const bySlug = new Map<string, DatasetEntity>();
  for (const e of [
    world.world,
    world.narrative,
    ...world.factions,
    ...world.locations,
    ...world.landmarks,
    ...world.characters,
    ...world.objects,
    ...world.events,
  ]) {
    bySlug.set(e.slug, e);
  }
  const out: Record<string, FactQuote> = {};
  for (const slug of citedSlugs(bp)) {
    const e = bySlug.get(slug);
    if (!e) continue;
    out[slug] = {
      quote: entityGist(e) || e.name,
      label: `${e.name} · ${TYPE_NAMES[e.type]}`.slice(0, 300),
    };
  }
  return out;
}
