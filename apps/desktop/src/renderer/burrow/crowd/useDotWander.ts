import { useEffect, useRef } from "react";
import { createRng, type Vec } from "./crowd-sim";
import {
  allStill,
  planWanderCells,
  type Reach,
  stepWander,
  syncWanderers,
  type WanderDot,
  type Wanderer,
  type WanderField,
} from "./wander";

export interface DotWanderOptions {
  /** The Dots that may drift: idle and napping ones, by Dot id (the id `DotStage` knows), each with its rest place. */
  dots: readonly WanderDot[];
  field: WanderField;
  reach: Reach;
  /**
   * The map `DotStage` reads every frame (`positions`). The loop writes the drifting Dots' points into it, in place;
   * Dots not in `dots` are never touched, so a Dot given an order simply leaves the loop and the screen's own target
   * (its work spot) takes over, the swarm gliding it there from wherever it had drifted to.
   */
  positions: Map<string, Vec>;
  /** Reduced motion: no wandering at all. Every Dot stands at its rest place, written once. */
  reduced: boolean;
  paused?: boolean;
  seed?: number;
}

const dotsSignature = (dots: readonly WanderDot[]) =>
  dots.map((d) => `${d.id}|${d.home.x}|${d.home.y}|${d.mood ?? "idle"}`).join(";");
const fieldSignature = (f: WanderField) => JSON.stringify([f.bounds, f.keepOut]);

function write(positions: Map<string, Vec>, id: string, p: Vec): void {
  const at = positions.get(id);
  if (at) {
    at.x = p.x;
    at.y = p.y;
  } else positions.set(id, { x: p.x, y: p.y });
}

/**
 * One rAF loop that drifts idle Dots gently inside private cells (see wander.ts). It runs only while something can
 * move: it stops when the tab is hidden, when `paused`, under reduced motion, and when no Dot has room to drift.
 * Cells are planned again only when the Dots, their rest places or the keep-out rects change, never per frame.
 */
export function useDotWander(opts: DotWanderOptions): void {
  const latest = useRef(opts);
  latest.current = opts;
  const walkers = useRef<Wanderer[]>([]);
  const { reduced, paused, positions } = opts;
  const dotsKey = dotsSignature(opts.dots);
  const fieldKey = fieldSignature(opts.field);

  // biome-ignore lint/correctness/useExhaustiveDependencies: dotsKey and fieldKey are content signatures of latest.current; they are the restart triggers.
  useEffect(() => {
    const { dots, field, reach, seed } = latest.current;
    const rng = createRng(seed ?? 29);
    const cells = planWanderCells(dots, field, reach);

    if (reduced) {
      walkers.current = [];
      for (const d of dots) write(positions, d.id, d.home);
      return;
    }
    walkers.current = syncWanderers(walkers.current, dots, cells, rng);
    for (const w of walkers.current) write(positions, w.id, w.pos);
    if (paused || allStill(cells)) return;

    let raf = 0;
    let last: number | null = null;
    const frame = (now: number) => {
      raf = 0;
      // The first frame after a stop has no previous timestamp: assume one 60 Hz frame.
      const dt = last === null ? 1000 / 60 : now - last;
      last = now;
      walkers.current = stepWander(walkers.current, cells, dt, rng);
      for (const w of walkers.current) write(positions, w.id, w.pos);
      raf = requestAnimationFrame(frame);
    };
    const start = () => {
      if (raf !== 0 || document.hidden) return;
      last = null;
      raf = requestAnimationFrame(frame);
    };
    const onVisibility = () => {
      if (document.hidden) {
        cancelAnimationFrame(raf);
        raf = 0;
      } else start();
    };
    document.addEventListener("visibilitychange", onVisibility);
    start();
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      cancelAnimationFrame(raf);
      raf = 0;
    };
  }, [dotsKey, fieldKey, reduced, paused, positions]);
}
