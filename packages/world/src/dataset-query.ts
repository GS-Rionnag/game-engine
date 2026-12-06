import type { DatasetEntity, DatasetRelationship, DatasetWorld } from "@ce/contracts";

type EntityType = DatasetEntity["type"];
type Direction = "out" | "in" | "both";
export type RelatedEntry = { relationship: DatasetRelationship; entity: DatasetEntity | undefined };

type Index = {
  all: DatasetEntity[];
  bySlug: Map<string, DatasetEntity>;
  byType: Map<string, DatasetEntity[]>;
  out: Map<string, DatasetRelationship[]>;
  in: Map<string, DatasetRelationship[]>;
  tokens: Map<string, { name: Set<string>; text: Set<string> }>;
};

const cache = new WeakMap<DatasetWorld, Index>();

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function section(e: DatasetEntity, key: string): Record<string, unknown> {
  const v = (e.data as Record<string, unknown>)[key];
  return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
}

const OVERVIEW: Record<string, [string, string]> = {
  character: ["characterOverview", "characterDescription"],
  event: ["eventOverview", "summary"],
  landmark: ["landmarkOverview", "summary"],
  location: ["locationOverview", "summary"],
  object: ["objectOverview", "summary"],
  faction: ["factionOverview", "summary"],
  world: ["worldOverview", "description"],
  narrative: ["narrativeOverview", "summary"],
};

/** The entity's overview/summary text ("" when the data has none). */
function entityText(e: DatasetEntity): string {
  const spec = OVERVIEW[e.type];
  return spec ? str(section(e, spec[0])[spec[1]]) : "";
}

function tokenize(s: string): string[] {
  return s.toLowerCase().match(/[a-z0-9]+/g) ?? [];
}

function push<K, V>(m: Map<K, V[]>, k: K, v: V): void {
  const list = m.get(k);
  if (list) list.push(v);
  else m.set(k, [v]);
}

function index(world: DatasetWorld): Index {
  const hit = cache.get(world);
  if (hit) return hit;
  const all = [
    world.world,
    world.narrative,
    ...world.factions,
    ...world.locations,
    ...world.landmarks,
    ...world.characters,
    ...world.objects,
    ...world.events,
  ];
  const idx: Index = {
    all,
    bySlug: new Map(),
    byType: new Map(),
    out: new Map(),
    in: new Map(),
    tokens: new Map(),
  };
  for (const e of all) {
    if (!idx.bySlug.has(e.slug)) idx.bySlug.set(e.slug, e);
    push(idx.byType, e.type, e);
    idx.tokens.set(e.slug, {
      name: new Set(tokenize(`${e.name} ${e.slug}`)),
      text: new Set(tokenize(entityText(e))),
    });
  }
  for (const r of world.relationships) {
    push(idx.out, r.fromSlug, r);
    push(idx.in, r.toSlug, r);
  }
  cache.set(world, idx);
  return idx;
}

export function bySlug(world: DatasetWorld, slug: string): DatasetEntity | undefined {
  return index(world).bySlug.get(slug);
}

export function ofType(world: DatasetWorld, type: EntityType): DatasetEntity[] {
  return index(world).byType.get(type) ?? [];
}

/** Relationships touching `slug`; `types` filters by relationship type, `direction` defaults to "both". */
export function related(
  world: DatasetWorld,
  slug: string,
  opts: { types?: string[]; direction?: Direction } = {},
): RelatedEntry[] {
  const idx = index(world);
  const direction = opts.direction ?? "both";
  const rels = [
    ...(direction !== "in" ? (idx.out.get(slug) ?? []) : []),
    ...(direction !== "out" ? (idx.in.get(slug) ?? []) : []),
  ];
  return rels
    .filter((r) => !opts.types || opts.types.includes(r.type))
    .map((r) => ({
      relationship: r,
      entity: idx.bySlug.get(r.fromSlug === slug ? r.toSlug : r.fromSlug),
    }));
}

/** Token-scored search over name (weight 3) and overview text (weight 1); best first. */
export function search(
  world: DatasetWorld,
  text: string,
  opts: { limit?: number } = {},
): DatasetEntity[] {
  const idx = index(world);
  const query = [...new Set(tokenize(text))];
  if (query.length === 0) return [];
  const scored: { e: DatasetEntity; score: number }[] = [];
  for (const e of idx.all) {
    const t = idx.tokens.get(e.slug);
    if (!t) continue;
    let score = 0;
    for (const q of query) score += (t.name.has(q) ? 3 : 0) + (t.text.has(q) ? 1 : 0);
    if (score > 0) scored.push({ e, score });
  }
  scored.sort((a, b) => b.score - a.score || a.e.name.localeCompare(b.e.name));
  return scored.slice(0, opts.limit ?? 10).map((s) => s.e);
}

const SUMMARY_ORDER: [EntityType, string][] = [
  ["world", "World"],
  ["location", "Locations"],
  ["landmark", "Landmarks"],
  ["character", "Characters"],
  ["object", "Objects"],
  ["event", "Events"],
  ["faction", "Factions"],
];

function oneLine(s: string, words: number): string {
  const w = s.trim().split(/\s+/).filter(Boolean);
  return w.length > words ? `${w.slice(0, words).join(" ")}…` : w.join(" ");
}

/** Compact text listing entities by type (`slug: name — one-line gist`), bounded to `maxChars`. */
export function datasetSummary(world: DatasetWorld, opts: { maxChars?: number } = {}): string {
  const max = opts.maxChars ?? 6000;
  const out: string[] = [];
  let used = 0;
  const add = (line: string): boolean => {
    if (used + line.length + 1 > max) return false;
    out.push(line);
    used += line.length + 1;
    return true;
  };
  for (const [type, title] of SUMMARY_ORDER) {
    const items = ofType(world, type);
    if (items.length === 0) continue;
    if (!add(`## ${title}`)) break;
    for (const e of items) {
      const gist = oneLine(entityText(e), 14);
      if (!add(gist ? `${e.slug}: ${e.name} — ${gist}` : `${e.slug}: ${e.name}`)) {
        return out.join("\n");
      }
    }
  }
  return out.join("\n");
}
