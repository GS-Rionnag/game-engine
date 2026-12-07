/**
 * The on-disk layout of one game (WO12.W5, Phase W §1.12): `<gamesRoot>/<worldId>/<gameId>/{journal.jsonl, blobs/,
 * dist/<distKey>/, head.json, tmp/}`, the game id scheme, and `head.json`, an atomic cache for the shelf. The journal
 * fold wins any disagreement with the head, so a missing or unreadable head is simply absent.
 *
 * **Caller contract (Phase R / WT).** One opener per game (one `BlobStore` instance, W4). Per project, serialise
 * `collectGarbage`, `syncDerivedFiles` and `writeHead` with the engine loop: none of them may overlap another, and GC
 * runs only while no order is running.
 */
import { join } from "node:path";
import { FileEntry, GameId, ProjectPath, ProjectRef } from "@ce/contracts";
import { z } from "zod";
import type { FileRecord } from "../burrow/types";
import { retrying } from "./blob-store";
import { type FsDeps, nodeFs } from "./fs-deps";

export interface ProjectDirs {
  root: string;
  journal: string;
  blobs: string;
  dist: string;
  head: string;
  tmp: string;
}

/** The game's paths. Throws on a ref that is not a valid world/game id pair (ids are path segments). */
export function projectDirs(gamesRoot: string, ref: ProjectRef): ProjectDirs {
  const r = ProjectRef.parse(ref);
  const root = join(gamesRoot, r.worldId, r.gameId);
  return {
    root,
    journal: join(root, "journal.jsonl"),
    blobs: join(root, "blobs"),
    dist: join(root, "dist"),
    head: join(root, "head.json"),
    tmp: join(root, "tmp"),
  };
}

const SLUG_CHARS = 40;
const RAND = /^[0-9a-z]{6}$/;

/** `title` as a slug of at most 40 characters: lowercase ASCII letters, digits and single hyphens; "game" if empty. */
export function slugTitle(title: string): string {
  const slug = title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, SLUG_CHARS)
    .replace(/-+$/, "");
  return slug === "" ? "game" : slug;
}

/** A fresh 6-character base36 suffix. */
export function randomSuffix(): string {
  const n = crypto.getRandomValues(new Uint32Array(1))[0] ?? 0;
  return (n % 36 ** 6).toString(36).padStart(6, "0");
}

/** `<slug(title) ≤ 40>-<yyyymmdd>-<6 base36>` (UTC date). `rand` must answer 6 base36 characters. */
export function newGameId(title: string, now: Date, rand: () => string = randomSuffix): GameId {
  const r = rand();
  if (!RAND.test(r)) throw new Error("a game id suffix is 6 base36 characters");
  const ymd = now.toISOString().slice(0, 10).replaceAll("-", "");
  return GameId.parse(`${slugTitle(title)}-${ymd}-${r}`);
}

// ── head.json ───────────────────────────────────────────────────────────────────────────────────

/** The shelf's cache of the journal fold: last seq, `wb.version` and the file index (tombstones included). */
export interface ProjectHead {
  seq: number;
  version: number;
  files: FileRecord[];
}

const HeadSchema = z.strictObject({
  schema: z.literal(1),
  seq: z.int().min(0),
  version: z.int().min(0),
  files: z.array(z.strictObject({ ...FileEntry.shape, path: ProjectPath })),
});

/**
 * Writes `head.json` atomically: a temp file in `tmp/`, fsynced, renamed over the head (EBUSY/EPERM/EACCES retried
 * 3×, §1.13; still failing, the temp file is removed and the error thrown). Not safe to run concurrently.
 */
export async function writeHead(
  dirs: ProjectDirs,
  head: ProjectHead,
  fs: FsDeps = nodeFs,
): Promise<void> {
  const bytes = new TextEncoder().encode(`${JSON.stringify({ schema: 1, ...head })}\n`);
  await fs.mkdir(dirs.tmp);
  const tmp = join(dirs.tmp, `head-${randomSuffix()}.json`);
  const h = await fs.open(tmp, "wx");
  try {
    await h.writeFile(bytes);
    await h.sync();
  } finally {
    await h.close();
  }
  try {
    await retrying(() => fs.rename(tmp, dirs.head));
  } catch (e) {
    await fs.unlink(tmp).catch(() => {});
    throw e;
  }
}

/** The cached head, or null when it is missing or does not parse (the journal is the truth). */
export async function readHead(
  dirs: ProjectDirs,
  fs: FsDeps = nodeFs,
): Promise<ProjectHead | null> {
  try {
    const h = await fs.open(dirs.head, "r");
    let raw: Uint8Array;
    try {
      raw = await h.readFile();
    } finally {
      await h.close();
    }
    const parsed = HeadSchema.safeParse(JSON.parse(new TextDecoder().decode(raw)));
    if (!parsed.success) return null;
    const { seq, version, files } = parsed.data;
    return { seq, version, files: files as FileRecord[] };
  } catch {
    return null;
  }
}
