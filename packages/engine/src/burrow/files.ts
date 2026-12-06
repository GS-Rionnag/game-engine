/**
 * The Burrow file store (WO12.B1a, Phase N §2.2): the per-order overlay, read entries, read-set staleness, the commit
 * check for `order.complete`, engine writes (`files.engine`) and `projectView`. Pure: no I/O, no `node:*`; blobs are
 * referenced by hash; inputs are never mutated; refusals are values with reason codes, never throws.
 *
 * The committed table is `Workbench.files`: `foldKey(path)` → record, a deletion kept as a tombstone. Every commit bumps
 * the version once and stamps it on each file it writes; engine writes bump it the same way.
 */
import {
  ENGINE_OWNED,
  FILE_LIMITS,
  FILE_RULES,
  type FileAuthor,
  type FileEntry,
  foldKey,
  globCovers,
  type PathGlob,
  PathGlob as PathGlobSchema,
  type PathRefusalCode,
  PROJECT_ROOTS,
  ProjectPath,
  READ_ONLY_FOR_BOTS,
  ROLE_WRITE_ROOTS,
  refusePath,
  type Sha256,
} from "@ce/contracts";
import type { FileBlob, FileRecord, FileWrite, ReadEntry } from "./types";

/** At most this many staged changes per order (`order.complete.writes`). */
export const MAX_WRITES = 200;
/** At most this many read entries per order (`order.complete.reads`). */
export const MAX_READ_ENTRIES = 2000;
/** `order.rerun.stalePaths` carries at most this many paths. */
export const MAX_STALE_PATHS = 20;

/** Extensions stored as binary (limit `binaryBytes`); every other allowed extension is text (`textBytes`). */
const BINARY_EXTENSIONS: ReadonlySet<string> = new Set([
  ".png",
  ".webp",
  ".jpg",
  ".jpeg",
  ".glb",
  ".woff2",
  ".wav",
  ".mp3",
  ".ogg",
]);
/** Roots whose files count toward `assetFilesPerOrder`. */
const ASSET_ROOTS: ReadonlySet<string> = new Set(["assets", "sounds"]);

/** `Workbench.files`: `foldKey(path)` → the committed file or its tombstone. @public */
export type FileTable = Readonly<Record<string, FileRecord>>;

/** Why the store refused a stage, a read or a commit. @public */
export type FileRefusalCode =
  | PathRefusalCode
  | "read-only"
  | "outside-role"
  | "not-leased"
  | "folded-duplicate"
  | "not-found"
  | "invalid-size"
  | "too-large"
  | "project-full"
  | "too-many-files"
  | "too-many-writes"
  | "too-many-assets"
  | "read-set-full"
  | "stale";

/** A refusal: `stale` carries the moved paths (≤ 20) for `order.rerun`; the others name the path at fault, if one. @public */
export type FileRefusal =
  | { code: "stale"; message: string; stalePaths: string[] }
  | { code: Exclude<FileRefusalCode, "stale">; message: string; path?: string };

// ── the overlay ─────────────────────────────────────────────────────────────────────────────────

/**
 * One order's run, in memory: its staged changes (folded path → the latest change; puts reference blobs already on
 * disk) and its read set. Discarded whole when the run fails, is killed or stalls. @public
 */
export interface Overlay {
  /** The order's author tag on its committed files. */
  readonly by: FileAuthor;
  readonly staged: Readonly<Record<string, FileWrite>>;
  readonly reads: readonly ReadEntry[];
}

/** What a read sees: the committed entry, or the order's own staged one (`staged: true`). @public */
export interface FileView {
  path: string;
  entry: FileEntry;
  staged: boolean;
}

/** @public */
export type OverlayResult = { ok: true; overlay: Overlay } | { ok: false; refusal: FileRefusal };

export function emptyOverlay(by: FileAuthor): Overlay {
  return { by, staged: {}, reads: [] };
}

const isDelete = (w: FileWrite): w is { path: string; deleted: true } => "deleted" in w;

function live(files: FileTable, key: string): FileRecord | undefined {
  const r = files[key];
  return r && !r.deleted ? r : undefined;
}

/**
 * Stage one change. A put replaces any earlier change to the same folded path; deleting a file the order staged but
 * that was never committed just drops it. Path policy is the caller's (Phase W's `checkBotWrite` at stage time, the
 * commit check at `order.complete`); this only guards the write cap (puts and deletes alike) and deleting nothing.
 */
