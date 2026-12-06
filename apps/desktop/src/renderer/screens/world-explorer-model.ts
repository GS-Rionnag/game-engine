import type { DatasetEntity, DatasetWorld } from "@ce/contracts";

/** Pure view-model for the World Explorer. Nothing here parses meaning out of slugs. */

export type TabId = "characters" | "places" | "objects" | "events" | "factions";

const TAB_ORDER: { id: TabId; label: string }[] = [
  { id: "characters", label: "Characters" },
  { id: "places", label: "Places" },
  { id: "objects", label: "Objects" },
  { id: "events", label: "Events" },
  { id: "factions", label: "Factions" },
];

export type ExplorerEntry = {
  slug: string;
  name: string;
  /** Shown beside the name when a tab mixes types (Places: location / landmark). */
  kind: string | null;
  tab: TabId;
  entity: DatasetEntity;
};

type ExplorerTab = { id: TabId; label: string; entries: ExplorerEntry[] };

export type Explorer = {
  tabs: ExplorerTab[];
  bySlug: Map<string, ExplorerEntry>;
};

const byName = (a: ExplorerEntry, b: ExplorerEntry) =>
  a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) || a.slug.localeCompare(b.slug);

export function buildExplorer(world: DatasetWorld): Explorer {
  const make = (entities: DatasetEntity[], tab: TabId, kind: string | null): ExplorerEntry[] =>
    entities.map((entity) => ({ slug: entity.slug, name: entity.name, kind, tab, entity }));
  const groups: Record<TabId, ExplorerEntry[]> = {
    characters: make(world.characters, "characters", null),
    places: [
      ...make(world.locations, "places", "Location"),
      ...make(world.landmarks, "places", "Landmark"),
    ],
    objects: make(world.objects, "objects", null),
    events: make(world.events, "events", null),
    factions: make(world.factions, "factions", null),
  };
  const tabs: ExplorerTab[] = [];
  const bySlug = new Map<string, ExplorerEntry>();
  for (const t of TAB_ORDER) {
    const entries = groups[t.id].sort(byName);
    if (entries.length === 0) continue;
    tabs.push({ id: t.id, label: t.label, entries });
    for (const e of entries) bySlug.set(e.slug, e);
  }
  return { tabs, bySlug };
}

export function filterEntries(entries: ExplorerEntry[], query: string): ExplorerEntry[] {
  const needle = query.trim().toLowerCase();
  return needle ? entries.filter((e) => e.name.toLowerCase().includes(needle)) : entries;
}

export function worldHeader(world: DatasetWorld): { title: string; summary: string } {
  const overview = world.world.data.worldOverview;
  return { title: world.world.name, summary: asText(overview?.description) ?? "" };
}

// ---- detail sections ---------------------------------------------------------------------------

type DetailField = { key: string; label: string; text: string | null; items: string[] };
export type DetailSection = { key: string; label: string; fields: DetailField[] };

/** "locationAndContext" becomes "Location and context". */
export function humanize(key: string): string {
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim()
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function asText(value: unknown): string | null {
  if (typeof value === "string") return value.trim() === "" ? null : value;
  if (typeof value === "number") return String(value);
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return null;
}

function toField(key: string, value: unknown): DetailField | null {
  const text = asText(value);
  if (text !== null) return { key, label: humanize(key), text, items: [] };
  if (Array.isArray(value)) {
    const items = value.map(asText).filter((s): s is string => s !== null);
    if (items.length > 0) return { key, label: humanize(key), text: null, items };
  }
  return null;
}

/** Every object section of `data`, in file order, with empty fields (and empty sections) dropped. */
export function detailSections(entity: DatasetEntity): DetailSection[] {
  const sections: DetailSection[] = [];
  for (const [key, value] of Object.entries(entity.data)) {
    if (key === "id" || value === null || typeof value !== "object" || Array.isArray(value)) {
      continue;
    }
    const fields: DetailField[] = [];
    for (const [fieldKey, fieldValue] of Object.entries(value as Record<string, unknown>)) {
      // The title already says the name.
      if (fieldKey === "name") continue;
      const field = toField(fieldKey, fieldValue);
      if (field) fields.push(field);
    }
    if (fields.length > 0) sections.push({ key, label: humanize(key), fields });
  }
  return sections;
}

// ---- relationships -----------------------------------------------------------------------------

export type RelationshipLine = {
  /** "Name — relation — Name", as the dataset states it (from to to). */
  text: string;
  /** The entity on the other side; null when the dataset names a slug it does not contain. */
  otherSlug: string | null;
  description: string | null;
};

export function relationshipLines(
  world: DatasetWorld,
  explorer: Explorer,
  slug: string,
): RelationshipLine[] {
  const nameOf = (s: string) => explorer.bySlug.get(s)?.name ?? s;
  const lines: RelationshipLine[] = [];
  for (const r of world.relationships) {
    if (r.fromSlug !== slug && r.toSlug !== slug) continue;
    const other = r.fromSlug === slug ? r.toSlug : r.fromSlug;
    lines.push({
      text: `${nameOf(r.fromSlug)} — ${r.type.replace(/_/g, " ")} — ${nameOf(r.toSlug)}`,
      otherSlug: explorer.bySlug.has(other) ? other : null,
      description: asText(r.metadata?.description),
    });
  }
  return lines.sort((a, b) => a.text.localeCompare(b.text));
}
