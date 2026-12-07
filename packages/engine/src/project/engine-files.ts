/**
 * Engine-written derived files (WO12.W11, Phase W+T A1): `game.json` and `brief.md` are rendered from their records,
 * **record first, file second**. `game.write` sets `wb.game` and `brief.approve` sets the approved `BriefRecord`;
 * then a `files.engine { reason: "brief" }` carries the rendered bytes, their blobs already on disk (fsynced) before
 * the action is journaled. `syncDerivedFiles` re-derives both from the records and answers the repair when a file's
 * hash differs, so a crash between record and file self-heals on resume, and every engine build reads a `game.json`
 * equal to `wb.game`. The call sites (after `game.write`, after `brief.approve`, on resume, before each engine build)
 * are Phase R's: one `syncDerivedFiles` call covers each of them.
 *
 * An engine write bumps `wb.version` and stamps it on the file (B1b), so an order that read the old file goes stale.
 */
import { createHash } from "node:crypto";
import {
  type BriefRecord,
  foldKey,
  GameJson,
  type ProjectPath,
  renderBriefMd as renderBrief,
} from "@ce/contracts";
import { MAX_WRITES } from "../burrow/files";
import type { BurrowAction, Workbench } from "../burrow/types";
import type { BlobStore } from "./blob-store";

export type EngineFilesAction = Extract<BurrowAction, { t: "files.engine" }>;
type EngineWriteReason = EngineFilesAction["reason"];

const encoder = new TextEncoder();
const sha256 = (b: Uint8Array): string => createHash("sha256").update(b).digest("hex");

/** `brief.md`: the approved record's brief as stable Markdown (contracts' renderer; user text escaped). */
export function renderBriefMd(b: BriefRecord): string {
  return renderBrief(b.brief);
}

/** Keys sorted at every depth; arrays keep their order. */
function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical);
  if (typeof v === "object" && v !== null) {
    const o = v as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(o)
        .sort()
        .filter((k) => o[k] !== undefined)
        .map((k) => [k, canonical(o[k])]),
    );
  }
  return v;
}

/** `game.json`'s bytes: the validated record as canonical JSON (sorted keys, 2-space indent, LF, final newline). */
export function gameJsonBytes(g: GameJson): Uint8Array {
  return encoder.encode(`${JSON.stringify(canonical(GameJson.parse(g)), null, 2)}\n`);
}

/** Puts every file's blob (durably) first, then answers the `files.engine` action that names them. */
export async function engineFiles(
  b: Pick<BlobStore, "put">,
  reason: EngineWriteReason,
  files: readonly { path: ProjectPath; bytes: Uint8Array }[],
): Promise<EngineFilesAction> {
  if (files.length === 0 || files.length > MAX_WRITES) {
    throw new Error(`files.engine carries 1 to ${MAX_WRITES} files`);
  }
  const writes: EngineFilesAction["files"] = [];
  for (const f of files) {
    const { hash, bytes } = await b.put(f.bytes);
    writes.push({ path: f.path, hash, bytes });
  }
  return { t: "files.engine", reason, files: writes };
}

/**
 * The repair that brings `game.json` and `brief.md` in line with `wb.game` and the approved brief: one
 * `files.engine { reason: "brief" }` naming only the files whose hash differs (or that are missing), or `[]` when
 * both are in sync. Nothing is written when in sync. A record that does not exist yet derives no file.
 */
export async function syncDerivedFiles(
  wb: Pick<Workbench, "files" | "game" | "brief">,
  b: Pick<BlobStore, "put">,
): Promise<EngineFilesAction[]> {
  const derived: { path: ProjectPath; bytes: Uint8Array }[] = [];
  if (wb.game !== undefined) derived.push({ path: "game.json", bytes: gameJsonBytes(wb.game) });
  const approved = wb.brief?.approved;
  const record =
    approved === undefined ? undefined : wb.brief?.records.find((r) => r.version === approved);
  if (record !== undefined) {
    derived.push({ path: "brief.md", bytes: encoder.encode(renderBriefMd(record)) });
  }
  const differ = derived.filter((f) => {
    const cur = wb.files?.[foldKey(f.path)];
    return cur === undefined || cur.deleted === true || cur.hash !== sha256(f.bytes);
  });
  return differ.length === 0 ? [] : [await engineFiles(b, "brief", differ)];
}
