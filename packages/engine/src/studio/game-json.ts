/**
 * `game.json` from its records (R2, A1/A3): the approved brief and the design make the game record the engine writes
 * (`game.write`), then `syncDerivedFiles` renders the file. Pure.
 *
 * - **Fields.** Title, pitch, engine, art and sound from the approved brief; physics, controls and the checks from
 *   the design; the engine pin from `ENGINE_PINS`; the template version from the shipped kit; `briefVersion` = the
 *   approved version. The viewport is the kit's default stage (960×540) until a design field names one.
 * - **Remix lineage.** A remix's first `game.write` replaces the parent's imported record: parent = the imported game,
 *   root = the parent's root (or the parent), generation + 1. Later writes keep the child's own lineage.
 * - **Timestamps.** `createdAt` stays the game's own once set; `updatedAt` is the write's time. `sameGame` ignores
 *   both, so an unchanged brief and design never re-write the file.
 */
import {
  type BriefRecord,
  type DesignMeta,
  ENGINE_PINS,
  GameJson,
  type Lineage,
  type ProjectRef,
} from "@ce/contracts";
import { stableJson } from "../build/keys";

/** The stage size a template starts with (no design field sets it yet). */
const DEFAULT_VIEWPORT = { width: 960, height: 540 } as const;

export interface GameJsonInput {
  ref: ProjectRef;
  /** The approved brief record. */
  brief: BriefRecord;
  design: DesignMeta;
  /** The shipped kit's `templateVersion`. */
  templateVersion: string;
  /** The current record (the parent's, right after a remix import). */
  prev?: GameJson;
  /** The remix parent, when the project was imported. */
  importedFrom?: ProjectRef;
  now: Date;
}

function lineageOf(i: GameJsonInput): Lineage | undefined {
  const prev = i.prev;
  if (prev && prev.gameId === i.ref.gameId) return prev.lineage;
  if (!i.importedFrom) return undefined;
  const parent = prev?.gameId === i.importedFrom.gameId ? prev : undefined;
  return {
    parent: i.importedFrom.gameId,
    root: parent?.lineage?.root ?? i.importedFrom.gameId,
    generation: (parent?.lineage?.generation ?? 0) + 1,
  };
}

/** The game record for `i`, validated (throws when the contract refuses it: an engine bug). */
export function gameJsonFor(i: GameJsonInput): GameJson {
  const b = i.brief.brief;
  const d = i.design;
  const engine = b.engine.value;
  const own = i.prev && i.prev.gameId === i.ref.gameId ? i.prev : undefined;
  const at = i.now.toISOString();
  const lineage = lineageOf(i);
  return GameJson.parse({
    schema: 1,
    gameId: i.ref.gameId,
    worldId: i.ref.worldId,
    title: b.title,
    pitch: b.pitch,
    engine,
    engineVersion: ENGINE_PINS[engine].version,
    physics: d.physics,
    template: { id: engine, version: i.templateVersion },
    viewport: own?.viewport ?? DEFAULT_VIEWPORT,
    controls: d.controls,
    testerApi: 1,
    winCheck: d.winCheck,
    ...(d.loseCheck !== undefined ? { loseCheck: d.loseCheck } : {}),
    art: { sources: b.art.value },
    sound: { sources: b.sound.value },
    briefVersion: i.brief.version,
    ...(lineage !== undefined ? { lineage } : {}),
    createdAt: own?.createdAt ?? at,
    updatedAt: at,
  });
}

/** Equal apart from the timestamps. */
export function sameGame(a: GameJson, b: GameJson): boolean {
  const strip = ({ createdAt: _c, updatedAt: _u, ...rest }: GameJson) => rest;
  return stableJson(strip(a)) === stableJson(strip(b));
}
