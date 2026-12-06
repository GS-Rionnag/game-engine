/* The dataset drawer's model (Burrow spec §5, §6 "Dataset drawer"). Pure: no React, no DOM.
   Grouping, order and gists mirror the engine's world view (packages/engine/src/stages/world-view.ts); the renderer
   may not import the engine, so the rules are restated here and kept in step by test/drawer-model.test.ts. */
import type { DatasetEntity, DatasetEntityType, DatasetWorld } from "@ce/contracts";
import { type FlightPath, type Point, pointAt } from "../../components/motion/flight-path";
import { THREAD } from "../../lib/live-build/threads";

export type DrawerKind =
  | "character"
  | "place"
  | "object"
  | "event"
  | "faction"
  | "world"
  | "narrative";

const KIND_OF: Record<DatasetEntityType, DrawerKind> = {
  character: "character",
  location: "place",
  landmark: "place",
  object: "object",
  event: "event",
  faction: "faction",
  world: "world",
  narrative: "narrative",
};

const KIND_ORDER: readonly DrawerKind[] = [
  "character",
  "place",
  "object",
  "event",
  "faction",
  "world",
  "narrative",
];

const KIND_TITLE: Record<DrawerKind, string> = {
  character: "Characters",
  place: "Places",
  object: "Objects",
  event: "Events",
  faction: "Factions",
  world: "World",
  narrative: "Narrative",
};

const TYPE_LABEL: Record<DatasetEntityType, string> = {
  character: "Character",
  location: "Location",
  landmark: "Landmark",
  object: "Object",
  event: "Event",
  faction: "Faction",
  world: "World",
  narrative: "Story",
};

/** Overview section and the field holding its summary text, per entity type (as world-view.ts). */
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

/** A key field on a card: `[section, field, label, isSlugRef]`. The overview text itself is the gist, not a row. */
type FieldSpec = readonly [section: string, field: string, label: string, ref?: boolean];

const FIELDS: Record<DatasetEntityType, readonly FieldSpec[]> = {
  character: [
    ["characterOverview", "occupationRole", "Role"],
    ["characterOverview", "age", "Age"],
    ["visualIdentity", "signatureLook", "Look"],
    ["personalityTraits", "socialDynamics", "Manner"],
    ["loreHighlights", "originStory", "Origin"],
  ],
  location: [["locationOverview", "worldContext", "Context"]],
  landmark: [["landmarkOverview", "locationParent", "Within", true]],
  object: [["objectOverview", "origin", "Origin"]],
  event: [
    ["eventOverview", "timeline", "When"],
    ["eventOverview", "classification", "Kind"],
    ["locationAndContext", "primaryLocationId", "Where", true],
    ["causeAndEffect", "consequences", "After"],
  ],
  faction: [["factionOverview", "origin", "Origin"]],
  world: [["worldOverview", "primaryTone", "Tone"]],
  narrative: [["narrativeOverview", "tone", "Tone"]],
};

const GIST_MAX = 160;

interface CardField {
  /** `section.field`, e.g. "visualIdentity.signatureLook". */
  key: string;
  label: string;
  value: string;
}

export interface DrawerCard {
  slug: string;
  type: DatasetEntityType;
  kind: DrawerKind;
  name: string;
  /** "Character", "Landmark", … */
  typeLabel: string;
  /** First sentence of the overview text, ≤ 160 chars. */
  gist: string;
  /** `section.field` of the overview text the gist comes from. */
  gistKey: string;
  fields: CardField[];
  /** Relationships this entity takes part in (either end). */
  relations: number;
}

export interface DrawerGroup {
  kind: DrawerKind;
  title: string;
  cards: DrawerCard[];
}

export interface DrawerModel {
  groups: DrawerGroup[];
  bySlug: ReadonlyMap<string, DrawerCard>;
}

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

function read(e: DatasetEntity, section: string, field: string): string {
  const s = (e.data as Record<string, unknown>)[section];
  return s && typeof s === "object" ? str((s as Record<string, unknown>)[field]) : "";
}

/** First sentence, cut on a word boundary with "…" past 160 chars (world-view.ts `gistOf`). */
export function gistOf(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const end = flat.search(/[.!?](?=\s|$)/);
  const sentence = end === -1 ? flat : flat.slice(0, end + 1);
  if (sentence.length <= GIST_MAX) return sentence;
  const room = sentence.slice(0, GIST_MAX - 1);
  const space = room.lastIndexOf(" ");
  const cut = space > 0 ? room.slice(0, space) : room;
  return `${cut.replace(/[\s,;:.!?-]+$/, "")}…`;
}

