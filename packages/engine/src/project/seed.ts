/**
 * Template seeding (WO12.T24, Phase W+T §1.41, A1): when a brief is approved, the engine writes the starter game
 * through two `files.engine` actions — `reason: "template"` (`templates/shared` + `templates/<engine>` → `src/**`,
 * the kit runtime + the engine's adapter → `src/ce/**`) and `reason: "world"` (`src/ce/world-data.ts`, rendered by
 * `renderWorldModule`). Blobs are put (fsynced) before the actions are answered; the caller journals them.
 *
 * - **Once.** The starter is seeded only into a new game whose `src/**` holds nothing (no live file, no tombstone): never
 *   after a `project.import` (a remix keeps the parent's bot code) and never on a brief re-approval. The reducer (B1b)
 *   enforces the same: a `template` write may only create, never overwrite a live file or delete, and in a remix may
 *   touch only `src/ce/**`.
 * - **Remix.** The import never copies `src/ce/**`, so the kit runtime (at the current kit version) and the world
 *   module are re-seeded on their own: kit files only, never the starter.
 * - **Paths.** `refusePath` runs on every path against the committed files ∪ the batch; a refusal throws (the kit is
 *   verified, so a bad template path is an engine bug, never something to write around).
 */
import {
  type EngineId,
  foldedIndex,
  foldKey,
  type GameJson,
  type ProjectPath,
  refusePath,
} from "@ce/contracts";
import type { KitSource } from "../build/kit";
import { renderWorldModule, WORLD_MODULE_PATH, type WorldModuleInput } from "../build/world-module";
import { MAX_WRITES } from "../burrow/files";
import type { Workbench } from "../burrow/types";
import type { BlobStore } from "./blob-store";
import { type EngineFilesAction, engineFiles } from "./engine-files";

export class SeedPathError extends Error {
  constructor(
    readonly path: string,
    readonly code: string,
  ) {
    super(`seed: refused "${path}" (${code})`);
    this.name = "SeedPathError";
  }
}

export interface SeedInput {
  wb: Pick<Workbench, "files" | "importedFrom">;
  game: Pick<GameJson, "engine">;
  kit: Pick<KitSource, "ceFiles" | "templateFiles">;
  /** The featured entities ∪ the Archivist's picks, in priority order (`worldModuleInput`). */
  world: WorldModuleInput;
  blobs: Pick<BlobStore, "put">;
}

/** What the seed decided, for logs and tests. */
export interface SeedPlan {
  starter: boolean;
  kit: boolean;
  world: boolean;
}

const WORLD_KEY = foldKey(WORLD_MODULE_PATH);

/** Which parts are missing from `wb`, by its records (tombstones count as present: a bot deleted them). */
export function seedPlan(wb: SeedInput["wb"]): SeedPlan {
  const keys = Object.keys(wb.files ?? {});
  const inSrc = keys.filter((k) => k.startsWith("src/"));
  return {
    starter: wb.importedFrom === undefined && inSrc.length === 0,
    kit: !inSrc.some((k) => k.startsWith("src/ce/") && k !== WORLD_KEY),
    world: !keys.includes(WORLD_KEY),
  };
}

const enc = new TextEncoder();

/** `refusePath` on each path, against the committed files and the whole batch (folded). Throws on the first refusal. */
function checkPaths(
  wb: SeedInput["wb"],
  files: readonly { path: ProjectPath; bytes: Uint8Array }[],
): void {
  const committed = Object.values(wb.files ?? {})
    .filter((f) => !f.deleted)
    .map((f) => f.path);
  const index = foldedIndex([...committed, ...files.map((f) => f.path)]);
  const seen = new Set<string>();
  for (const f of files) {
    const k = foldKey(f.path);
    if (seen.has(k)) throw new SeedPathError(f.path, "folded-duplicate");
    seen.add(k);
    const r = refusePath(f.path, index);
    if (r) throw new SeedPathError(f.path, r.code);
  }
}

/** The kit's starter (`src/**`) and runtime (`src/ce/**`) for `engine`; the world module is the engine's own. */
function templateFiles(i: SeedInput, plan: SeedPlan): { path: ProjectPath; bytes: Uint8Array }[] {
  const out = new Map<string, { path: ProjectPath; bytes: Uint8Array }>();
  const add = (path: string, bytes: Uint8Array) => {
    const k = foldKey(path);
    if (out.has(k)) throw new SeedPathError(path, "folded-duplicate");
    out.set(k, { path, bytes });
  };
  if (plan.starter) {
    for (const [p, b] of i.kit.templateFiles(i.game.engine as EngineId)) {
      if (foldKey(p).startsWith("src/ce/")) throw new SeedPathError(p, "template-in-src-ce");
      add(p, b);
    }
  }
  if (plan.kit) {
    for (const [p, b] of i.kit.ceFiles(i.game.engine as EngineId)) {
      if (foldKey(p) !== WORLD_KEY) add(p, b);
    }
  }
  return [...out.values()].sort((a, b) => (foldKey(a.path) < foldKey(b.path) ? -1 : 1));
}

/**
 * The `files.engine` actions that seed `wb` — `[]` when nothing is missing (a re-approval). Order: the template
 * action(s) (≤ 200 files each), then the world action. Puts every blob first.
 */
export async function seedActions(i: SeedInput): Promise<EngineFilesAction[]> {
  const plan = seedPlan(i.wb);
  const template = templateFiles(i, plan);
  const world = plan.world
    ? [{ path: WORLD_MODULE_PATH, bytes: enc.encode(renderWorldModule(i.world).text) }]
    : [];
  checkPaths(i.wb, [...template, ...world]);
  const out: EngineFilesAction[] = [];
  for (let at = 0; at < template.length; at += MAX_WRITES) {
    out.push(await engineFiles(i.blobs, "template", template.slice(at, at + MAX_WRITES)));
  }
  if (world.length > 0) out.push(await engineFiles(i.blobs, "world", world));
  return out;
}
