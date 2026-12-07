/**
 * A game's project folder over its life (WO12.W5, Phase W §1.12, §1.19, §1.20): create (exclusive) or open, verify the
 * blobs a file index names before replay, and garbage-collect blobs and dists.
 *
 * - **Open** removes a stale `tmp/` (a torn head write) and makes the folders. A blob store's own torn temp files are
 *   `.tmp-*` in its shard folders; its `gc` removes those (W4).
 * - **Verify** never guesses: a missing or corrupt blob is reported, and the caller stops with `project-corrupt`.
 * - **GC** runs only while no order is running (W4: the window between a `put` returning and the journal record that
 *   names its hash is unprotected). Live blobs = every hash any journal record names (Peek diffs read old ones) plus
 *   captured-text blobs; kept dists = those `wb.build`/`proof`/`fuzz` reference, the newest 2 test dists and a
 *   finished game's play dist, always (it may be unbuildable after a kit update, §1.41).
 */
import { dirname } from "node:path";
import type { BuildResult, ProjectRef, Sha256 } from "@ce/contracts";
import { isTerminal } from "../burrow/order-machine";
import type { Workbench } from "../burrow/types";
import { type BlobStore, openBlobStore, pruneChildren } from "./blob-store";
import { type FsDeps, nodeFs } from "./fs-deps";
import { newGameId, type ProjectDirs, projectDirs } from "./layout";

export type ProjectErrorCode = "exists" | "not-found" | "orders-running";

export class ProjectError extends Error {
  constructor(
    readonly code: ProjectErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ProjectError";
  }
}

export interface OpenedProject {
  dirs: ProjectDirs;
  /** The game's one blob store (W4: one per game folder). */
  blobs: BlobStore;
}

const errCode = (e: unknown): string | undefined =>
  typeof e === "object" && e !== null ? (e as { code?: string }).code : undefined;

/** Creates (exclusive `mkdir`; `exists` if taken) or opens (`not-found` if absent) a game's folder. */
export async function openProject(
  gamesRoot: string,
  ref: ProjectRef,
  mode: "create" | "open",
  fs: FsDeps = nodeFs,
): Promise<OpenedProject> {
  const dirs = projectDirs(gamesRoot, ref);
  if (mode === "create") {
    await fs.mkdir(dirname(dirs.root));
    try {
      await fs.mkdirOne(dirs.root);
    } catch (e) {
      if (errCode(e) === "EEXIST") throw new ProjectError("exists", "That game already exists");
      throw e;
    }
  } else {
    try {
      if ((await fs.stat(dirs.root)).isFile()) throw new ProjectError("not-found", "Not a game");
    } catch (e) {
      if (errCode(e) === "ENOENT") throw new ProjectError("not-found", "No such game");
      throw e;
    }
    await fs.rm(dirs.tmp);
  }
  await fs.mkdir(dirs.blobs);
  await fs.mkdir(dirs.dist);
  await fs.mkdir(dirs.tmp);
  return { dirs, blobs: openBlobStore(dirs.blobs, fs) };
}

/** A new game in `worldId`: a fresh id (retried on the rare clash), its folder created exclusively. */
export async function createGame(
  gamesRoot: string,
  worldId: ProjectRef["worldId"],
  title: string,
  now: Date,
  fs: FsDeps = nodeFs,
  rand?: () => string,
): Promise<OpenedProject & { ref: ProjectRef }> {
  for (let attempt = 0; ; attempt++) {
    const ref = { worldId, gameId: newGameId(title, now, rand) };
    try {
      return { ref, ...(await openProject(gamesRoot, ref, "create", fs)) };
    } catch (e) {
      if (!(e instanceof ProjectError) || e.code !== "exists" || attempt >= 4) throw e;
    }
  }
}

/** The hashes of live files (tombstones skipped) that are missing or corrupt; empty when the project is whole. */
export async function verifyProjectFiles(
  files: Iterable<{ hash: Sha256; deleted?: true }>,
  b: Pick<BlobStore, "verify">,
): Promise<Sha256[]> {
  const live: Sha256[] = [];
  for (const f of files) if (f.deleted !== true) live.push(f.hash);
  return b.verify(live);
}

const HASH = /^[0-9a-f]{64}$/;

/**
 * Every sha256-shaped string any of `values` holds, at any depth (journal records, captured-text hashes). Collecting
 * a dist or project key too only keeps a blob that happens to share it, which is harmless.
 */
export function namedHashes(values: Iterable<unknown>): Set<Sha256> {
  const out = new Set<Sha256>();
  const stack: unknown[] = [...values];
  while (stack.length > 0) {
    const v = stack.pop();
    if (typeof v === "string") {
      if (HASH.test(v)) out.add(v);
    } else if (typeof v === "object" && v !== null) {
      stack.push(...Object.values(v));
    }
  }
  return out;
}

/**
 * The dists GC keeps: those `wb.build`, `wb.proof` and `wb.fuzz` name, the newest 2 test dists in `history` (build
 * results in journal order) and, for a finished game, its play dist.
 */
export function distsToKeep(
  wb: Pick<Workbench, "build" | "proof" | "fuzz" | "status">,
  history: readonly BuildResult[],
): Set<Sha256> {
  const keep = new Set<Sha256>();
  const add = (k: Sha256 | undefined) => {
    if (k !== undefined) keep.add(k);
  };
  add(wb.build?.test?.dist?.key);
  add(wb.build?.play?.dist?.key);
  add(wb.proof?.key);
  add(wb.fuzz?.key);
  const tests = history.flatMap((r) => (r.mode === "test" && r.dist ? [r.dist.key] : []));
  for (const k of [...new Set(tests.reverse())].slice(0, 2)) keep.add(k);
  if (wb.status === "finished") {
    add(history.findLast((r) => r.mode === "play" && r.dist !== undefined)?.dist?.key);
  }
  return keep;
}

/**
 * Deletes blobs outside `live` and dists outside `keepDists`. Refuses (`orders-running`) while any order is live.
 * Answers how many blobs and dists it removed.
 */
export async function collectGarbage(o: {
  project: OpenedProject;
  wb: Pick<Workbench, "orders">;
  live: ReadonlySet<Sha256>;
  keepDists: ReadonlySet<Sha256>;
  fs?: FsDeps;
}): Promise<{ blobs: number; dists: number }> {
  if (Object.values(o.wb.orders).some((x) => !isTerminal(x.state))) {
    throw new ProjectError("orders-running", "Garbage collection waits until no order is running");
  }
  const blobs = await o.project.blobs.gc(o.live);
  const dists = await pruneChildren(o.project.dirs.dist, o.keepDists, o.fs ?? nodeFs);
  return { blobs, dists };
}
