import { useLayoutEffect, useMemo, useSyncExternalStore } from "react";
import type { LiveModel } from "../../lib/live-build/model";
import { type Presentation, PresentationQueue } from "../../lib/live-build/pacing";

/**
 * Queues by build id. The Studio swaps the building screen for the reveal's own Live Build the moment
 * `build.completed` arrives, which is milliseconds after the Builder's burst: the queue must outlive that remount so
 * the burst still plays out (and the reveal waits for it). Only the newest build's queue is kept.
 */
const shared = new Map<string, PresentationQueue>();

function queueFor(key: string | null, model: LiveModel): PresentationQueue {
  if (key === null) return new PresentationQueue(model);
  const known = shared.get(key);
  if (known) return known;
  for (const [k, q] of shared) {
    q.dispose();
    shared.delete(k);
  }
  const q = new PresentationQueue(model);
  shared.set(key, q);
  return q;
}

/**
 * The presentation cursor (DESIGN.md 4.2): the model is always current, the screen reveals it one visual step at a
 * time. `paced: false` shows everything at once (static stories, reduced motion, a failed build).
 */
export function usePresentation(
  model: LiveModel,
  key: string | null,
  paced: boolean,
): Presentation & { settled: boolean } {
  // biome-ignore lint/correctness/useExhaustiveDependencies: one queue per build; the model feeds it below
  const queue = useMemo(() => queueFor(key, model), [key]);
  useLayoutEffect(() => {
    queue.update(model, paced);
  }, [queue, model, paced]);
  useLayoutEffect(() => {
    // A private queue (no build id yet) goes with the screen; a shared one may be picked up by the next mount.
    if (key === null) return () => queue.dispose();
  }, [queue, key]);
  const snap = useSyncExternalStore(queue.subscribe, queue.snapshot);
  if (!paced) return { cursor: model.lastSeq, flushing: false, settled: true };
  const cursor = Math.min(snap.cursor, model.lastSeq);
  return { ...snap, cursor, settled: cursor >= model.lastSeq && !snap.flushing };
}
