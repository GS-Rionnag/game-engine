/**
 * Remix import (WO12.W10, Phase W §1.18): the files of N's `project.import`. A remix is a new game whose store starts
 * with the parent's files; the parent's journal is never copied, and the child's journal starts `build.start` →
 * `project.import`.
 *
 * - **Check everything first.** A parent made by an older build is not trusted to be clean, so every entry of its file
 *   index goes through `refusePath` (against the whole index, folded), a strict hash and size check, the per-file cap
 *   (text vs binary) and the project limits (`files`, `projectBytes`), and folded duplicates are refused — all before
 *   a single byte is copied. One bad entry refuses the whole import (`RemixRefusedError`, naming the path and code).
 * - **Then copy, never link.** Every hash is copied into the child's store (`copyInto`: a verified read plus a `put`),
 *   then the child verifies them all; a short or corrupt copy refuses the import.
 * - **Engine-made files stay behind:** `src/ce/**`, `dist/**`, `brief.md` and `game.json` are re-made in the child
 *   (the kit is re-seeded at the current version, `seed.ts`; brief and game from the imported records), exactly the
 *   reducer's `NOT_IMPORTED` set, so a parent's old kit runtime can never ride along.
 *
 * - **Provenance (A4).** The parent's `AssetProvenance` records are filtered to the files actually imported (same
 *   folded path and hash) and returned for `project.import.provenance`; invalid records are dropped. The parent's
 *   `CREDITS.json` files are never copied: `creditsAction` re-renders them from the filtered records as a
 *   `files.engine { reason: "credits" }` write, journaled right after the import.
 */
import {
  type AssetProvenance,
  CREDITS_FILES,
  CreditsFile,
  FILE_LIMITS,
  foldedIndex,
  foldKey,
  globCovers,
  OPENVERSE_NOTICE,
  type ProjectPath,
  ProvenanceList,
  refusePath,
  Sha256,
} from "@ce/contracts";
import { isBinaryPath } from "../burrow/files";
import type { FileBlob, FileRecord } from "../burrow/types";
import type { BlobStore } from "./blob-store";
import { type EngineFilesAction, engineFiles } from "./engine-files";

/**
 * Re-made by the engine in the child, never imported: the reducer's `NOT_IMPORTED` (`src/ce/**`, `dist/**`,
 * `brief.md`, `game.json`) plus the credits files, which are rendered from the imported provenance.
 */
const NOT_IMPORTED: readonly string[] = [
  "src/ce/**",
  "dist/**",
  "brief.md",
  "game.json",
  ...CREDITS_FILES,
];

export type RemixRefusalCode =
  | "invalid-entry"
  | "invalid-hash"
  | "invalid-size"
  | "folded-duplicate"
  | "too-large"
  | "project-full"
  | "too-many-files"
  | "copy-failed"
  | string;

export class RemixRefusedError extends Error {
  constructor(
    readonly code: RemixRefusalCode,
    message: string,
    readonly path?: string,
  ) {
    super(message);
    this.name = "RemixRefusedError";
  }
}

const covers = (g: string, p: string): boolean => {
  try {
    return globCovers(g, p);
  } catch {
    return false;
  }
};

/** The parent's live, importable entries, each checked; throws on the first problem. */
function checkIndex(files: readonly FileRecord[]): FileBlob[] {
  const live: FileRecord[] = [];
  for (const f of files) {
    if (typeof f !== "object" || f === null || typeof f.path !== "string") {
      throw new RemixRefusedError("invalid-entry", "The parent's file index has a malformed entry");
    }
    if (f.deleted === true) continue;
    live.push(f);
  }
  const keep = live.filter((f) => !NOT_IMPORTED.some((g) => covers(g, f.path)));
  if (keep.length > FILE_LIMITS.files) {
    throw new RemixRefusedError(
      "too-many-files",
      `The parent has ${keep.length} files; a game holds at most ${FILE_LIMITS.files}`,
    );
  }
  const index = foldedIndex(keep.map((f) => f.path));
  const seen = new Map<string, string>();
  let total = 0;
  const out: FileBlob[] = [];
  for (const f of keep) {
    const key = foldKey(f.path);
    const first = seen.get(key);
    if (first !== undefined) {
      throw new RemixRefusedError(
        "folded-duplicate",
        `"${f.path}" and "${first}" are the same file`,
        f.path,
      );
    }
    seen.set(key, f.path);
    const refusal = refusePath(f.path, index);
    if (refusal) throw new RemixRefusedError(refusal.code, refusal.message, f.path);
    if (!Sha256.safeParse(f.hash).success) {
      throw new RemixRefusedError("invalid-hash", `"${f.path}" names an invalid blob`, f.path);
    }
    if (!Number.isSafeInteger(f.bytes) || f.bytes < 0) {
      throw new RemixRefusedError("invalid-size", `"${f.path}" has an invalid size`, f.path);
    }
    const cap = isBinaryPath(f.path) ? FILE_LIMITS.binaryBytes : FILE_LIMITS.textBytes;
    if (f.bytes > cap) {
      throw new RemixRefusedError("too-large", `"${f.path}" is above ${cap} bytes`, f.path);
    }
    total += f.bytes;
    if (total > FILE_LIMITS.projectBytes) {
      throw new RemixRefusedError(
        "project-full",
        `The parent's files pass the ${FILE_LIMITS.projectBytes}-byte project limit`,
      );
    }
    out.push({ path: f.path as ProjectPath, hash: f.hash, bytes: f.bytes });
  }
  return out.sort((a, b) => (foldKey(a.path) < foldKey(b.path) ? -1 : 1));
}

