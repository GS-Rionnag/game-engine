/**
 * Dataset mode for the Live Build screen: the dataset drawer stands where the book pane was. This file is the
 * DOM-free half of the seam (the anchors that put the threads on the cards live beside the screen, in LiveBuild.tsx).
 *   - Mode: a build whose selected facts are all dataset slugs (no dot), with a dataset loaded.
 *   - Sequences: each `fact.selected` slug becomes one `opened` sequence for the drawer (legacy ids never do).
 *   - Names: every card's display name, for the board and crew.
 */
import type { DatasetWorld } from "@ce/contracts";
import { useEffect, useMemo, useState } from "react";
import { buildDrawer } from "../../burrow/drawer/drawer-model";
import { isSlugId } from "./world-source";

/** What the drawer plays: the latest `dataset.opened`-shaped request. `seq` increases with each pick. */
export interface OpenedSequence {
  slug: string;
  botId: string;
  seq: number;
}

/** The Lorekeeper is the stage that selects facts; the drawer announces "<botId> read <card>". */
const READER = "The Lorekeeper";

interface PickedFact {
  factId: string;
  seq: number;
}

/** True when this build reads the dataset: one is loaded, something was picked, and every pick is a slug. */
export function isDatasetBuild(facts: readonly { factId: string }[], hasDataset: boolean): boolean {
  return hasDataset && facts.length > 0 && facts.every((f) => isSlugId(f.factId));
}

/** One opened sequence per slug pick, in pick order. Legacy dotted ids are ignored. */
export function openedSequences(facts: readonly PickedFact[]): OpenedSequence[] {
  const seen = new Set<string>();
  const out: OpenedSequence[] = [];
  let last = Number.NEGATIVE_INFINITY;
  for (const f of facts) {
    if (!isSlugId(f.factId) || seen.has(f.factId)) continue;
    seen.add(f.factId);
    // The engine's event seq is already increasing; never let a repeat of a seq stall the drawer.
    const seq = Math.max(f.seq, last + 1);
    last = seq;
    out.push({ slug: f.factId, botId: READER, seq });
  }
  return out;
}

/** Display names for every card, in the shape the board and crew already read (`WorldNames.facts`). */
export function datasetFactNames(world: DatasetWorld): ReadonlyMap<string, string> {
  const names = new Map<string, string>();
  for (const [slug, card] of buildDrawer(world).bySlug) names.set(slug, card.name);
  return names;
}

/**
 * Feeds picks to the drawer one per render, so every `seq` reaches it (it queues and paces bursts itself). Picks
 * already made when this mounts are history, not replayed.
 */
export function useOpenedFeed(facts: readonly PickedFact[]): OpenedSequence | undefined {
  const entries = useMemo(() => openedSequences(facts), [facts]);
  const [delivered, setDelivered] = useState(entries.length);
  const shown = Math.min(delivered, entries.length);
  useEffect(() => {
    if (shown < entries.length) setDelivered(shown + 1);
  }, [shown, entries.length]);
  return shown > 0 ? entries[shown - 1] : undefined;
}
