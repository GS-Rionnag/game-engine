import { useEffect, useRef } from "react";
import {
  type Agent,
  atRest,
  createRng,
  rowsLayout,
  step,
  transformFor,
  type World,
} from "./crowd-sim";

export type CrowdLoopOptions = {
  /**
   * The crowd. Positions seed an agent the first time its id is seen; after that the loop owns position and
   * velocity and only takes `group`, `radius` and `behaviour` from here. Changing a behaviour wakes the loop.
   */
  agents: Agent[];
  world: World;
  /** Bot elements by agent id. Each is moved with `transform: translate3d(...)` and nothing else. */
  refs: Map<string, HTMLElement>;
  /** Reduced motion: no roaming. Bots sit in tidy rows, written once, and the loop never runs. */
  reduced: boolean;
  paused?: boolean;
};

type Sim = {
  agents: Agent[];
  rng: () => number;
  seed: number;
  /** Last transform written per element, so an unchanged value never touches the DOM. */
  written: WeakMap<HTMLElement, string>;
};

/** Write each agent's transform to its element, skipping elements whose rounded value did not change. */
export function writeTransforms(
  agents: readonly Agent[],
  refs: ReadonlyMap<string, HTMLElement>,
  written: WeakMap<HTMLElement, string>,
): void {
  for (const a of agents) {
    const el = refs.get(a.id);
    if (!el) continue;
    const t = transformFor(a.pos);
    if (written.get(el) === t) continue;
    written.set(el, t);
    el.style.transform = t;
  }
}

/** Carry the simulated state across a prop change: known ids keep their position, velocity and mind. */
function mergeAgents(prev: readonly Agent[], incoming: readonly Agent[]): Agent[] {
  const known = new Map(prev.map((a) => [a.id, a]));
  return incoming.map((a) => {
    const old = known.get(a.id);
    return old
      ? { ...old, group: a.group, radius: a.radius, behaviour: a.behaviour }
      : { ...a, pos: { ...a.pos }, vel: { ...a.vel } };
  });
}

// Props that change identity every render must not restart the loop, so the effect keys on content signatures.
const agentsSignature = (agents: readonly Agent[]) =>
  agents.map((a) => `${a.id}|${a.group}|${a.radius}|${JSON.stringify(a.behaviour)}`).join(";");

/**
 * One rAF loop for the whole crowd: `step` plus transform writes, no React renders per frame. It runs only while
 * something can move: it stops when the tab is hidden, when `paused`, in reduced motion, and once every agent is at
 * rest (all asleep or parked). It starts again on the next behaviour change or when the tab returns.
 */
export function useCrowdLoop(opts: CrowdLoopOptions): void {
  const latest = useRef(opts);
  latest.current = opts;
  const sim = useRef<Sim | null>(null);
  const { reduced, paused, refs } = opts;
  const agentsKey = agentsSignature(opts.agents);
  const worldKey = JSON.stringify(opts.world);

  // biome-ignore lint/correctness/useExhaustiveDependencies: agentsKey and worldKey are content signatures of latest.current; they are the restart triggers.
  useEffect(() => {
    const { agents, world } = latest.current;
    if (!sim.current)
      sim.current = {
        agents: [],
        rng: createRng(world.seed),
        seed: world.seed,
        written: new WeakMap(),
      };
    const s = sim.current;
    if (s.seed !== world.seed) {
      s.seed = world.seed;
      s.rng = createRng(world.seed);
    }
    s.agents = mergeAgents(s.agents, agents);

    if (reduced) {
      const rows = rowsLayout(s.agents, world);
      s.agents = s.agents.map((a) => {
        const pos = rows[a.id];
        return pos ? { ...a, pos, vel: { x: 0, y: 0 }, mind: undefined } : a;
      });
      writeTransforms(s.agents, refs, s.written);
      return;
    }

    writeTransforms(s.agents, refs, s.written);
    if (paused) return;

    let raf = 0;
    let last: number | null = null;
    const frame = (now: number) => {
      raf = 0;
      // The first frame after a stop has no previous timestamp: assume one 60 Hz frame.
      const dt = last === null ? 1000 / 60 : now - last;
      last = now;
      s.agents = step(s.agents, world, dt, s.rng);
      writeTransforms(s.agents, refs, s.written);
      if (!atRest(s.agents)) raf = requestAnimationFrame(frame);
    };
    const start = () => {
      if (raf !== 0 || document.hidden || atRest(s.agents)) return;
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
  }, [agentsKey, worldKey, reduced, paused, refs]);
}
