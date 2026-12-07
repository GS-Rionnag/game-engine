/**
 * `FsPort` (WO12.W6, Phase W §1.14–§1.17): the layer between one running order's MCP fs calls and the file store.
 * Every call first checks the order's read set (stale → stop early, before doing stale work), then its input and path,
 * then the write policy (`write-policy.ts`), then stages into the order's overlay through B1a's functions. Refusals
 * are values with reason codes and short bot-facing messages; blob-store I/O errors are thrown for the tool layer to
 * map to `internal`.
 *
 * No Node APIs: the committed table comes from an injected getter (W9: `wb.files`) and bytes from an injected blob
 * store. B1a's `readFile`/`listTree` don't validate paths, so this does before calling them.
 */
import {
  FILE_LIMITS,
  foldKey,
  type OrderId,
  type PathGlob,
  type Sha256,
  type StudioRole,
} from "@ce/contracts";
import {
  emptyOverlay,
  existingFolded,
  type FileRefusal,
  type FileTable,
  type FileView,
  isBinaryPath,
  listTree,
  liveTotals,
  MAX_STALE_PATHS,
  type Overlay,
  overlayWrites,
  readFile,
  stage,
  staleReads,
  viewFile,
} from "../burrow/files";
import type { FileRecord, FileWrite, ReadEntry } from "../burrow/types";
import type { BlobStore } from "./blob-store";
import {
  binaryRefusal,
  checkBotWrite,
  checkOwnership,
  type FsRefusalCode,
  invalidPath,
  textSizeRefusal,
  utf8Length,
  type WriteContext,
  type WriteRefusal,
} from "./write-policy";

/** `fs_search` answers at most this many hits. */
export const MAX_SEARCH_HITS = 100;
/** A search query is 1..200 characters. */
const MAX_QUERY_CHARS = 200;
/** A hit's line text is cut to this many characters around the match. */
const HIT_TEXT_CHARS = 200;
/** At most this many edits in one `fs_edit`. */
const MAX_EDITS = 20;

/** Every code a port call can answer with. @public */
export type FsPortCode = FsRefusalCode | "not-found" | "stale" | "invalid-input";

/** A refused call. `stale` carries the moved paths (≤ 20). @public */
export type FsFailure =
  | { ok: false; code: "stale"; message: string; stalePaths: string[] }
  | { ok: false; code: Exclude<FsPortCode, "stale">; message: string; path?: string };

/** @public */
export type FsResult<T> = { ok: true; value: T } | FsFailure;

/** The injected blob store: only what the port uses. @public */
export type PortBlobs = Pick<BlobStore, "put" | "get">;

/** @public */
export interface FsPortDeps {
  role: StudioRole;
  orderId: OrderId;
  /** The order's leased globs. */
  leases: readonly PathGlob[];
  /** Builder only: paths named in the failing test build's error diagnostics. Ignored for other roles. */
  builderPaths: readonly string[];
  /** The committed table now (`wb.files`); it may change between calls (other orders, engine writes). */
  files(): FileTable;
  blobs: PortBlobs;
}

/** A file as a listing shows it. @public */
export interface FsListEntry {
  path: string;
  bytes: number;
  /** Committed version; a file the order created and never committed is 0. */
  version: number;
  /** The order's own staged change. */
  staged: boolean;
}

/** @public */
export interface FsReadValue extends FsListEntry {
  text: string;
}

/** A search hit: a 1-based line, its text cut to 200 characters around the match. @public */
export type FsSearchHit = { path: string; line: number; text: string };

/** A staged write; `created` when no live file was there before (as the order sees it). @public */
export type FsWriteValue = { path: string; hash: Sha256; bytes: number; created: boolean };

/** One `fs_edit` replacement: `old` must occur exactly once, or at least once with `all`. @public */
export type FsEdit = { old: string; new: string; all?: boolean };

/** One order's view of the project, with the write policy applied. Calls must not overlap. @public */
export interface FsPort {
  readonly role: StudioRole;
  readonly orderId: OrderId;
  read(path: string): Promise<FsResult<FsReadValue>>;
  /** Live files under a folder (null = the whole project), sorted by folded path. */
  list(under?: string | null): Promise<FsResult<FsListEntry[]>>;
  /** Literal text search over text files; ≤ 100 hits. */
  search(
    text: string,
    o?: { under?: string | null; caseSensitive?: boolean },
  ): Promise<FsResult<{ hits: FsSearchHit[]; truncated: boolean }>>;
  write(path: string, content: string): Promise<FsResult<FsWriteValue>>;
  /** Applies every edit in order to the current text, all or none. Reads the file (recorded) first. */
  edit(path: string, edits: readonly FsEdit[]): Promise<FsResult<FsWriteValue>>;
  delete(path: string): Promise<FsResult<{ path: string }>>;
  /** Paths the order read that have changed since (≤ 20). Non-empty → every call answers `stale`. */
  stalePaths(): string[];
  /** The `order.complete` payload. */
  outcome(): { writes: FileWrite[]; reads: ReadEntry[] };
  /**
   * The project as this order sees it — committed files with its own staged changes on top, live files only — for an
   * advisory build or a strings extract (WO12.T17). Records no read; answers `stale` like every call.
   */
  view(): FsResult<ProjectViewValue>;
}

