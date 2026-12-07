/**
 * Peek reads through the host (R2, B16): the host owns the store, the authors and the versions. A read of an earlier
 * version (`hash`) is refused unless the journal recorded that hash for that path. Text files come back whole with
 * their last writer; binary files as metadata only.
 */
import {
  FILE_LIMITS,
  type FileAuthor,
  foldKey,
  ListProjectFilesResponse,
  type ProjectPath,
  type ProjectRef,
  ReadProjectFileResponse,
  type Sha256,
} from "@ce/contracts";
import { readJournal } from "../burrow/journal";
import { fold } from "../burrow/state";
import type { JournalRecord, Workbench } from "../burrow/types";
import { type BlobStore, openBlobStore } from "../project/blob-store";
import { projectDirs } from "../project/layout";

/** Why a read was refused. */
export class ProjectFileError extends Error {
  constructor(
    readonly code: "not-found" | "not-recorded" | "too-large",
    message: string,
  ) {
    super(message);
    this.name = "ProjectFileError";
  }
}

/** Every (folded path, hash) a record wrote: the versions a Peek may read. */
export class RecordedVersions {
  readonly #seen = new Set<string>();
  /** The path's author per recorded hash (the last record wins). */
  readonly #by = new Map<string, FileAuthor>();

  add(r: JournalRecord): void {
    if (!("a" in r)) return;
    const a = r.a;
    const put = (path: string, hash: Sha256, by: FileAuthor) => {
      const k = `${foldKey(path)}\n${hash}`;
      this.#seen.add(k);
      this.#by.set(k, by);
    };
    if (a.t === "order.complete") {
      for (const w of a.writes ?? []) if (!("deleted" in w)) put(w.path, w.hash, a.orderId);
    } else if (a.t === "files.engine") {
      for (const w of a.files) if (!("deleted" in w)) put(w.path, w.hash, "engine");
    } else if (a.t === "project.import") {
      for (const f of a.files) put(f.path, f.hash, "engine");
    }
  }

  has(path: string, hash: Sha256): boolean {
    return this.#seen.has(`${foldKey(path)}\n${hash}`);
  }

  by(path: string, hash: Sha256): FileAuthor | undefined {
    return this.#by.get(`${foldKey(path)}\n${hash}`);
  }
}

const TEXT_EXT = [".ts", ".json", ".glsl", ".wgsl", ".md", ".svg"];
const MIME: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".glb": "model/gltf-binary",
  ".woff2": "font/woff2",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
};
const extOf = (p: string): string => {
  const base = p.slice(p.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  return dot < 0 ? "" : base.slice(dot).toLowerCase();
};
const utf8 = new TextDecoder("utf-8", { fatal: true });

/** Reads `path` (the live version, or the recorded version `hash`) from the project's store. */
export async function readProjectFile(o: {
  wb: Pick<Workbench, "files">;
  versions: RecordedVersions;
  blobs: Pick<BlobStore, "get">;
  path: ProjectPath;
  hash?: Sha256;
}): Promise<ReadProjectFileResponse> {
  const live = o.wb.files?.[foldKey(o.path)];
  let hash: Sha256;
  let by: FileAuthor;
  if (o.hash !== undefined) {
    if (!o.versions.has(o.path, o.hash)) {
      throw new ProjectFileError("not-recorded", "That version of the file was never recorded");
    }
    hash = o.hash;
    by = o.versions.by(o.path, o.hash) ?? live?.by ?? "engine";
  } else {
    if (!live || live.deleted) throw new ProjectFileError("not-found", "No such file");
    hash = live.hash;
    by = live.by;
  }
  const path = live?.path ?? o.path;
  const ext = extOf(path);
  const bytes = await o.blobs.get(hash, FILE_LIMITS.binaryBytes);
  if (TEXT_EXT.includes(ext)) {
    if (bytes.length > FILE_LIMITS.textBytes) {
      throw new ProjectFileError("too-large", "The file is too large to show");
    }
    let text: string | undefined;
    try {
      text = utf8.decode(bytes);
    } catch {
      text = undefined;
    }
    if (text !== undefined) {
      const lines = Math.min(1_000_000, Math.max(1, text.split("\n").length));
      return ReadProjectFileResponse.parse({
        kind: "text",
        path,
        hash,
        text,
        authors: [{ fromLine: 1, toLine: lines, by }],
      });
    }
  }
  return ReadProjectFileResponse.parse({
    kind: "binary",
    path,
    hash,
    mime: MIME[ext] ?? (ext === ".svg" ? "image/svg+xml" : "application/octet-stream"),
    bytes: bytes.length,
  });
}

/** A Peek read of a game that is not building now: its journal folded read-only, its blobs read-only. */
export async function readGameFile(o: {
  gamesRoot: string;
  ref: ProjectRef;
  path: ProjectPath;
  hash?: Sha256;
}): Promise<ReadProjectFileResponse> {
  const dirs = projectDirs(o.gamesRoot, o.ref);
  const { records } = await readJournal(dirs.journal);
  if (records.length === 0) throw new ProjectFileError("not-found", "No such game");
  const versions = new RecordedVersions();
  for (const r of records) versions.add(r);
  return readProjectFile({
    wb: fold(records),
    versions,
    blobs: openBlobStore(dirs.blobs),
    path: o.path,
    ...(o.hash !== undefined ? { hash: o.hash } : {}),
  });
}

/** The project's files for Peek (R5 gap, Z): every path once, deleted ones as tombstones, sorted by path. */
export function listProjectFiles(wb: Pick<Workbench, "files">): ListProjectFilesResponse {
  const files = Object.values(wb.files ?? {}).sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  );
  return ListProjectFilesResponse.parse({ files });
}

/** The file listing of a game that is not building now (its journal folded read-only). */
export async function listGameFiles(o: {
  gamesRoot: string;
  ref: ProjectRef;
}): Promise<ListProjectFilesResponse> {
  const { records } = await readJournal(projectDirs(o.gamesRoot, o.ref).journal);
  if (records.length === 0) throw new ProjectFileError("not-found", "No such game");
  return listProjectFiles(fold(records));
}