/**
 * Checks the parent's index, then copies every blob it names into the child's store and reads each copy back
 * (hash-verified, and its size must be the size the index claims, so a lying index can't pass the limits).
 * Returns the `project.import` files. Throws `RemixRefusedError` on any problem.
 */
export async function importProject(
  parent: {
    files: readonly FileRecord[];
    blobs: Pick<BlobStore, "copyInto">;
    /** The parent's `wb.provenance` (A4). */
    provenance?: readonly AssetProvenance[];
  },
  child: BlobStore,
): Promise<{ files: FileBlob[]; provenance: AssetProvenance[] }> {
  const files = checkIndex(parent.files);
  try {
    await parent.blobs.copyInto(child, new Set(files.map((f) => f.hash)));
  } catch (e) {
    const code = (e as { code?: string }).code ?? "error";
    throw new RemixRefusedError("copy-failed", `A parent file could not be copied (${code})`);
  }
  for (const f of files) {
    let size: number;
    try {
      size = (await child.get(f.hash, f.bytes)).length;
    } catch (e) {
      const code = (e as { code?: string }).code ?? "error";
      throw new RemixRefusedError(
        "copy-failed",
        `"${f.path}" did not copy intact (${code})`,
        f.path,
      );
    }
    if (size !== f.bytes) {
      throw new RemixRefusedError(
        "invalid-size",
        `"${f.path}" is not the size the parent claims`,
        f.path,
      );
    }
  }
  return { files, provenance: importedProvenance(parent.provenance ?? [], files) };
}

/** The parent's records for exactly the imported files (folded path and hash), one per file; invalid ones dropped. */
function importedProvenance(
  records: readonly AssetProvenance[],
  files: readonly FileBlob[],
): AssetProvenance[] {
  const hashes = new Map(files.map((f) => [foldKey(f.path), f.hash]));
  const seen = new Set<string>();
  const out: AssetProvenance[] = [];
  for (const r of records) {
    const one = ProvenanceList.safeParse([r]);
    if (!one.success) continue;
    const k = foldKey(r.path);
    if (seen.has(k) || hashes.get(k) !== r.sha256) continue;
    seen.add(k);
    out.push(one.data[0] as AssetProvenance);
  }
  return out.sort((a, b) => (foldKey(a.path) < foldKey(b.path) ? -1 : 1));
}

/**
 * `assets/CREDITS.json` and `sounds/CREDITS.json` rendered from provenance (each root's own files, sorted, with the
 * Openverse notice when needed) as one `files.engine { reason: "credits" }` action; null when no file has a record.
 */
export async function creditsAction(
  blobs: Pick<BlobStore, "put">,
  provenance: readonly AssetProvenance[],
): Promise<EngineFilesAction | null> {
  const files: { path: (typeof CREDITS_FILES)[number]; bytes: Uint8Array }[] = [];
  for (const path of CREDITS_FILES) {
    const root = `${path.split("/")[0]}/`;
    const mine = provenance
      .filter((p) => foldKey(p.path).startsWith(root))
      .sort((a, b) => (foldKey(a.path) < foldKey(b.path) ? -1 : 1));
    if (mine.length === 0) continue;
    const credits = CreditsFile.parse({
      files: mine,
      ...(mine.some((p) => p.origin.kind === "openverse") ? { notices: [OPENVERSE_NOTICE] } : {}),
    });
    files.push({
      path,
      bytes: new TextEncoder().encode(JSON.stringify(credits, null, 2) + String.fromCharCode(10)),
    });
  }
  return files.length === 0 ? null : engineFiles(blobs, "credits", files);
}