/** A whole-project view: records plus a verified blob read. @public */
export interface ProjectViewValue {
  files: FileRecord[];
  read(h: Sha256): Promise<Uint8Array>;
}

// ── the port ────────────────────────────────────────────────────────────────────────────────────

/** A port for one running order, with an empty overlay. */
export function createFsPort(d: FsPortDeps): FsPort {
  let overlay: Overlay = emptyOverlay(d.orderId);

  const stale = (): FsFailure | null => {
    const paths = staleReads(d.files(), overlay.reads).slice(0, MAX_STALE_PATHS);
    if (paths.length === 0) return null;
    return {
      ok: false,
      code: "stale",
      message: `Files changed since you read them: ${paths.slice(0, 3).join(", ")}${paths.length > 3 ? ", …" : ""}. Stop; this order will re-run on the new files.`,
      stalePaths: paths,
    };
  };

  const context = (files: FileTable): WriteContext => {
    const totals = liveTotals(files, overlay);
    return {
      role: d.role,
      leases: d.leases,
      builderPaths: d.builderPaths,
      existingFolded: existingFolded(files, overlay),
      sizeOf: (key) => viewFile(files, overlay, key)?.entry.bytes,
      staged: new Set(Object.keys(overlay.staged)),
      projectBytes: totals.bytes,
      files: totals.files,
    };
  };

  /** Stale check, then a valid path; for reads a path, for lists a folder. */
  const precheck = (path: string): FsFailure | null => {
    const bad = invalidPath(path);
    return stale() ?? (bad && refused(bad, path));
  };

  const putText = async (path: string, content: string): Promise<FsResult<FsWriteValue>> => {
    const bytes = new TextEncoder().encode(content);
    const blob = await d.blobs.put(bytes);
    const files = d.files();
    const created = viewFile(files, overlay, path) === null;
    const r = stage(files, overlay, { path, hash: blob.hash, bytes: blob.bytes });
    if (!r.ok) return fromStore(r.refusal);
    overlay = r.overlay;
    return { ok: true, value: { path, hash: blob.hash, bytes: blob.bytes, created } };
  };

  /** Reads through B1a's `readFile`, so the read is recorded (missing -> version 0). */
  const readText = async (path: string): Promise<FsResult<FsReadValue>> => {
    const binary = binaryRefusal(path);
    if (binary) return refused(binary, path);
    const r = readFile(d.files(), overlay, path);
    if (!r.ok) return fromStore(r.refusal);
    overlay = r.overlay;
    if (!r.file) return failure("not-found", `"${path}" does not exist`, path);
    const raw = await d.blobs.get(r.file.entry.hash, FILE_LIMITS.textBytes);
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(raw);
      return { ok: true, value: { ...listEntry(r.file), text } };
    } catch {
      return failure("invalid-text", `"${r.file.path}" is not UTF-8 text`, r.file.path);
    }
  };

  const folderGlob = (under: string): PathGlob =>
    under.includes("/") || !ROOT_FILES.has(foldKey(under)) ? `${under}/**` : under;

  const list = (under: string | null): FsResult<FsListEntry[]> => {
    const r = listTree(d.files(), overlay, under === null ? null : folderGlob(under));
    if (!r.ok) return fromStore(r.refusal);
    overlay = r.overlay;
    return { ok: true, value: r.files.map(listEntry) };
  };

  return {
    role: d.role,
    orderId: d.orderId,

    async read(path) {
      return precheck(path) ?? readText(path);
    },

    async list(under = null) {
      const pre = under === null ? stale() : precheck(under);
      return pre ?? list(under);
    },

    async search(text, o = {}) {
      const under = o.under ?? null;
      const pre = under === null ? stale() : precheck(under);
      if (pre) return pre;
      if (text.length === 0 || text.length > MAX_QUERY_CHARS) {
        return failure("invalid-input", `Search text must be 1 to ${MAX_QUERY_CHARS} characters`);
      }
      const listed = list(under);
      if (!listed.ok) return listed;
      const needle = o.caseSensitive ? text : text.toLowerCase();
      const hits: FsSearchHit[] = [];
      for (const f of listed.value) {
        if (isBinaryPath(f.path) || f.bytes > FILE_LIMITS.textBytes) continue;
        const view = viewFile(d.files(), overlay, f.path);
        if (!view) continue;
        const blob = await d.blobs.get(view.entry.hash, FILE_LIMITS.textBytes);
        const lines = new TextDecoder().decode(blob).split("\n");
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i] ?? "";
          const at = (o.caseSensitive ? line : line.toLowerCase()).indexOf(needle);
          if (at < 0) continue;
          if (hits.length === MAX_SEARCH_HITS)
            return { ok: true, value: { hits, truncated: true } };
          hits.push({ path: f.path, line: i + 1, text: around(line.replace(/\r$/, ""), at) });
        }
      }
      return { ok: true, value: { hits, truncated: false } };
    },

    async write(path, content) {
      const pre = stale();
      if (pre) return pre;
      const why = checkBotWrite(path, "write", content, context(d.files()));
      if (why) return refused(why, path);
      return putText(path, content);
    },

    async edit(path, edits) {
      const pre = stale();
      if (pre) return pre;
      if (edits.length === 0 || edits.length > MAX_EDITS || edits.some((e) => e.old === "")) {
        return failure("invalid-input", `Give 1 to ${MAX_EDITS} edits, each with text to replace`);
      }
      const owned = invalidPath(path) ?? checkOwnership(path, context(d.files()));
      if (owned) return refused(owned, path);
      const read = await readText(path);
      if (!read.ok) return read;
      const target = read.value.path;
      let text = read.value.text;
      let bytes = utf8Length(text);
      for (const [i, e] of edits.entries()) {
        const n = occurrences(text, e.old);
        if (n === 0 || (n > 1 && !e.all)) {
          const which = edits.length > 1 ? `Edit ${i + 1}: ` : "";
          return n === 0
            ? failure("edit-no-match", `${which}the text to replace is not in "${target}"`, target)
            : failure(
                "edit-ambiguous",
                `${which}the text to replace occurs ${n} times in "${target}"; add context or set all`,
                target,
              );
        }
        // Size the result from the match count first, so a large `new` with `all` never builds a huge string.
        bytes += n * (utf8Length(e.new) - utf8Length(e.old));
        const big = textSizeRefusal(bytes);
        if (big) return refused(big, target);
        text = text.split(e.old).join(e.new);
      }
      const why = checkBotWrite(target, "write", text, context(d.files()));
      if (why) return refused(why, target);
      return putText(target, text);
    },

    async delete(path) {
      const pre = stale();
      if (pre) return pre;
      const files = d.files();
      const why = checkBotWrite(path, "delete", null, context(files));
      if (why) return refused(why, path);
      const r = stage(files, overlay, { path, deleted: true });
      if (!r.ok) return fromStore(r.refusal);
      overlay = r.overlay;
      return { ok: true, value: { path } };
    },

    stalePaths: () => staleReads(d.files(), overlay.reads).slice(0, MAX_STALE_PATHS),

    outcome: () => ({ writes: overlayWrites(overlay), reads: [...overlay.reads] }),

    view() {
      const pre = stale();
      if (pre) return pre;
      const files = d.files();
      const keys = new Set([...Object.keys(files), ...Object.keys(overlay.staged)]);
      const out: FileRecord[] = [];
      for (const k of [...keys].sort()) {
        const path = overlay.staged[k]?.path ?? files[k]?.path;
        const v = path === undefined ? null : viewFile(files, overlay, path);
        if (v) out.push({ path: v.path, ...v.entry });
      }
      return {
        ok: true,
        value: { files: out, read: (h) => d.blobs.get(h, FILE_LIMITS.binaryBytes) },
      };
    },
  };
}

