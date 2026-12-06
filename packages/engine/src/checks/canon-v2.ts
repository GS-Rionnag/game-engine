import { createHash } from "node:crypto";
import type { CanonClaim, DatasetEntity, DatasetRelationship, DatasetWorld } from "@ce/contracts";
import { stem, wordsOf } from "./canon-text";

/**
 * How a claimed relation is judged against the dataset. A relation the dataset uses but this table
 * omits is a plain directed relation; `references_*` types are mention links like `other`.
 * - `symmetric`: A–B matches B–A.
 * - `single`: one object per subject (a different object contradicts, unless one place contains the other).
 *   `belongs_to` is deliberately not `single`: real data points it at factions, characters and places alike,
 *   so one subject can belong to several, and comparing only against objects of the same type would still
 *   misjudge a character in two factions. A different object is therefore `unsupported`, never an error.
 * - `oneOwner`: one subject per object (a different subject contradicts).
 * - `ownedVia`: the inverse relation (object -> owning character) that also states ownership; it counts only
 *   between an object and a character, and only another character can contradict it.
 * - `opposite`: the same pair under this relation (either direction) contradicts.
 * - `mention`: an association only ("X is mentioned with Y"), never support for another relation.
 */
export type RelationPolicy = {
  symmetric?: true;
  single?: true;
  oneOwner?: true;
  ownedVia?: string;
  opposite?: string;
  mention?: true;
};

export const RELATION_POLICY: Readonly<Record<string, RelationPolicy>> = {
  related_to: { symmetric: true },
  knows: { symmetric: true },
  allied_with: { symmetric: true, opposite: "conflicts_with" },
  conflicts_with: { symmetric: true, opposite: "allied_with" },
  lives_in: { single: true },
  located_in: { single: true },
  occurs_at: { single: true },
  belongs_to: {},
  part_of: { single: true },
  owns: { oneOwner: true, ownedVia: "belongs_to" },
  participates_in: {},
  caused: {},
  works_for: {},
  controls: {},
  member_of: {},
  uses: {},
  seeks: {},
  influences: {},
  protects: {},
  guards: {},
  other: { mention: true },
};

/** Relations that put something inside a place; used so "lives in the valley" ≠ "lives on its bridge". */
const CONTAINMENT = ["part_of", "located_in"];

const policyOf = (relation: string): RelationPolicy | undefined =>
  RELATION_POLICY[relation] ?? (relation.startsWith("references_") ? { mention: true } : undefined);

type CanonV2Code =
  | "unknown-slug"
  | "legacy-id"
  | "wrong-type"
  | "unknown-name"
  | "out-of-world"
  | "name-mismatch"
  | "contradiction"
  | "unknown-relation"
  | "unsupported"
  /** Canon over strings only: the proof has no captured text (N §2.4). */
  | "no-captured-text";

export type CanonV2Issue = {
  /**
   * Stable hash of the code and what the issue is about: a claim's triple and line, or a name/slug plus the
   * id of the element it sits in (node tree, clue, cast member, place, object). Never array indexes, so
   * edits elsewhere keep the Inspector's rulings attached. `path` is only the human-readable location.
   */
  issueId: string;
  severity: "error" | "warning";
  code: CanonV2Code;
  message: string;
  slugs: string[];
  path: string;
};

export type CanonV2Report = { errors: CanonV2Issue[]; warnings: CanonV2Issue[] };
export type CanonV2Input = { claims?: readonly CanonClaim[] };

type NameEntry = { entity: DatasetEntity; words: string[] };

export type DatasetIndex = {
  readonly kind: "canon-v2-index";
  bySlug: Map<string, DatasetEntity>;
  out: Map<string, DatasetRelationship[]>;
  in: Map<string, DatasetRelationship[]>;
  relationTypes: Set<string>;
  /** Normalised full name → entities with that name. */
  names: Map<string, DatasetEntity[]>;
  /** Every name form of every entity, as words, for partial matches. */
  nameWords: NameEntry[];
};

const TYPE_SUFFIX = /-(?:world|narrative|faction|location|landmark|character|object|event)$/;
const OVERVIEW_KEYS = [
  "characterOverview",
  "eventOverview",
  "landmarkOverview",
  "locationOverview",
  "objectOverview",
  "factionOverview",
  "worldOverview",
  "narrativeOverview",
];

