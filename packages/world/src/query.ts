import type { Character, FactId, WorldPack, WorldRule } from "@ce/contracts";

export type Fact =
  | WorldPack["characters"][number]
  | WorldPack["places"][number]
  | WorldPack["objects"][number]
  | WorldPack["events"][number]
  | WorldRule;
export type FactKind = "character" | "place" | "object" | "event" | "rule";

const KINDS: Record<string, FactKind> = {
  char: "character",
  place: "place",
  obj: "object",
  event: "event",
  rule: "rule",
};

export type WorldIndex = {
  byId(id: FactId): Fact | undefined;
  charactersAt(placeId: FactId): Character[];
  rulesFor(id: FactId): WorldRule[];
  kindOf(id: FactId): FactKind | undefined;
};

export function indexWorld(pack: WorldPack): WorldIndex {
  const facts = new Map<string, Fact>();
  for (const f of [
    ...pack.characters,
    ...pack.places,
    ...pack.objects,
    ...pack.events,
    ...pack.rules,
  ]) {
    facts.set(f.id, f);
  }
  return {
    byId: (id) => facts.get(id),
    kindOf: (id) => (facts.has(id) ? KINDS[id.split(".")[0] ?? ""] : undefined),
    charactersAt(placeId) {
      const place = pack.places.find((p) => p.id === placeId);
      const present = new Set(place?.inhabitants ?? []);
      return pack.characters.filter((c) => present.has(c.id) || c.usualPlaces.includes(placeId));
    },
    rulesFor: (id) => pack.rules.filter((r) => r.appliesTo.includes(id)),
  };
}
