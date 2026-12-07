/* Drives the Burrow pump (./burrow-pump.ts) from rAF: events fold at most once a frame, and a timer sleeps until the
   next due time (a hidden window runs no frames, so nothing folds while it is away; the pump catches up after). */
import { useCallback, useEffect, useRef, useState } from "react";
import type { BurrowAction } from "../../burrow/model/burrow-state";
import {
  type BurrowEventSource,
  type BurrowPump,
  type BurrowView,
  createBurrowPump,
  freshView,
} from "./burrow-pump";

export interface BurrowEvents extends BurrowView {
  /** UI actions the reducer takes directly (no buffering): a retired or done bot that left. */
  act: (action: BurrowAction) => void;
}

export function useBurrowEvents(source: BurrowEventSource, reduced: boolean): BurrowEvents {
  const [view, setView] = useState<BurrowView>(freshView);
  const reducedRef = useRef(reduced);
  reducedRef.current = reduced;
  const pumpRef = useRef<BurrowPump | null>(null);

  useEffect(() => {
    // A new source is a new stream: start from nothing.
    const pump = createBurrowPump(() => reducedRef.current);
    pumpRef.current = pump;
    setView(pump.view());
    let raf = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let alive = true;

    const frame = (now: number) => {
      raf = 0;
      if (!alive) return;
      if (pump.frame(now)) setView(pump.view());
      schedule(now);
    };

    // rAF when something is due now; a timer only to sleep until the next due time. A hidden window runs no frames,
    // so nothing folds while it is away; the first frames back catch up (see the pump).
    function schedule(now: number) {
      if (!alive || raf !== 0) return;
      clearTimeout(timer);
      timer = undefined;
      const due = pump.nextDueAt(now);
      if (due === undefined) return;
      const wait = due - now;
      if (wait <= 8) raf = requestAnimationFrame(frame);
      else
        timer = setTimeout(() => {
          raf = raf || requestAnimationFrame(frame);
        }, wait - 4);
    }

    const unsubscribe = source((e) => {
      pump.push(e, performance.now());
      schedule(performance.now());
    });
    return () => {
      alive = false;
      unsubscribe();
      cancelAnimationFrame(raf);
      clearTimeout(timer);
      pumpRef.current = null;
    };
  }, [source]);

  const act = useCallback((action: BurrowAction) => {
    const pump = pumpRef.current;
    if (pump?.act(action)) setView(pump.view());
  }, []);

  return { ...view, act };
}
