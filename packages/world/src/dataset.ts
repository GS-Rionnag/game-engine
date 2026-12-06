import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { DatasetEntity, DatasetRelationship, type DatasetWorld } from "@ce/contracts";

export type DatasetIssue =
  | {
      kind: "dangling-relationship";
      fromSlug: string;
      toSlug: string;
      type: string;
      missing: string[];
    }
  | { kind: "duplicate-slug"; slug: string };

export type LoadedDataset = { world: DatasetWorld; issues: DatasetIssue[] };

const ONE = { world: "world.json", narrative: "narrative.json" } as const;
const MANY = {
  factions: "factions.json",
  locations: "locations.json",
  landmarks: "landmarks.json",
  characters: "characters.json",
  objects: "objects.json",
  events: "events.json",
} as const;
const RELATIONSHIPS = "relationships.json";

async function readJson(dir: string, file: string): Promise<unknown> {
  const path = join(dir, "data", file);
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    throw new Error(`dataset file ${path}: ${(error as Error).message}`, { cause: error });
  }
}

type Parser<T> = {
  safeParse(
    v: unknown,
  ):
    | { success: true; data: T }
    | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } };
};

function parseAt<T>(schema: Parser<T>, raw: unknown, dir: string, file: string, at: string): T {
  const parsed = schema.safeParse(raw);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  const where = [at, ...(issue?.path ?? []).map(String)].filter(Boolean).join(".");
  throw new Error(`dataset file ${join(dir, "data", file)}: ${where}: ${issue?.message}`);
}

function parseList<T>(schema: Parser<T>, raw: unknown, dir: string, file: string): T[] {
  if (!Array.isArray(raw)) {
    throw new Error(`dataset file ${join(dir, "data", file)}: expected an array`);
  }
  return raw.map((item, i) => parseAt(schema, item, dir, file, String(i)));
}

function findDatasetIssues(world: DatasetWorld): DatasetIssue[] {
  const issues: DatasetIssue[] = [];
  const seen = new Set<string>();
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
    if (seen.has(e.slug)) issues.push({ kind: "duplicate-slug", slug: e.slug });
    seen.add(e.slug);
  }
  for (const r of world.relationships) {
    const missing = [r.fromSlug, r.toSlug].filter((s) => !seen.has(s));
    if (missing.length > 0) {
      issues.push({
        kind: "dangling-relationship",
        fromSlug: r.fromSlug,
        toSlug: r.toSlug,
        type: r.type,
        missing,
      });
    }
  }
  return issues;
}

/**
 * Reads `<dir>/data/*.json`. Throws only on a missing file or invalid JSON/schema (message names
 * the file and path); data problems such as dangling slugs come back as `issues`.
 */
export async function loadDataset(dir: string): Promise<LoadedDataset> {
  const one = {} as Record<keyof typeof ONE, DatasetEntity>;
  for (const [key, file] of Object.entries(ONE)) {
    one[key as keyof typeof ONE] = parseAt(DatasetEntity, await readJson(dir, file), dir, file, "");
  }
  const many = {} as Record<keyof typeof MANY, DatasetEntity[]>;
  for (const [key, file] of Object.entries(MANY)) {
    many[key as keyof typeof MANY] = parseList(DatasetEntity, await readJson(dir, file), dir, file);
  }
  const relationships = parseList(
    DatasetRelationship,
    await readJson(dir, RELATIONSHIPS),
    dir,
    RELATIONSHIPS,
  );
  const world: DatasetWorld = { ...one, ...many, relationships };
  return { world, issues: findDatasetIssues(world) };
}