function compare(a: DrawerCard, b: DrawerCard): number {
  return (
    KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) ||
    a.name.localeCompare(b.name) ||
    a.slug.localeCompare(b.slug)
  );
}

/** Every entity as an index card, grouped by kind in the world view's order (kind, then name). Empty kinds are left out. */
export function buildDrawer(world: DatasetWorld): DrawerModel {
  const entities = new Map<string, DatasetEntity>();
  for (const e of [
    world.world,
    world.narrative,
    ...world.factions,
    ...world.locations,
    ...world.landmarks,
    ...world.characters,
    ...world.objects,
    ...world.events,
  ])
    if (!entities.has(e.slug)) entities.set(e.slug, e);

  const degree = new Map<string, number>();
  for (const r of world.relationships) {
    degree.set(r.fromSlug, (degree.get(r.fromSlug) ?? 0) + 1);
    if (r.toSlug !== r.fromSlug) degree.set(r.toSlug, (degree.get(r.toSlug) ?? 0) + 1);
  }
  const nameOf = (slug: string) => {
    const e = entities.get(slug);
    return e ? e.name || read(e, OVERVIEW[e.type][0], "name") || slug : slug;
  };

  const cards: DrawerCard[] = [];
  for (const e of entities.values()) {
    const [section, textKey] = OVERVIEW[e.type];
    const fields: CardField[] = [];
    for (const [s, f, label, ref] of FIELDS[e.type]) {
      const raw = read(e, s, f);
      if (raw) fields.push({ key: `${s}.${f}`, label, value: ref ? nameOf(raw) : raw });
    }
    cards.push({
      slug: e.slug,
      type: e.type,
      kind: KIND_OF[e.type],
      name: nameOf(e.slug),
      typeLabel: TYPE_LABEL[e.type],
      gist: gistOf(read(e, section, textKey)),
      gistKey: `${section}.${textKey}`,
      fields,
      relations: degree.get(e.slug) ?? 0,
    });
  }
  cards.sort(compare);

  const groups: DrawerGroup[] = [];
  for (const c of cards) {
    const last = groups[groups.length - 1];
    if (last?.kind === c.kind) last.cards.push(c);
    else groups.push({ kind: c.kind, title: KIND_TITLE[c.kind], cards: [c] });
  }
  return { groups, bySlug: new Map(cards.map((c) => [c.slug, c])) };
}

const fold = (s: string) => s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();

/**
 * Cards whose name contains every word of `query` (case- and accent-insensitive), groups without a match dropped.
 * `keep` stays visible whatever the query: the card a bot is reading right now is never filtered out from under it.
 */
export function filterGroups(
  groups: readonly DrawerGroup[],
  query: string,
  keep?: string,
): DrawerGroup[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...groups];
  const out: DrawerGroup[] = [];
  for (const g of groups) {
    const cards = g.cards.filter((c) => {
      if (c.slug === keep) return true;
      const name = fold(c.name);
      return words.every((w) => name.includes(w));
    });
    if (cards.length > 0) out.push({ ...g, cards });
  }
  return out;
}

/** What the highlighter marks: the title, the gist, a key field (by `section.field`), or the relationships count. */
export type HighlightKey = "name" | "gist" | "relations" | `field:${string}`;

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * Which part of the card a `dataset.opened.field` points at. The engine's `field` is free text (≤ 80 chars), so this
 * accepts a full path ("visualIdentity.signatureLook"), the leaf ("signatureLook", "signature_look"), a row label
 * ("Look"), a section ("visualIdentity" → its first row), the overview text ("summary", "description") or
 * "relationships". Anything else, or nothing, marks the title.
 */
export function highlightFor(card: DrawerCard, field?: string): HighlightKey {
  if (!field) return "name";
  const f = norm(field);
  if (!f) return "name";
  if (f === "name" || f === "title") return "name";
  if (/^(relationships?|relations|related|links)$/.test(f)) return "relations";
  const [gistSection, gistLeaf] = card.gistKey.split(".") as [string, string];
  if (
    f === norm(card.gistKey) ||
    f === norm(gistLeaf) ||
    f === "summary" ||
    f === "description" ||
    f === "gist" ||
    f === "overview"
  )
    return "gist";
  for (const x of card.fields) {
    const [section = "", leaf = ""] = x.key.split(".");
    if (f === norm(x.key) || f === norm(leaf) || f === norm(x.label)) return `field:${x.key}`;
    if (f === norm(section) && section !== gistSection) return `field:${x.key}`;
  }
  if (f === norm(gistSection)) return "gist";
  return "name";
}

/* ---------- the open queue ---------- */

export interface OpenRequest {
  slug: string;
  field?: string;
  botId: string;
  seq: number;
}