export function stage(files: FileTable, overlay: Overlay, w: FileWrite): OverlayResult {
  const key = foldKey(w.path);
  const staged = { ...overlay.staged };
  const had = key in staged;
  if (isDelete(w)) {
    const committed = live(files, key);
    if (!committed && !(had && !isDelete(staged[key] as FileWrite))) {
      return refuse("not-found", `"${w.path}" does not exist`, w.path);
    }
    if (committed && !had && Object.keys(staged).length >= MAX_WRITES) {
      return refuse("too-many-writes", `An order may change at most ${MAX_WRITES} files`, w.path);
    }
    if (committed) staged[key] = { path: committed.path, deleted: true };
    else delete staged[key];
  } else {
    if (!had && Object.keys(staged).length >= MAX_WRITES) {
      return refuse("too-many-writes", `An order may change at most ${MAX_WRITES} files`, w.path);
    }
    staged[key] = { path: w.path, hash: w.hash, bytes: w.bytes };
  }
  return { ok: true, overlay: { ...overlay, staged } };
}

/** The overlay's changes as the `order.complete.writes` payload, sorted by folded path. */
export function overlayWrites(overlay: Overlay): FileWrite[] {
  return Object.keys(overlay.staged)
    .sort()
    .map((k) => overlay.staged[k] as FileWrite);
}

/** Drop a run's overlay. Its staged blobs are now unreferenced (collected at build end). */
export function discardOverlay(overlay: Overlay): { overlay: Overlay; orphanHashes: Sha256[] } {
  const orphanHashes = overlayWrites(overlay).flatMap((w) => (isDelete(w) ? [] : [w.hash]));
  return { overlay: emptyOverlay(overlay.by), orphanHashes };
}

// ── reads ───────────────────────────────────────────────────────────────────────────────────────

/** The file at `path` as the order sees it: its own staged change first, then the committed file. Records nothing. */
export function viewFile(files: FileTable, overlay: Overlay, path: string): FileView | null {
  const key = foldKey(path);
  const own = overlay.staged[key];
  if (own) return isDelete(own) ? null : stagedView(files, overlay, key, own);
  const r = live(files, key);
  return r ? committedView(r) : null;
}

function committedView({ path, ...entry }: FileRecord): FileView {
  return { path, entry, staged: false };
}

function stagedView(files: FileTable, overlay: Overlay, key: string, w: FileBlob): FileView {
  const version = live(files, key)?.version ?? 0;
  return {
    path: w.path,
    entry: { hash: w.hash, bytes: w.bytes, version, by: overlay.by },
    staged: true,
  };
}

/** The committed version a file read sees: 0 when missing or deleted. */
function liveVersion(files: FileTable, path: string): number {
  return live(files, foldKey(path))?.version ?? 0;
}

/** The tree entry `fs.list`/`fs.search` record for `glob` on committed files: tombstones count toward `maxVersion`. */
export function treeEntry(files: FileTable, glob: PathGlob): ReadEntry {
  const g = parseGlob(glob);
  let maxVersion = 0;
  let count = 0;
  for (const r of Object.values(files)) {
    if (!g || !matches(g, foldKey(r.path))) continue;
    maxVersion = Math.max(maxVersion, r.version);
    if (!r.deleted) count++;
  }
  return { kind: "tree", glob, maxVersion, count };
}

const readKey = (e: ReadEntry): string =>
  e.kind === "file" ? `f:${foldKey(e.path)}` : `t:${foldKey(e.glob)}`;

/** Add a read entry. The first entry for a path (or glob) wins: that is what the bot reasoned from. */
export function recordRead(overlay: Overlay, e: ReadEntry): OverlayResult {
  const key = readKey(e);
  if (overlay.reads.some((r) => readKey(r) === key)) return { ok: true, overlay };
  if (overlay.reads.length >= MAX_READ_ENTRIES) {
    return refuse(
      "read-set-full",
      `An order may read at most ${MAX_READ_ENTRIES} files or folders`,
    );
  }
  return { ok: true, overlay: { ...overlay, reads: [...overlay.reads, e] } };
}

/** @public */
export type ReadResult =
  | { ok: true; file: FileView | null; overlay: Overlay }
  | { ok: false; refusal: FileRefusal };

/** `fs.read`: the file (or null), recording `{ file, path, version }` (0 = missing) unless it is the order's own. */
export function readFile(files: FileTable, overlay: Overlay, path: string): ReadResult {
  const file = viewFile(files, overlay, path);
  if (foldKey(path) in overlay.staged) return { ok: true, file, overlay };
  const r = recordRead(overlay, { kind: "file", path, version: liveVersion(files, path) });
  return r.ok ? { ok: true, file, overlay: r.overlay } : r;
}

/** @public */
export type ListResult =
  | { ok: true; files: FileView[]; overlay: Overlay }
  | { ok: false; refusal: FileRefusal };

