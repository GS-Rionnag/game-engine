import { useEffect, useRef, useState } from "react";
import type { LiveModel } from "../../lib/live-build/model";
import { pacingFor, pendingSteps } from "../../lib/live-build/pacing";

const FLUSH_FADE_MS = 200;

/**
 * The presentation cursor (DESIGN.md 4.2): the model is always current, the screen reveals it one visual step at a
 * time. Returns the seq the screen shows up to, and whether a burst is being applied at once (cross-fade).
 */
export function usePacedCursor(
  model: LiveModel,
  paced = true,
): { cursor: number; flushing: boolean } {
  const [cursor, setCursor] = useState(() => (paced ? -1 : model.lastSeq));
  const [flushing, setFlushing] = useState(false);
  const lastStepAt = useRef(0);

  // A new build (seq counter restarted) resets the cursor.
  const current = Math.min(model.lastSeq, cursor);

  useEffect(() => {
    if (!paced) {
      setCursor(model.lastSeq);
      return;
    }
    if (current !== cursor) {
      setCursor(current);
      return;
    }
    const pending = pendingSteps(model.steps, cursor);
    if (pending.length === 0) {
      if (cursor < model.lastSeq) setCursor(model.lastSeq);
      return;
    }
    const { delayMs, flush } = pacingFor(pending.length);
    if (flush) {
      lastStepAt.current = performance.now();
      setFlushing(true);
      setCursor(model.lastSeq);
      return;
    }
    const wait = Math.max(0, delayMs - (performance.now() - lastStepAt.current));
    const timer = setTimeout(() => {
      lastStepAt.current = performance.now();
      setCursor(pending[0] as number);
    }, wait);
    return () => clearTimeout(timer);
  }, [model, cursor, current, paced]);

  useEffect(() => {
    if (!flushing) return;
    const t = setTimeout(() => setFlushing(false), FLUSH_FADE_MS);
    return () => clearTimeout(t);
  }, [flushing]);

  return { cursor: paced ? current : model.lastSeq, flushing };
}
