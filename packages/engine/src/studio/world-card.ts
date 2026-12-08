/**
 * The full lore card of one world entry, with its relations (Z-L1d). L1 run 4's Inspector called `world_get` for Wren
 * Ostle, saw no relations (the composition never gave the tools a `loreCard`, so they answered the bare lookup card),
 * judged "Wren Ostle lives in the Canal District" unconfirmed and failed the text — although the dataset states it.
 *
 * Shaped like the Archivist's `LoreCard` (`role-schemas.ts`): `id`, `type`, `name`, `oneLiner`, up to 12 `fields` and up
 * to 12 `related`. Outgoing relations come first as `<type>`; incoming ones as `<type>_from` (e.g. the Canal District's
 * `lives_in_from → wren-ostle-character`). Pure.
 */
import type { DatasetEntity, DatasetWorld } from "@ce/contracts";

const MAX_FIELDS = 12;
const MAX_RELATED = 12;

const clip = (s: string, n: number): string => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length <= n ? t : `${t.slice(0, n - 1)}…`;
};

function entities(world: DatasetWorld): DatasetEntity[] {
  return [
    world.world,
    world.narrative,
    ...world.factions,
    ...world.locations,
    ...world.landmarks,
    ...world.characters,
    ...world.objects,
    ...world.events,
  ];
}

/** The entry's facts: every non-empty text field of its sections, `section.field` → text (at most 12). */
function factsOf(e: DatasetEntity): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [, section] of Object.entries(e.data as Record<string, unknown>)) {
    if (typeof section !== "object" || section === null) continue;
    for (const [k, v] of Object.entries(section as Record<string, unknown>)) {
      if (typeof v !== "string" || v.trim() === "" || k === "name") continue;
      if (Object.keys(out).length >= MAX_FIELDS) return out;
      out[clip(k, 40)] = clip(v, 400);
    }
  }
  return out;
}

const SUMMARY_KEYS = ["summary", "characterDescription", "description", "originStory"];

function oneLinerOf(e: DatasetEntity, facts: Record<string, string>): string {
  for (const k of SUMMARY_KEYS) {
    const v = facts[k];
    if (v) return clip(v, 200);
  }
  return clip(e.name, 200);
}

/** The lore card of `slug`, or undefined when the world has no such entry. */
export function worldLoreCard(
  world: DatasetWorld,
  slug: string,
): Record<string, unknown> | undefined {
  const e = entities(world).find((x) => x.slug === slug);
  if (!e) return undefined;
  const fields = factsOf(e);
  const snake = (t: string) =>
    t
      .toLowerCase()
      .replace(/[^a-z_]+/g, "_")
      .replace(/^_+/, "");
  const related = [
    ...world.relationships
      .filter((r) => r.fromSlug === slug)
      .map((r) => ({ relation: snake(r.type), slug: r.toSlug })),
    ...world.relationships
      .filter((r) => r.toSlug === slug)
      .map((r) => ({ relation: `${snake(r.type)}_from`, slug: r.fromSlug })),
  ]
    .filter((r) => /^[a-z][a-z_]{0,63}$/.test(r.relation))
    .slice(0, MAX_RELATED);
  return {
    id: e.slug,
    type: e.type,
    name: clip(e.name, 80),
    oneLiner: oneLinerOf(e, fields),
    fields,
    related,
  };
}