/** Globs covering the whole project, one per root (what `fs.list` with no folder records). */
const PROJECT_GLOBS: readonly PathGlob[] = PROJECT_ROOTS.map((r) =>
  r.includes(".") ? r : `${r}/**`,
);

/**
 * `fs.list` / `fs.search`: the live files under `glob` (null = the whole project) as the order sees them, sorted by
 * folded path, recording one tree entry per glob on committed files.
 */
export function listTree(files: FileTable, overlay: Overlay, glob: PathGlob | null): ListResult {
  const globs = glob === null ? PROJECT_GLOBS : [glob];
  let o = overlay;
  for (const g of globs) {
    const r = recordRead(o, treeEntry(files, g));
    if (!r.ok) return r;
    o = r.overlay;
  }
  const keys = new Set([...Object.keys(files), ...Object.keys(overlay.staged)]);
  const out: FileView[] = [];
  for (const key of [...keys].sort()) {
    const v = viewFile(files, overlay, key);
    if (v && globs.some((g) => covers(g, v.path))) out.push(v);
  }
  return { ok: true, files: out, overlay: o };
}

/** Folded key → spelling of every live file the order sees (committed ∪ staged, minus staged deletes). */
export function existingFolded(files: FileTable, overlay?: Overlay): Map<string, string> {
  const index = new Map<string, string>();
  for (const [k, r] of Object.entries(files)) if (!r.deleted) index.set(k, r.path);
  for (const [k, w] of Object.entries(overlay?.staged ?? {})) {
    if (isDelete(w)) index.delete(k);
    else index.set(k, w.path);
  }
  return index;
}

/** Live file count and bytes as the order sees them (for the limits at stage time). */
export function liveTotals(files: FileTable, overlay?: Overlay): { files: number; bytes: number } {
  let count = 0;
  let bytes = 0;
  for (const [k, r] of Object.entries(files)) {
    if (r.deleted || (overlay && k in overlay.staged)) continue;
    count++;
    bytes += r.bytes;
  }
  for (const w of Object.values(overlay?.staged ?? {})) {
    if (isDelete(w)) continue;
    count++;
    bytes += w.bytes;
  }
  return { files: count, bytes };
}

// ── staleness ───────────────────────────────────────────────────────────────────────────────────

/**
 * The read entries that moved since they were recorded, as paths (deduped, in read order): a file whose live version
 * changed (0 = missing), or every file under a tree whose version now exceeds its `maxVersion` (tombstones included).
 * Each glob is parsed once and each path folded once (it runs at every commit and again on replay).
 */
