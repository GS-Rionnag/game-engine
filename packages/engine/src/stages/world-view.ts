import type { DatasetEntity, DatasetEntityType, DatasetWorld } from "@ce/contracts";

export type WorldKind =
  | "character"
  | "place"
  | "object"
  | "event"
  | "faction"
  | "world"
  | "narrative";

export type WorldCard = {
  slug: string;
  type: DatasetEntityType;
  kind: WorldKind;
  name: string;
  gist: string;
};

export type WorldView = {
  slugs: ReadonlySet<string>;
  /** "place" = location or landmark. */
  kindOf(ref: string): WorldKind | undefined;
  /** Entity name, else the overview name. */
  nameOf(ref: string): string | undefined;
  /** gist = first sentence of the type's overview summary/description, ≤ 160 chars. */
  card(ref: string): WorldCard | undefined;
  /** Stable order: kind, then name. */
  cards(kind?: WorldKind): WorldCard[];
  /** Cards grouped by kind, whole lines only, ends with "… (+N more)" when capped to `maxChars`. */
  summary(maxChars: number): string;
  /** Slug of the character with the most relationships; ties → alphabetical slug. */
  defaultPlayer: string | undefined;
};

const KIND_OF: Record<DatasetEntityType, WorldKind> = {
  character: "character",
  location: "place",
  landmark: "place",
  object: "object",
  event: "event",
  faction: "faction",
  world: "world",
  narrative: "narrative",
};

const KIND_ORDER: WorldKind[] = [
  "character",
  "place",
  "object",
  "event",
  "faction",
  "world",
  "narrative",
];

const KIND_TITLE: Record<WorldKind, string> = {
  character: "Characters",
  place: "Places",
  object: "Objects",
  event: "Events",
  faction: "Factions",
  world: "World",
  narrative: "Narrative",
};

/** Overview section and the field holding its summary text, per entity type. */
const OVERVIEW: Record<DatasetEntityType, [string, string]> = {
  character: ["characterOverview", "characterDescription"],
  event: ["eventOverview", "summary"],
  landmark: ["landmarkOverview", "summary"],
  location: ["locationOverview", "summary"],
  object: ["objectOverview", "summary"],
  faction: ["factionOverview", "summary"],
  world: ["worldOverview", "description"],
  narrative: ["narrativeOverview", "summary"],
};

const GIST_MAX = 160;

function overviewField(e: DatasetEntity, field: string | "text"): string {
  const [sectionKey, textKey] = OVERVIEW[e.type];
  const section = (e.data as Record<string, unknown>)[sectionKey];
  if (!section || typeof section !== "object") return "";
  const v = (section as Record<string, unknown>)[field === "text" ? textKey : field];
  return typeof v === "string" ? v.trim() : "";
}

function gistOf(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const end = flat.search(/[.!?](?=\s|$)/);
  const sentence = end === -1 ? flat : flat.slice(0, end + 1);
  if (sentence.length <= GIST_MAX) return sentence;
  const room = sentence.slice(0, GIST_MAX - 1);
  const space = room.lastIndexOf(" ");
  const cut = space > 0 ? room.slice(0, space) : room;
  return `${cut.replace(/[\s,;:.!?-]+$/, "")}…`;
}

function compare(a: WorldCard, b: WorldCard): number {
  return (
    KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) ||
    a.name.localeCompare(b.name) ||
    a.slug.localeCompare(b.slug)
  );
}

function line(c: WorldCard): string {
  return c.gist ? `${c.slug}: ${c.name} — ${c.gist}` : `${c.slug}: ${c.name}`;
}

export function createWorldView(world: DatasetWorld): WorldView {
  const entities = new Map<string, DatasetEntity>();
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
  for (const e of all) if (!entities.has(e.slug)) entities.set(e.slug, e);

  const cardMap = new Map<string, WorldCard>();
  for (const e of entities.values()) {
    cardMap.set(e.slug, {
      slug: e.slug,
      type: e.type,
      kind: KIND_OF[e.type],
      name: e.name || overviewField(e, "name") || e.slug,
      gist: gistOf(overviewField(e, "text")),
    });
  }
  const sorted = [...cardMap.values()].sort(compare);

  const degree = new Map<string, number>();
  for (const r of world.relationships) {
    degree.set(r.fromSlug, (degree.get(r.fromSlug) ?? 0) + 1);
    degree.set(r.toSlug, (degree.get(r.toSlug) ?? 0) + 1);
  }
  let defaultPlayer: string | undefined;
  let best = -1;
  for (const c of [...cardMap.values()]
    .filter((x) => x.type === "character")
    .sort((a, b) => a.slug.localeCompare(b.slug))) {
    const d = degree.get(c.slug) ?? 0;
    if (d > best) {
      best = d;
      defaultPlayer = c.slug;
    }
  }

  function summary(maxChars: number): string {
    // lines[k] = text for the first k cards (headers included); built incrementally.
    const lines: string[] = [];
    const sizeAfter: number[] = [0];
    let size = 0;
    let lastKind: WorldKind | undefined;
    const push = (l: string) => {
      size += l.length + (lines.length > 0 ? 1 : 0);
      lines.push(l);
    };
    const lineCount: number[] = [0];
    for (const c of sorted) {
      if (c.kind !== lastKind) {
        push(`## ${KIND_TITLE[c.kind]}`);
        lastKind = c.kind;
      }
      push(line(c));
      sizeAfter.push(size);
      lineCount.push(lines.length);
    }
    const total = sorted.length;
    for (let k = total; k >= 0; k--) {
      const footer = k < total ? `… (+${total - k} more)` : "";
      const n = lineCount[k] ?? 0;
      const len = (sizeAfter[k] ?? 0) + (footer ? footer.length + (n > 0 ? 1 : 0) : 0);
      if (len <= maxChars) return [...lines.slice(0, n), ...(footer ? [footer] : [])].join("\n");
    }
    return "";
  }

  return {
    slugs: new Set(cardMap.keys()),
    kindOf: (ref) => cardMap.get(ref)?.kind,
    nameOf: (ref) => cardMap.get(ref)?.name,
    card: (ref) => cardMap.get(ref),
    cards: (kind) => (kind ? sorted.filter((c) => c.kind === kind) : [...sorted]),
    summary,
    defaultPlayer,
  };
}
