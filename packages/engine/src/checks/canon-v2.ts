import { createHash } from "node:crypto";
import type {
  Blueprint,
  CanonClaim,
  DatasetEntity,
  DatasetEntityType,
  DatasetRelationship,
  DatasetWorld,
  Provenance,
} from "@ce/contracts";
import {
  COMMON,
  isTitleCase,
  OUT_OF_WORLD,
  PHRASE,
  plain,
  sentenceInitial,
  stem,
  wordsOf,
} from "./canon";

/**
 * How a claimed relation is judged against the dataset. A relation the dataset uses but this table
 * omits is a plain directed relation; `references_*` types are mention links like `other`.
 * - `symmetric`: A–B matches B–A.
 * - `single`: one object per subject (a different object contradicts, unless one place contains the other).
 * - `oneOwner`: one subject per object (a different subject contradicts).
 * - `opposite`: the same pair under this relation (either direction) contradicts.
 * - `mention`: an association only ("X is mentioned with Y"), never support for another relation.
 */
export type RelationPolicy = {
  symmetric?: true;
  single?: true;
  oneOwner?: true;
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
  belongs_to: { single: true },
  part_of: { single: true },
  owns: { oneOwner: true },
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

/** Which entity types each kind of blueprint ref accepts (`any`: every dataset slug). */
const REF_TYPES = {
  character: ["character"],
  place: ["location", "landmark"],
  object: ["object"],
  any: undefined,
} satisfies Record<string, readonly DatasetEntityType[] | undefined>;
type RefKind = keyof typeof REF_TYPES;

type CanonV2Code =
  | "unknown-slug"
  | "legacy-id"
  | "wrong-type"
  | "unknown-name"
  | "out-of-world"
  | "name-mismatch"
  | "contradiction"
  | "unknown-relation"
  | "unsupported";

export type CanonV2Issue = {
  /** Stable hash of code, path, slugs (and the name, for name issues). */
  issueId: string;
  severity: "error" | "warning";
  code: CanonV2Code;
  message: string;
  slugs: string[];
  path: string;
};

export type CanonV2Report = { errors: CanonV2Issue[]; warnings: CanonV2Issue[] };
export type CanonV2Input = { blueprint?: Blueprint; claims?: readonly CanonClaim[] };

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
function nameForms(e: DatasetEntity): string[] {
  const forms = [e.name, e.slug.replace(TYPE_SUFFIX, "").replace(/-/g, " ")];
  for (const key of OVERVIEW_KEYS) {
    const name = (e.data as Record<string, { name?: unknown } | undefined>)[key]?.name;
    if (typeof name === "string") forms.push(name);
  }
  return forms;
}

const nameKey = (s: string) => wordsOf(stem(s)).join(" ");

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

/** Name resolution: a single entity, several candidates, or nothing. */
type Resolution = { entity: DatasetEntity } | { candidates: DatasetEntity[] } | undefined;

const isCommon = (w: string) => COMMON.has(w);

function resolveWords(idx: DatasetIndex, words: string[]): Resolution {
  if (words.length === 0) return undefined;
  const key = words.join(" ");
  for (const k of [key, key.replace(/es$/, ""), key.replace(/s$/, "")]) {
    const exact = idx.names.get(k);
    if (exact)
      return exact.length === 1 ? { entity: exact[0] as DatasetEntity } : { candidates: exact };
  }
  if (words.every(isCommon)) return undefined; // "the Old" is not a partial name
  const any = new Map<string, DatasetEntity>();
  const tails = new Map<string, DatasetEntity>();
  for (const { entity, words: name } of idx.nameWords) {
    for (let i = 0; i + words.length <= name.length; i++) {
      if (words.every((w, j) => name[i + j] === w)) {
        any.set(entity.slug, entity);
        if (i + words.length === name.length) tails.set(entity.slug, entity);
      }
    }
  }
  if (any.size === 1) return { entity: [...any.values()][0] as DatasetEntity };
  if (tails.size === 1) return { entity: [...tails.values()][0] as DatasetEntity };
  if (any.size > 1) return { candidates: [...any.values()] };
  return undefined;
}

const resolveName = (idx: DatasetIndex, name: string) => resolveWords(idx, wordsOf(stem(name)));

/** Names in `text` the dataset cannot pin to one entity, with any candidates found. */
function unresolvedNames(
  idx: DatasetIndex,
  text: string,
): { name: string; candidates: DatasetEntity[] }[] {
  const found: { name: string; candidates: DatasetEntity[] }[] = [];
  for (const m of text.matchAll(PHRASE)) {
    const raw = m[0].split(/[ -]|\s/).filter((w) => w.length > 0);
    const opener = sentenceInitial(text, m.index ?? 0);
    if (opener && raw.length === 1) continue; // Unverifiable: any sentence starts capitalised.
    // Possessives end a name: "Pip's Brass Lantern" is two names.
    const words = raw.map((w) => wordsOf(w).join(""));
    const ends = raw.map((w) => /['’]s$/.test(w));
    const skippable = (i: number) =>
      isCommon(words[i] as string) || (i === 0 && opener && /(?:ed|ing|ly)$/.test(words[0] ?? ""));
    let pending: number[] = [];
    const flush = () => {
      while (pending.length > 0 && /^[a-z]/.test(raw[pending.at(-1) as number] as string)) {
        pending.pop();
      }
      if (pending.length === 0) return;
      const run = pending.map((i) => raw[i] as string);
      const r = resolveWords(
        idx,
        pending.map((i) => words[i] as string),
      );
      const name = run.join(" ").replace(/['’]s$/, "");
      found.push({ name, candidates: r && "candidates" in r ? r.candidates : [] });
      pending = [];
    };
    let i = 0;
    while (i < words.length) {
      let end = i;
      while (end < words.length - 1 && !ends[end]) end++;
      let matched = 0;
      for (let j = end; j >= i; j--) {
        const r = resolveWords(idx, words.slice(i, j + 1));
        if (r && "entity" in r) {
          matched = j - i + 1;
          break;
        }
      }
      if (matched > 0) {
        flush();
        i += matched;
      } else {
        const joiner = /^[a-z]/.test(raw[i] as string); // "of", "the" inside "Duke of Mossglen"
        if (joiner && pending.length > 0) pending.push(i);
        else if (skippable(i)) flush();
        else pending.push(i);
        i++;
      }
      if (ends[i - 1]) flush();
    }
    flush();
  }
  return found;
}

/** Deterministic, pure lore check of a blueprint and/or claims against the dataset. */
export function checkCanonV2(
  source: DatasetWorld | DatasetIndex,
  input: CanonV2Input,
): CanonV2Report {
  const idx = isIndex(source) ? source : indexDataset(source);
  const report: CanonV2Report = { errors: [], warnings: [] };
  const seen = new Set<string>();
  const add = (
    severity: CanonV2Issue["severity"],
    code: CanonV2Code,
    path: string,
    message: string,
    slugs: string[],
    extra = "",
  ) => {
    const issueId = createHash("sha256")
      .update(`${code}\n${path}\n${slugs.join(",")}\n${extra}`)
      .digest("hex")
      .slice(0, 12);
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
    scope = "blueprint",
  ): DatasetEntity | undefined => {
    if (slug.includes(".")) {
      if (once(`legacy|${scope}|${slug}`)) {
        add(
          "error",
          "legacy-id",
          path,
          `${what} "${slug}" is an old world-pack id; use the dataset slug instead`,
          [slug],
        );
      }
      return undefined;
    }
    const entity = idx.bySlug.get(slug);
    if (!entity && once(`unknown|${scope}|${slug}`)) {
      add("error", "unknown-slug", path, `${what} "${slug}" is not a slug in the dataset`, [slug]);
    }
    return entity;
  };

  const ref = (slug: string, kind: RefKind, path: string): DatasetEntity | undefined => {
    const entity = entityOf(slug, path, kind === "any" ? "reference" : kind);
    const allowed: readonly string[] | undefined = REF_TYPES[kind];
    if (!entity || !allowed || allowed.includes(entity.type)) return entity;
    if (once(`type|${path}|${slug}`)) {
      add(
        "error",
        "wrong-type",
        path,
        `"${slug}" is a ${entity.type}, but ${path} needs a ${allowed.join(" or ")}`,
        [slug],
      );
    }
    return undefined;
  };

  if (input.blueprint) checkBlueprint(input.blueprint);
  input.claims?.forEach((c, i) => {
    checkClaim(c, `claims[${i}]`);
  });
  return report;

  function checkBlueprint(bp: Blueprint) {
    const provenance = (p: Provenance, path: string) => {
      const ids = p.kind === "canon" ? p.facts : p.buildsOn;
      const key = p.kind === "canon" ? "facts" : "buildsOn";
      ids.forEach((id, i) => {
        ref(id, "any", `${path}.provenance.${key}[${i}]`);
      });
    };

    bp.cast.forEach((m, i) => {
      const path = `cast[${i}]`;
      const who = ref(m.characterId, "character", `${path}.characterId`);
      ref(m.placeId, "place", `${path}.placeId`);
      displayName(m.name, who, `${path}.name`);
      provenance(m.provenance, path);
    });
    bp.places.forEach((p, i) => {
      const path = `places[${i}]`;
      const where = ref(p.placeId, "place", `${path}.placeId`);
      displayName(p.name, where, `${path}.name`);
      p.exits.forEach((e, j) => {
        ref(e.to, "place", `${path}.exits[${j}].to`);
      });
      provenance(p.provenance, path);
    });
    bp.objects.forEach((o, i) => {
      const path = `objects[${i}]`;
      const what = ref(o.objectId, "object", `${path}.objectId`);
      ref(o.placeId, "place", `${path}.placeId`);
      displayName(o.name, what, `${path}.name`);
      provenance(o.provenance, path);
    });

    scan(bp.meta.title, "meta.title", "meta.title", true);
    scan(bp.meta.logline, "meta.logline", "meta.logline");
    bp.dialogue.forEach((g, gi) => {
      const root = `dialogue[${gi}]`;
      ref(g.characterId, "character", `${root}.characterId`);
      g.nodes.forEach((n, ni) => {
        const path = `${root}.nodes[${ni}]`;
        n.cites.forEach((id, k) => {
          ref(id, "any", `${path}.cites[${k}]`);
        });
        scan(n.line, `${path}.line`, root);
        n.choices?.forEach((c, k) => {
          scan(c.text, `${path}.choices[${k}].text`, root);
        });
      });
    });

    if (bp.gameType === "mystery") {
      ref(bp.mystery.culprit, "character", "mystery.culprit");
      scan(bp.mystery.motive, "mystery.motive", "mystery.motive");
      bp.mystery.clues.forEach((c, i) => {
        const path = `mystery.clues[${i}]`;
        scan(c.text, `${path}.text`, path);
        if (c.foundAt.objectId !== undefined) {
          ref(c.foundAt.objectId, "object", `${path}.foundAt.objectId`);
        }
        if (c.foundAt.characterId !== undefined) {
          ref(c.foundAt.characterId, "character", `${path}.foundAt.characterId`);
        }
        ref(c.implies, "any", `${path}.implies`);
        provenance(c.provenance, path);
      });
    } else {
      scan(bp.explore.goal, "explore.goal", "explore.goal");
      bp.explore.collectibles.forEach((id, i) => {
        ref(id, "any", `explore.collectibles[${i}]`);
      });
      bp.explore.hazards.forEach((h, i) => {
        const path = `explore.hazards[${i}]`;
        ref(h.ruleId, "any", `${path}.ruleId`);
        if (h.characterId !== undefined) ref(h.characterId, "character", `${path}.characterId`);
      });
    }
  }

  /** A display name must name the entity its slug points at; unknown names fall back to the scan. */
  function displayName(name: string | undefined, target: DatasetEntity | undefined, path: string) {
    if (name === undefined || name.trim() === "") return;
    const r = resolveName(idx, name);
    if (!r) return scan(name, path, path);
    if (!target) return;
    const named = "entity" in r ? [r.entity] : r.candidates;
    if (named.some((e) => e.slug === target.slug)) return;
    const first = named[0] as DatasetEntity;
    add(
      "error",
      "name-mismatch",
      path,
      `"${name}" is the name of ${first.slug}, not of ${target.slug}`,
      [target.slug, first.slug],
      name,
    );
  }

  function scan(text: string, path: string, root: string, title = false) {
    const report1 = (
      code: "out-of-world" | "unknown-name",
      name: string,
      message: string,
      slugs: string[],
    ) => {
      if (!once(`${code}|${plain(name)}|${root}`)) return;
      add(code === "out-of-world" ? "error" : "warning", code, path, message, slugs, name);
    };
    const covered: string[] = [];
    for (const name of OUT_OF_WORLD) {
      if (!new RegExp(String.raw`\b${name}\b`).test(text)) continue;
      if (covered.some((c) => c.includes(plain(name)))) continue; // part of a longer name
      covered.push(plain(name));
      const r = resolveName(idx, name);
      if (r && "entity" in r) continue;
      report1(
        "out-of-world",
        name,
        `"${name}" belongs to another story and is not in this world's dataset`,
        [],
      );
    }
    if (title && isTitleCase(text)) return; // Every word is capitalised, so none is evidence.
    for (const { name, candidates } of unresolvedNames(idx, text)) {
      const p = plain(name);
      if (covered.some((c) => p.includes(c) || c.includes(p))) continue;
      const slugs = candidates.map((e) => e.slug).sort();
      report1(
        "unknown-name",
        name,
        slugs.length > 0
          ? `"${name}" is ambiguous: it could be ${slugs.join(", ")}; use the full name`
          : `"${name}" names nothing in the dataset (no character, place, object or event matches)`,
        slugs,
      );
    }
  }

  function checkClaim(c: CanonClaim, path: string) {
    const at = c.lineId === undefined ? "" : ` (line ${c.lineId})`;
    const said = `${c.subject} ${c.relation} ${c.object}`;
    const subject = entityOf(c.subject, path, "claim subject", path);
    const object = entityOf(c.object, path, "claim object", path);
    if (!subject || !object) return;
    const policy = policyOf(c.relation);
    if (!policy && !idx.relationTypes.has(c.relation)) {
      add(
        "warning",
        "unknown-relation",
        path,
        `claim "${said}"${at} uses the relation "${c.relation}", which the dataset never uses`,
        [c.subject, c.object],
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
      const owners = (idx.in.get(c.object) ?? [])
        .filter((r) => r.type === c.relation && r.fromSlug !== c.subject)
        .map((r) => r.fromSlug);
      if (owners.length > 0) {
        const sorted = [...new Set(owners)].sort();
        return contradict(`it says ${sorted.join(", ")} ${c.relation} ${c.object}`, sorted);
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
