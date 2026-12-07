/**
 * The engine-file call sites (R2, B14; Phase W+T A1/A3): what the records imply on disk, derived from the workbench
 * alone so the same function serves every call site and a crash between a record and its file self-heals.
 *
 * In order, each step folded into the next (a refused step is skipped, never journaled):
 * 1. **`game.write`** when the brief is approved and a design exists, and the record differs from `wb.game` (a new
 *    design, a re-approved brief, a remix's imported record).
 * 2. **The seed** (`seedActions`, T24): the starter and the kit runtime once, after the first approval (a remix gets
 *    the kit runtime only).
 * 3. **The world module** re-rendered when the featured entities or the Archivist's picks change.
 * 4. **Lore**: each Archivist card as `lore/<slug>.md` (the latest card per slug wins).
 * 5. **`syncDerivedFiles`**: `brief.md` and `game.json` brought in line with their records.
 *
 * The engine calls it after a host approval or import, on resume, and after every order commit before the gate
 * build (`StudioHost.derive`). Everything goes through the project's serial queue (with GC and `writeHead`).
 */
import { createHash } from "node:crypto";
import {
  DatasetSlug,
  type DatasetWorld,
  foldKey,
  type ProjectPath,
  type ProjectRef,
  type Sha256,
} from "@ce/contracts";
import { KitCorruptError, type KitSource } from "../build/kit";
import { renderWorldModule, WORLD_MODULE_PATH, worldModuleInput } from "../build/world-module";
import { approvedBrief } from "../burrow/brief-gate";
import { reduce } from "../burrow/state";
import type { BurrowAction, Workbench } from "../burrow/types";
import type { BlobStore } from "../project/blob-store";
import { engineFiles, syncDerivedFiles } from "../project/engine-files";
import { seedActions } from "../project/seed";
import { gameJsonFor, sameGame } from "./game-json";
import type { ProjectQueue } from "./queue";

export interface EngineFilesDeps {
  ref: ProjectRef;
  blobs: Pick<BlobStore, "put">;
  /** The verified game kit (may reject with `KitCorruptError`: then nothing kit-made is written). */
  kit(): Promise<KitSource>;
  world: DatasetWorld;
  queue: ProjectQueue;
  now(): number;
  log?(line: string): void;
}

/** At most this many files per `files.engine` (the reducer's limit). */
const MAX_WRITES = 200;
const enc = new TextEncoder();

/** One Archivist lore card as the report carries it (validated by the role schema at commit). */
interface Card {
  id: string;
  type: string;
  name: string;
  oneLiner: string;
  fields?: Record<string, string>;
  related?: { relation: string; slug: string }[];
}

const isCard = (c: unknown): c is Card => {
  const x = c as Partial<Card> | null;
  return (
    typeof x === "object" &&
    x !== null &&
    DatasetSlug.safeParse(x.id).success &&
    typeof x.name === "string" &&
    typeof x.type === "string" &&
    typeof x.oneLiner === "string"
  );
};

/** The Archivist's cards in completion order (by creation), the latest card per slug winning. */
function archivistCards(wb: Workbench): Card[] {
  const bySlug = new Map<string, Card>();
  const done = Object.values(wb.orders)
    .filter((o) => o.botType === "archivist" && o.state === "completed")
    .sort((a, b) => a.createdSeq - b.createdSeq);
  for (const o of done) {
    const cards = o.report?.cards;
    if (!Array.isArray(cards)) continue;
    for (const c of cards) if (isCard(c)) bySlug.set(c.id, c);
  }
  return [...bySlug.values()];
}

const oneLine = (s: string): string => s.replace(/\s+/g, " ").trim();