export interface QueuedOpen extends OpenRequest {
  /** Every `seq` this entry answers for (repeats of the same slug coalesce into one). */
  seqs: number[];
}

/**
 * Adds a `dataset.opened` to the queue. `queue[0]` is the one playing when `playing` is true; it is never touched
 * except to absorb an exact repeat (same slug and field) so the repeat is not played twice. A repeat of a slug that
 * is still waiting merges into that entry (it keeps its place; the newest field and bot win).
 */
export function enqueueOpen(
  queue: readonly QueuedOpen[],
  next: OpenRequest,
  playing: boolean,
): QueuedOpen[] {
  const out = queue.map((q) => ({ ...q, seqs: [...q.seqs] }));
  const head = out[0];
  if (playing && head && head.slug === next.slug && (head.field ?? "") === (next.field ?? "")) {
    head.seqs.push(next.seq);
    return out;
  }
  const at = out.findIndex((q, i) => (!playing || i > 0) && q.slug === next.slug);
  const prev = out[at];
  if (prev) {
    out[at] = { ...next, seqs: [...prev.seqs, next.seq] };
    return out;
  }
  out.push({ ...next, seqs: [next.seq] });
  return out;
}

/** Timeline speed for a backlog: a queue catches up (shorter beats) instead of falling further behind. */
export function paceFor(waiting: number): number {
  if (waiting <= 0) return 1;
  if (waiting === 1) return 1.4;
  return 1.8;
}

/* ---------- choreography ---------- */

/** Nominal milliseconds of each beat (divided by pace × timeScale at run time). */
export const CHOREO = {
  /** Drawer slide-in (DESIGN.md 4 `sheet`, ease-drawer). The scroll starts this far into it. */
  sheet: 320,
  scrollLead: 120,
  /** The scroll spring (visualDuration 350 ms) reads as settled by now; its sub-pixel tail runs on under the next beat. */
  scrollSettle: 420,
  /** Highlighter stroke across the field. */
  wipe: 350,
  /** The lift starts this long before the wipe ends (overlap). */
  liftOverlap: 100,
  /** The ghost leaves this long after the lift starts. */
  liftLead: 120,
  /** Hold at the target before the ghost fades and the card settles. */
  hold: 260,
  /** Ghost fade (DESIGN.md 4 `exit`). */
  exit: 150,
  /** The thread lets go after the ghost has gone. */
  threadFade: 320,
  /** Reduced motion: the ghost's crossfade at the target, in and out. */
  crossfade: 200,
  /** Reduced motion: how long the crossfaded ghost stays. */
  reducedHold: 360,
} as const;

/**
 * The flight curve: the same cubic as the M7 red thread (lib/live-build/threads.ts `threadPath`), leaving level and
 * arriving level, easing out 90 px and in 120 px. The ghost rides it and the thread draws along it behind the ghost.
 */
export function threadCurve(from: Point, to: Point): FlightPath {
  const dx = Math.abs(to.x - from.x);
  const c1 = { x: from.x + Math.min(THREAD.easeOut, dx * 0.3), y: from.y };
  const c2 = { x: to.x - Math.min(THREAD.easeIn, dx * 0.4), y: to.y };
  const path: FlightPath = { from, to, c1, c2, length: 0 };
  let len = 0;
  let prev = from;
  for (let i = 1; i <= 24; i++) {
    const p = pointAt(path, i / 24);
    len += Math.hypot(p.x - prev.x, p.y - prev.y);
    prev = p;
  }
  path.length = len;
  return path;
}

/** The point where a left-to-right curve crosses `x` (the drawer's edge, where the thread's pin sits), by bisection. */
export function pointAtX(path: FlightPath, x: number): Point {
  const ltr = path.to.x >= path.from.x;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (pointAt(path, mid).x < x === ltr) lo = mid;
    else hi = mid;
  }
  return pointAt(path, (lo + hi) / 2);
}

/** Where the list must scroll to bring a card into view (centred when it was out of view), or null when it already is. */
export function scrollTargetFor(
  card: { top: number; height: number },
  view: { scrollTop: number; clientHeight: number; scrollHeight: number },
  margin = 12,
): number | null {
  const top = card.top - margin;
  const bottom = card.top + card.height + margin;
  if (top >= view.scrollTop && bottom <= view.scrollTop + view.clientHeight) return null;
  const max = Math.max(0, view.scrollHeight - view.clientHeight);
  const centred =
    card.height + margin * 2 > view.clientHeight
      ? top
      : card.top + card.height / 2 - view.clientHeight / 2;
  const target = Math.min(max, Math.max(0, Math.round(centred)));
  return Math.abs(target - view.scrollTop) < 1 ? null : target;
}