// ── helpers ─────────────────────────────────────────────────────────────────────────────────────

/** Non-overlapping occurrences of a non-empty `needle`, as `split` counts them. */
function occurrences(text: string, needle: string): number {
  let n = 0;
  for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + needle.length)) n++;
  return n;
}

const ROOT_FILES: ReadonlySet<string> = new Set(["game.json", "brief.md", "design.md"]);

/** `line` cut to HIT_TEXT_CHARS characters, keeping the match at `at` in view. */
function around(line: string, at: number): string {
  if (line.length <= HIT_TEXT_CHARS) return line;
  const start = Math.max(0, Math.min(at - 60, line.length - HIT_TEXT_CHARS));
  return line.slice(start, start + HIT_TEXT_CHARS);
}

function failure(code: Exclude<FsPortCode, "stale">, message: string, path?: string): FsFailure {
  return path === undefined ? { ok: false, code, message } : { ok: false, code, message, path };
}

function refused(r: WriteRefusal, path: string): FsFailure {
  return failure(r.code, r.message, path);
}

function listEntry(f: FileView): FsListEntry {
  return { path: f.path, bytes: f.entry.bytes, version: f.entry.version, staged: f.staged };
}

/** A B1a store refusal as a port failure. The codes it can give here (`not-found`, `too-many-writes`, `read-set-full`) are all port codes. */
function fromStore(r: FileRefusal): FsFailure {
  if (r.code === "stale")
    return { ok: false, code: "stale", message: r.message, stalePaths: r.stalePaths };
  const code: Exclude<FsPortCode, "stale"> =
    r.code === "not-found" || r.code === "too-many-writes" || r.code === "read-set-full"
      ? r.code
      : "invalid-input";
  return failure(code, r.message, r.path);
}