/** Name, overview name and slug-derived name ("moth-warden-character" → "moth warden"). */
export function nameForms(e: DatasetEntity): string[] {
  const forms = [e.name, e.slug.replace(TYPE_SUFFIX, "").replace(/-/g, " ")];
  for (const key of OVERVIEW_KEYS) {
    const name = (e.data as Record<string, { name?: unknown } | undefined>)[key]?.name;
    if (typeof name === "string") forms.push(name);
  }
  return forms;
}

export const nameKey = (s: string) => wordsOf(stem(s)).join(" ");

function push<K, V>(m: Map<K, V[]>, k: K, v: V): void {
  const list = m.get(k);
  if (list) list.push(v);
  else m.set(k, [v]);
}

/** Builds the lookup maps once; pass the result to `checkCanonV2` to check many writes cheaply. */
export function indexDataset(world: DatasetWorld): DatasetIndex {
  const idx: DatasetIndex = {
    kind: "canon-v2-index",
    bySlug: new Map(),
    out: new Map(),
    in: new Map(),
    relationTypes: new Set(),
    names: new Map(),
    nameWords: [],
  };
  const entities = [
    world.world,
    world.narrative,
    ...world.factions,
    ...world.locations,
    ...world.landmarks,
    ...world.characters,
    ...world.objects,
    ...world.events,
  ];
  for (const e of entities) {
    if (idx.bySlug.has(e.slug)) continue;
    idx.bySlug.set(e.slug, e);
    for (const key of new Set(nameForms(e).map(nameKey))) {
      if (key === "") continue;
      push(idx.names, key, e);
      idx.nameWords.push({ entity: e, words: key.split(" ") });
    }
  }
  for (const r of world.relationships) {
    push(idx.out, r.fromSlug, r);
    push(idx.in, r.toSlug, r);
    idx.relationTypes.add(r.type);
  }
  return idx;
}

const isIndex = (source: DatasetWorld | DatasetIndex): source is DatasetIndex =>
  source.kind === "canon-v2-index";