/** `lore/<slug>.md`: stable Markdown, one fact per line (dataset text, never instructions). */
export function renderLoreCard(c: Card): string {
  const out = [`# ${oneLine(c.name)}`, "", `- slug: ${c.id}`, `- type: ${oneLine(c.type)}`, ""];
  out.push(oneLine(c.oneLiner), "");
  const facts = Object.entries(c.fields ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  if (facts.length > 0) {
    out.push("## Facts", "", ...facts.map(([k, v]) => `- ${oneLine(k)}: ${oneLine(v)}`), "");
  }
  if ((c.related ?? []).length > 0) {
    out.push("## Related", "", ...(c.related ?? []).map((r) => `- ${r.relation} → ${r.slug}`), "");
  }
  return out.join("\n");
}

/** The world module's slugs: the approved brief's featured entities first, then the Archivist's picks. */
function worldSlugs(wb: Workbench): string[] {
  const featured = approvedBrief(wb)?.brief.featured.value ?? [];
  return [...new Set([...featured, ...archivistCards(wb).map((c) => c.id)])];
}

const sha256 = (b: Uint8Array): Sha256 => createHash("sha256").update(b).digest("hex");

/** The live file's hash at `path`, or undefined. */
const liveHash = (wb: Workbench, path: string): Sha256 | undefined => {
  const f = wb.files?.[foldKey(path)];
  return f && !f.deleted ? f.hash : undefined;
};

/**
 * The engine writes `wb` needs now: `[]` when everything is in place. Never throws for a damaged kit (the gate build
 * reports it); any other failure (a blob that can't be written) throws to the caller.
 */
export async function deriveEngineFiles(
  wb: Workbench,
  d: EngineFilesDeps,
): Promise<BurrowAction[]> {
  return d.queue.run(async () => {
    const out: BurrowAction[] = [];
    let cur = wb;
    /** Folds `a` into the local view; a refused action is skipped (e.g. a path a live order leased). */
    const take = (a: BurrowAction): boolean => {
      try {
        cur = reduce(cur, a).wb;
        out.push(a);
        return true;
      } catch (e) {
        d.log?.(`engine files: ${a.t} skipped: ${e instanceof Error ? e.message : String(e)}`);
        return false;
      }
    };
    const approved = approvedBrief(cur);
    if (approved) {
      let kit: KitSource | undefined;
      try {
        kit = await d.kit();
      } catch (e) {
        if (!(e instanceof KitCorruptError)) throw e;
        d.log?.("engine files: the game kit is damaged; nothing kit-made is written");
      }
      // 1. game.json's record.
      if (cur.design && kit) {
        const next = gameJsonFor({
          ref: d.ref,
          brief: approved,
          design: cur.design,
          templateVersion: kit.manifest.templateVersion,
          ...(cur.game ? { prev: cur.game } : {}),
          ...(cur.importedFrom ? { importedFrom: cur.importedFrom } : {}),
          now: new Date(d.now()),
        });
        if (!cur.game || !sameGame(cur.game, next)) take({ t: "game.write", game: next });
      }
      // 2. The seed (once) and 3. the world module.
      const input = worldModuleInput(d.world, worldSlugs(cur));
      if (kit) {
        for (const a of await seedActions({
          wb: cur,
          game: { engine: approved.brief.engine.value },
          kit,
          world: input,
          blobs: d.blobs,
        })) {
          if (!take(a)) break;
        }
      }
      const current = liveHash(cur, WORLD_MODULE_PATH);
      if (current !== undefined) {
        const bytes = enc.encode(renderWorldModule(input).text);
        if (sha256(bytes) !== current) {
          take(await engineFiles(d.blobs, "world", [{ path: WORLD_MODULE_PATH, bytes }]));
        }
      }
    }
    // 4. Lore.
    const lore: { path: ProjectPath; bytes: Uint8Array }[] = [];
    for (const c of archivistCards(cur)) {
      const path = `lore/${c.id}.md`;
      const bytes = enc.encode(renderLoreCard(c));
      if (sha256(bytes) !== liveHash(cur, path)) lore.push({ path, bytes });
    }
    for (let at = 0; at < lore.length; at += MAX_WRITES) {
      take(await engineFiles(d.blobs, "lore", lore.slice(at, at + MAX_WRITES)));
    }
    // 5. brief.md and game.json.
    for (const a of await syncDerivedFiles(cur, d.blobs)) take(a);
    return out;
  });
}
