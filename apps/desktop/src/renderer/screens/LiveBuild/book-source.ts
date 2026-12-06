import type { GetPassageResponse } from "@ce/contracts";
import { factLabel } from "../../lib/build-state";

/** Where the book pane reads passages, chapter titles and fact names from. The app uses IPC; stories pass a stub. */
export interface BookSource {
  worldId: string;
  getPassage(
    chapter: number,
    start: number,
    end: number,
    context: number,
  ): Promise<GetPassageResponse>;
  /** Chapter titles and fact names (world pack). */
  loadWorld(): Promise<WorldNames>;
}

export interface WorldNames {
  chapters: ReadonlyMap<number, string>;
  facts: ReadonlyMap<string, string>;
}

export const EMPTY_NAMES: WorldNames = { chapters: new Map(), facts: new Map() };

export function nameOf(names: WorldNames, factId: string): string {
  return names.facts.get(factId) ?? factLabel(factId);
}

/** Names for characters, places and objects (events and rules have none; they fall back to their id). */
export function worldNames(
  pack: { characters: readonly Named[]; places: readonly Named[]; objects: readonly Named[] },
  chapters: readonly { chapter: number; title: string }[],
): WorldNames {
  const facts = new Map<string, string>();
  for (const f of [...pack.characters, ...pack.places, ...pack.objects]) facts.set(f.id, f.name);
  return { chapters: new Map(chapters.map((c) => [c.chapter, c.title])), facts };
}
interface Named {
  id: string;
  name: string;
}

/** The app's book source: `window.ce.getPassage` / `getWorld` over IPC. */
export function ipcBookSource(worldId: string): BookSource {
  return {
    worldId,
    getPassage: (chapter, start, end, context) =>
      window.ce.getPassage({ worldId, chapter, start, end, context }),
    async loadWorld() {
      const { pack, chapters } = await window.ce.getWorld(worldId);
      return worldNames(pack, chapters);
    },
  };
}