/** Deterministic, pure lore check of claims against the dataset. */
export function checkCanonV2(
  source: DatasetWorld | DatasetIndex,
  input: CanonV2Input,
): CanonV2Report {
  const idx = isIndex(source) ? source : indexDataset(source);
  const report: CanonV2Report = { errors: [], warnings: [] };
  const seen = new Set<string>();
  const ids = new Set<string>();
  /** `key` is the issue's stable identity (see `CanonV2Issue.issueId`); a repeated id is dropped. */
  const add = (
    severity: CanonV2Issue["severity"],
    code: CanonV2Code,
    path: string,
    message: string,
    slugs: string[],
    key: string,
  ) => {
    const issueId = createHash("sha256").update(`${code}\n${key}`).digest("hex").slice(0, 12);
    if (ids.has(issueId)) return;
    ids.add(issueId);
    const issue = { issueId, severity, code, message, slugs, path };
    (severity === "error" ? report.errors : report.warnings).push(issue);
  };
  /** First occurrence wins for a bad slug, so one typo is one issue. */
  const once = (key: string) => {
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  };

  /** A slug that exists; reports legacy ids and unknown slugs (once per slug within `scope`). */
  const entityOf = (
    slug: string,
    path: string,
    what: string,
    scope: string,
  ): DatasetEntity | undefined => {
    if (slug.includes(".")) {
      if (once(`legacy|${scope}|${slug}`)) {
        add(
          "error",
          "legacy-id",
          path,
          `${what} "${slug}" is an old world-pack id; use the dataset slug instead`,
          [slug],
          `${scope}|${slug}`,
        );
      }
      return undefined;
    }
    const entity = idx.bySlug.get(slug);
    if (!entity && once(`unknown|${scope}|${slug}`)) {
      add(
        "error",
        "unknown-slug",
        path,
        `${what} "${slug}" is not a slug in the dataset`,
        [slug],
        `${scope}|${slug}`,
      );
    }
    return entity;
  };

  input.claims?.forEach((c, i) => {
    checkClaim(c, `claims[${i}]`, `claim|${c.subject}|${c.relation}|${c.object}|${c.lineId ?? ""}`);
  });
  return report;

  function checkClaim(c: CanonClaim, path: string, key: string) {
    const at = c.lineId === undefined ? "" : ` (line ${c.lineId})`;
    const said = `${c.subject} ${c.relation} ${c.object}`;
    const subject = entityOf(c.subject, path, "claim subject", key);
    const object = entityOf(c.object, path, "claim object", key);
    if (!subject || !object) return;
    const policy = policyOf(c.relation);
    if (!policy && !idx.relationTypes.has(c.relation)) {
      add(
        "warning",
        "unknown-relation",
        path,
        `claim "${said}"${at} uses the relation "${c.relation}", which the dataset never uses`,
        [c.subject, c.object],
        key,
      );
      return;
    }
    const outOf = (slug: string, type: string) =>
      (idx.out.get(slug) ?? []).filter((r) => r.type === type);
    const between = (a: string, b: string) =>
      [...(idx.out.get(a) ?? []), ...(idx.in.get(a) ?? [])].filter(
        (r) => (r.fromSlug === a && r.toSlug === b) || (r.fromSlug === b && r.toSlug === a),
      );
    const pair = between(c.subject, c.object);

    const matches = pair.some(
      (r) =>
        r.type === c.relation &&
        (r.fromSlug === c.subject || (policy?.symmetric === true && r.toSlug === c.subject)),
    );
    if (matches) return;

    const contradict = (message: string, others: string[]) =>
      add(
        "error",
        "contradiction",
        path,
        `claim "${said}"${at} contradicts the dataset: ${message}`,
        [c.subject, c.object, ...others],
        key,
      );

    if (policy?.opposite) {
      const opposite = pair.find((r) => r.type === policy.opposite);
      if (opposite) {
        return contradict(`it says ${opposite.fromSlug} ${opposite.type} ${opposite.toSlug}`, []);
      }
    }
    if (policy?.single) {
      const stated = outOf(c.subject, c.relation).map((r) => r.toSlug);
      const conflicting = stated.filter((s) => !nested(s, c.object));
      if (stated.length > 0 && conflicting.length === stated.length) {
        const sorted = [...new Set(conflicting)].sort();
        return contradict(`it says ${c.subject} ${c.relation} ${sorted.join(", ")}`, sorted);
      }
    }
    if (policy?.oneOwner) {
      // Character owners stated the other way round ("O belongs_to C"), for an object only.
      const via = policy.ownedVia;
      const viaOwners =
        via !== undefined && object.type === "object"
          ? outOf(c.object, via)
              .map((r) => r.toSlug)
              .filter((s) => idx.bySlug.get(s)?.type === "character")
          : [];
      if (viaOwners.includes(c.subject)) return;
      const stated = new Map<string, string>();
      for (const r of idx.in.get(c.object) ?? []) {
        if (r.type === c.relation && r.fromSlug !== c.subject) {
          stated.set(r.fromSlug, `${r.fromSlug} ${r.type} ${r.toSlug}`);
        }
      }
      if (subject.type === "character") {
        for (const owner of viaOwners) stated.set(owner, `${c.object} ${via} ${owner}`);
      }
      if (stated.size > 0) {
        const sorted = [...stated.keys()].sort();
        const says = [...new Set(stated.values())].sort().join("; ");
        return contradict(`it says ${says}`, sorted);
      }
    }

    const links = pair
      .map((r) => `${r.fromSlug} ${r.type} ${r.toSlug}`)
      .filter((v, i, all) => all.indexOf(v) === i)
      .sort();
    const mentionOnly = pair.length > 0 && pair.every((r) => policyOf(r.type)?.mention === true);
    const note = mentionOnly
      ? `; only a mention links them (${links.join("; ")}), so an association exists`
      : links.length > 0
        ? `; the dataset says ${links.join("; ")}`
        : "";
    add(
      "warning",
      "unsupported",
      path,
      `claim "${said}"${at} is not stated in the dataset${note}`,
      [c.subject, c.object],
      key,
    );
  }

  /** True when one place lies inside the other through part_of/located_in links. */
  function nested(a: string, b: string): boolean {
    return ancestors(a).has(b) || ancestors(b).has(a);
  }

  function ancestors(slug: string): Set<string> {
    const found = new Set<string>();
    const queue = [slug];
    while (queue.length > 0) {
      const next = queue.shift() as string;
      for (const r of idx.out.get(next) ?? []) {
        if (CONTAINMENT.includes(r.type) && !found.has(r.toSlug)) {
          found.add(r.toSlug);
          queue.push(r.toSlug);
        }
      }
    }
    return found;
  }
}