export function staleReads(files: FileTable, reads: readonly ReadEntry[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (p: string) => {
    const k = foldKey(p);
    if (!seen.has(k)) {
      seen.add(k);
      out.push(p);
    }
  };
  let records: { key: string; r: FileRecord }[] | undefined;
  for (const e of reads) {
    if (e.kind === "file") {
      if (liveVersion(files, e.path) !== e.version) add(e.path);
      continue;
    }
    const g = parseGlob(e.glob);
    if (!g) continue;
    records ??= Object.values(files)
      .map((r) => ({ key: foldKey(r.path), r }))
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    for (const { key, r } of records) {
      if (r.version > e.maxVersion && matches(g, key)) add(r.path);
    }
  }
  return out;
}

// ── commits ─────────────────────────────────────────────────────────────────────────────────────

/** One committed change, for `file.written` / `file.deleted`. @public */
export interface FileChange {
  path: string;
  entry: FileEntry;
  /** No live file was there before. */
  created: boolean;
}

/** @public */
export type CommitResult =
  | { ok: true; files: FileTable; version: number; changes: FileChange[] }
  | { ok: false; refusal: FileRefusal };

/** @public */
export interface CommitInput {
  /** `Workbench.files` (absent → `{}`). */
  files: FileTable;
  /** `Workbench.version` before the commit. */
  version: number;
  writes: readonly FileWrite[];
  reads: readonly ReadEntry[];
  /** The order's leased globs. */
  leases: readonly PathGlob[];
  /** The order id. */
  by: FileAuthor;
}

/**
 * The `order.complete` check and apply, all or nothing. In order: the write and read caps; per write a valid path, no
 * two writes folding to one key, not READ_ONLY_FOR_BOTS (which covers ENGINE_OWNED), inside a lease; then the read set
 * (stale → `stalePaths` ≤ 20, for `order.rerun`); then `refusePath` against live files plus the commit's earlier puts,
 * deletes of live files only, and the limits (per file, project bytes, file count, asset files per order).
 */
export function checkCommit(input: CommitInput): CommitResult {
  const { files, writes, reads, leases } = input;
  if (reads.length > MAX_READ_ENTRIES) {
    return refuse(
      "read-set-full",
      `An order may read at most ${MAX_READ_ENTRIES} files or folders`,
    );
  }
  const shape = checkShape(writes);
  if (shape) return { ok: false, refusal: shape };
  for (const w of writes) {
    if (READ_ONLY_FOR_BOTS.some((g) => covers(g, w.path))) {
      return refuse("read-only", `Bots may not change "${w.path}"`, w.path);
    }
    if (!leases.some((g) => covers(g, w.path))) {
      return refuse("not-leased", `"${w.path}" is outside this order's paths`, w.path);
    }
  }
  const stale = staleReads(files, reads);
  if (stale.length > 0) {
    return {
      ok: false,
      refusal: {
        code: "stale",
        message: `Files changed since this order read them: ${stale.slice(0, 3).join(", ")}`,
        stalePaths: stale.slice(0, MAX_STALE_PATHS),
      },
    };
  }
  const assets = writes.filter(
    (w) => !isDelete(w) && ASSET_ROOTS.has(foldKey(w.path).split("/")[0] ?? ""),
  ).length;
  if (assets > FILE_LIMITS.assetFilesPerOrder) {
    return refuse(
      "too-many-assets",
      `An order may add at most ${FILE_LIMITS.assetFilesPerOrder} asset files`,
    );
  }
  return apply(input.files, input.version, writes, input.by, false);
}

/**
 * The role check `checkCommit` leaves to its caller (it takes no role): every write lies inside the role's
 * `ROLE_WRITE_ROOTS` (a role with none, or a legacy role not in the table, may write nothing). The read-only and
 * lease checks stay in `checkCommit`.
 */
export function checkRole(role: string, writes: readonly FileWrite[]): FileRefusal | null {
  const roots: readonly PathGlob[] = Object.hasOwn(ROLE_WRITE_ROOTS, role)
    ? ROLE_WRITE_ROOTS[role as keyof typeof ROLE_WRITE_ROOTS]
    : [];
  for (const w of writes) {
    if (!roots.some((g) => covers(g, w.path))) {
      return {
        code: "outside-role",
        message: `A ${role} may not change "${w.path}"`,
        path: w.path,
      };
    }
  }
  return null;
}

/** @public */
export interface EngineWriteInput {
  files: FileTable;
  version: number;
  writes: readonly FileWrite[];
}

/**
 * `files.engine`: the engine's own writes (template, world data, `brief.md`, lore, credits). No lease, read set or
 * ownership check — ENGINE_OWNED paths are allowed — but the same `refusePath` (its "bots may not write" extension
 * refusal waived for engine roots without extension rules: `game.json`, `brief.md`, `dist/`), folded-duplicate guard
 * and limits as a bot commit. Versions bump like any commit.
 */
export function applyEngineWrites(input: EngineWriteInput): CommitResult {
  const shape = checkShape(input.writes);
  if (shape) return { ok: false, refusal: shape };
  return apply(input.files, input.version, input.writes, "engine", true);
}

/** Write count, path validity, sizes and folded duplicates: checks that need no state. */
function checkShape(writes: readonly FileWrite[]): FileRefusal | null {
  if (writes.length > MAX_WRITES) {
    return { code: "too-many-writes", message: `A commit may change at most ${MAX_WRITES} files` };
  }
  const seen = new Map<string, string>();
  for (const w of writes) {
    const parsed = ProjectPath.safeParse(w.path);
    if (!parsed.success) {
      const why = parsed.error.issues[0]?.message ?? "not a project path";
      return { code: "invalid-path", message: `"${w.path}": ${why}`, path: w.path };
    }
    if (!isDelete(w) && !(Number.isInteger(w.bytes) && w.bytes >= 0)) {
      return { code: "invalid-size", message: `"${w.path}" has an invalid size`, path: w.path };
    }
    const key = foldKey(w.path);
    const first = seen.get(key);
    if (first !== undefined) {
      return {
        code: "folded-duplicate",
        message: `"${w.path}" and "${first}" are the same file`,
        path: w.path,
      };
    }
    seen.set(key, w.path);
  }
  return null;
}

/** Engine-owned roots `refusePath` has no extension rules for; only the engine writes them. */
const ENGINE_ONLY_ROOTS: ReadonlySet<string> = new Set(
  ENGINE_OWNED.map((g) => foldKey(g).split("/")[0] ?? "").filter((r) => !(r in FILE_RULES)),
);

function pathRefusal(
  path: string,
  existing: ReadonlyMap<string, string>,
  engine: boolean,
): FileRefusal | null {
  const r = refusePath(path, existing);
  if (!r) return null;
  const root = foldKey(path).split("/")[0] ?? "";
  if (engine && r.code === "extension-not-allowed" && ENGINE_ONLY_ROOTS.has(root)) return null;
  return { code: r.code, message: r.message, path };
}

/** The file is stored as binary (limit `binaryBytes`), by its folded extension; every other file is text. */
export function isBinaryPath(path: string): boolean {
  const base = foldKey(path).slice(path.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  return BINARY_EXTENSIONS.has(dot > 0 ? base.slice(dot) : "");
}

function sizeLimit(path: string): number {
  return isBinaryPath(path) ? FILE_LIMITS.binaryBytes : FILE_LIMITS.textBytes;
}

/** Path rules against the live table, then the limits, then the new table. Writes were shape-checked. */
function apply(
  files: FileTable,
  version: number,
  writes: readonly FileWrite[],
  by: FileAuthor,
  engine: boolean,
): CommitResult {
  if (writes.length === 0) return { ok: true, files, version, changes: [] };
  const existing = existingFolded(files);
  for (const w of writes) if (isDelete(w)) existing.delete(foldKey(w.path));
  for (const w of writes) {
    if (isDelete(w)) {
      if (!live(files, foldKey(w.path))) {
        return refuse("not-found", `"${w.path}" does not exist`, w.path);
      }
      continue;
    }
    const why = pathRefusal(w.path, existing, engine);
    if (why) return { ok: false, refusal: why };
    const limit = sizeLimit(w.path);
    if (w.bytes > limit) {
      return refuse("too-large", `"${w.path}" is larger than ${limit} bytes`, w.path);
    }
    existing.set(foldKey(w.path), w.path);
  }

  const next: Record<string, FileRecord> = { ...files };
  const nextVersion = version + 1;
  const changes: FileChange[] = [];
  for (const w of writes) {
    const key = foldKey(w.path);
    const before = live(files, key);
    const rec: FileRecord = isDelete(w)
      ? { ...(before as FileRecord), version: nextVersion, by, deleted: true }
      : { path: w.path, hash: w.hash, bytes: w.bytes, version: nextVersion, by };
    next[key] = rec;
    const { path, ...entry } = rec;
    changes.push({ path, entry, created: !before });
  }
  const totals = liveTotals(next);
  if (totals.bytes > FILE_LIMITS.projectBytes) {
    return refuse("project-full", `The project would exceed ${FILE_LIMITS.projectBytes} bytes`);
  }
  if (totals.files > FILE_LIMITS.files) {
    return refuse("too-many-files", `The project would have more than ${FILE_LIMITS.files} files`);
  }
  return { ok: true, files: next, version: nextVersion, changes };
}

// ── views ───────────────────────────────────────────────────────────────────────────────────────

/**
 * The live files a role may read, sorted by folded path; tombstones left out. Phase N names no engine-private paths,
 * so every role sees every live file. `only` (paths or globs, folded) narrows it, e.g. to the files a consult
 * callee's orders wrote.
 */
export function projectView(files: FileTable, only?: readonly string[]): FileRecord[] {
  return Object.keys(files)
    .sort()
    .map((k) => files[k] as FileRecord)
    .filter((r) => !r.deleted && (!only || only.some((g) => covers(g, r.path))));
}

// ── helpers ─────────────────────────────────────────────────────────────────────────────────────

/** A glob parsed once: its folded base and whether it is a whole subtree. Null when it is not a valid glob. */
interface ParsedGlob {
  key: string;
  subtree: boolean;
}

function parseGlob(g: string): ParsedGlob | null {
  if (!PathGlobSchema.safeParse(g).success) return null;
  return g.endsWith("/**")
    ? { key: foldKey(g.slice(0, -3)), subtree: true }
    : { key: foldKey(g), subtree: false };
}

/** `globCovers(g, path)` for a parsed glob and a folded, valid path. */
function matches(g: ParsedGlob, key: string): boolean {
  if (!g.subtree) return key === g.key;
  return key === g.key || key.startsWith(`${g.key}/`);
}

/** `globCovers` that answers false instead of throwing on a malformed glob or path. */
function covers(glob: string, path: string): boolean {
  try {
    return globCovers(glob, path);
  } catch {
    return false;
  }
}

function refuse(
  code: Exclude<FileRefusalCode, "stale">,
  message: string,
  path?: string,
): { ok: false; refusal: FileRefusal } {
  return { ok: false, refusal: path === undefined ? { code, message } : { code, message, path } };
}
