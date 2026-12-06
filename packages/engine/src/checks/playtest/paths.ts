import type { Blueprint } from "@ce/contracts";
import { type Action, createGame, dispatch, type GameState, visibleChoices } from "@ce/player/core";

/**
 * Deterministic playtest, part 1: the step format, replay, and the state-space walk that
 * `shortestWin` and `coverage` share. Every rule comes from the player core's `dispatch`;
 * nothing here re-implements what an action does.
 *
 * Step format (one string per core action, at most 80 chars):
 *   move:up | move:down | move:left | move:right   walk one tile (or bump)
 *   interact                                       talk to / inspect what is in front or underfoot
 *   exit                                           take the exit you stand on (core `useExit`)
 *   advance                                        follow a dialogue line with no visible choices
 *   choose:<i>                                     pick the i-th *visible* choice
 *   accuse:<characterId>                           accuse a non-player cast member
 * In repros a run of identical steps may be written `<step>*<n>` (n ≥ 2); `replay` expands it.
 */

const MAX_STEP = 80;
const DIRS = ["up", "down", "left", "right"] as const;
const DEFAULT_MAX_STATES = 20_000;

export function toStep(action: Action): string {
  const step = ((): string => {
    switch (action.type) {
      case "move":
        return `move:${action.dir}`;
      case "interact":
        return "interact";
      case "useExit":
        return "exit";
      case "advance":
        return "advance";
      case "choose":
        return `choose:${action.index}`;
      case "accuse":
        return `accuse:${action.characterId}`;
    }
  })();
  if (step.length > MAX_STEP) throw new Error(`step longer than ${MAX_STEP} chars: ${step}`);
  return step;
}

/** Parses one step (no `*n` repeat). Undefined if it is not a step. */
export function fromStep(step: string): Action | undefined {
  if (step.length > MAX_STEP) return undefined;
  if (step === "interact") return { type: "interact" };
  if (step === "exit") return { type: "useExit" };
  if (step === "advance") return { type: "advance" };
  const move = /^move:(up|down|left|right)$/.exec(step);
  if (move) return { type: "move", dir: move[1] as (typeof DIRS)[number] };
  const choose = /^choose:(0|[1-9]\d{0,2})$/.exec(step);
  if (choose) return { type: "choose", index: Number(choose[1]) };
  const accuse = /^accuse:(\S+)$/.exec(step);
  if (accuse?.[1]) return { type: "accuse", characterId: accuse[1] };
  return undefined;
}

/** Joins runs of identical steps into `step*n` so long walks fit the 40-step repro cap. */
export function compressSteps(steps: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < steps.length; ) {
    let j = i;
    while (j < steps.length && steps[j] === steps[i]) j++;
    const n = j - i;
    out.push(n > 1 ? `${steps[i]}*${n}` : (steps[i] as string));
    i = j;
  }
  return out;
}

/** The non-accuse actions a player can take in this state, in a fixed order. */
function moves(state: GameState): Action[] {
  if (state.outcome !== "playing") return [];
  if (state.dialogue) {
    const n = visibleChoices(state).length;
    if (n === 0) return [{ type: "advance" }];
    return Array.from({ length: n }, (_, index): Action => ({ type: "choose", index }));
  }
  return [
    ...DIRS.map((dir): Action => ({ type: "move", dir })),
    { type: "interact" },
    { type: "useExit" },
  ];
}

/** Why `action` is not something a player can do here, or undefined if it is. */
function illegal(state: GameState, action: Action): string | undefined {
  if (state.outcome !== "playing") return `the game is already ${state.outcome}`;
  const bp = state.blueprint;
  if (action.type === "accuse") {
    if (bp.gameType !== "mystery") return "only a mystery has accusations";
    const ok = bp.cast.some((c) => c.role !== "player" && c.characterId === action.characterId);
    return ok ? undefined : `${action.characterId} is not a non-player cast member`;
  }
  if (state.dialogue) {
    const n = visibleChoices(state).length;
    if (action.type === "choose") {
      return action.index < n ? undefined : `choice ${action.index} is not one of ${n} visible`;
    }
    if (action.type === "advance") {
      return n === 0 ? undefined : "this line must be answered with a choice";
    }
    return "a dialogue is open";
  }
  if (action.type === "choose" || action.type === "advance") return "no dialogue is open";
  return undefined;
}

export interface ReplayResult {
  /** The state after the last applied step; undefined only if the game could not start. */
  state: GameState | undefined;
  ok: boolean;
  error?: string;
  /** Index (into `steps`) of the step that failed. */
  atStep?: number;
}

/**
 * Plays `steps` through the core from `createGame(bp)`. Stops with `ok: false` at the first
 * step that does not parse, is not offered in the current mode (see `illegal`), or makes the
 * core throw. Bumping a wall or interacting with nothing is legal: a real player can do it.
 */
export function replay(bp: Blueprint, steps: readonly string[]): ReplayResult {
  let state: GameState;
  try {
    state = createGame(bp);
  } catch (e) {
    return { state: undefined, ok: false, error: `the game cannot start: ${message(e)}` };
  }
  for (const [i, raw] of steps.entries()) {
    const rep = /^(.*)\*([2-9]|[1-9]\d{1,2})$/.exec(raw);
    const action = fromStep(rep?.[1] ?? raw);
    if (!action) return { state, ok: false, error: `unknown step "${raw}"`, atStep: i };
    for (let k = 0; k < Number(rep?.[2] ?? 1); k++) {
      const why = illegal(state, action);
      if (why) return { state, ok: false, error: `illegal step "${raw}": ${why}`, atStep: i };
      try {
        state = dispatch(state, action);
      } catch (e) {
        return { state, ok: false, error: `the core threw: ${message(e)}`, atStep: i };
      }
    }
  }
  return { state, ok: true };
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * Canonical state key: everything the rules read, nothing they don't.
 * `place|x,y|facing|dialogue char:node or -|sorted clue ids|sorted var=JSON(value)`.
 * Clue order and the display-only `notice` are left out; outcome is always "playing" here.
 */
function stateKey(s: GameState): string {
  const clues = [...s.clues].sort().join(",");
  const vars = Object.keys(s.vars)
    .sort()
    .map((k) => `${k}=${JSON.stringify(s.vars[k])}`)
    .join(",");
  const d = s.dialogue ? `${s.dialogue.characterId}:${s.dialogue.nodeId}` : "-";
  return `${s.placeId}|${s.pos.x},${s.pos.y}|${s.facing}|${d}|${clues}|${vars}`;
}

/**
 * A win counts only when the clues in hand single out the culprit (they imply the culprit
 * strictly more often than anyone else — the solver's rule) and the core declares the
 * accusation won. Without this every mystery is a one-step lucky guess.
 */
function justifiedWin(state: GameState): boolean {
  const bp = state.blueprint;
  if (bp.gameType !== "mystery") return false;
  const culprit = bp.mystery.culprit;
  const counts = new Map<string, number>();
  for (const c of bp.mystery.clues) {
    if (state.clues.includes(c.id)) counts.set(c.implies, (counts.get(c.implies) ?? 0) + 1);
  }
  const own = counts.get(culprit) ?? 0;
  if (own === 0 || [...counts].some(([id, n]) => id !== culprit && n >= own)) return false;
  return dispatch(state, { type: "accuse", characterId: culprit }).outcome === "won";
}

/** One transition the walk tried: the step and the state index it led to (-1: no change). */
interface Edge {
  step: string;
  to: number;
}

export interface Explored {
  /** Reachable states in breadth-first order; `states[0]` is the start. */
  states: GameState[];
  parent: number[];
  /** The step from `parent[i]` to `states[i]` ("" for the start). */
  via: string[];
  /** Outgoing edges; undefined for a state the bound stopped before expanding. */
  edges: (Edge[] | undefined)[];
  /** Where a justified accusation of the culprit wins right now. */
  canWin: boolean[];
  throws: { from: number; step: string; message: string }[];
  truncated: boolean;
  /** Set when `createGame` itself threw; then `states` is empty. */
  startError?: string;
}

export interface WalkOptions {
  /** Most distinct states to keep (default 20 000). */
  maxStates?: number;
}

/** Breadth-first walk of every state the core can reach, bounded by `maxStates`. Never throws. */
export function explore(bp: Blueprint, opts: WalkOptions = {}): Explored {
  const max = Math.max(1, opts.maxStates ?? DEFAULT_MAX_STATES);
  const out: Explored = {
    states: [],
    parent: [],
    via: [],
    edges: [],
    canWin: [],
    throws: [],
    truncated: false,
  };
  let start: GameState;
  try {
    start = createGame(bp);
  } catch (e) {
    return { ...out, startError: message(e) };
  }
  const index = new Map<string, number>();
  const add = (s: GameState, parent: number, step: string): number => {
    const i = out.states.length;
    index.set(stateKey(s), i);
    out.states.push(s);
    out.parent.push(parent);
    out.via.push(step);
    out.edges.push(undefined);
    out.canWin.push(safe(() => justifiedWin(s)) ?? false);
    return i;
  };
  add(start, -1, "");

  for (let i = 0; i < out.states.length && !out.truncated; i++) {
    const from = out.states[i] as GameState;
    const edges: Edge[] = [];
    for (const action of moves(from)) {
      const step = toStep(action);
      let next: GameState;
      try {
        next = dispatch(from, action);
      } catch (e) {
        out.throws.push({ from: i, step, message: message(e) });
        continue;
      }
      if (next === from) {
        edges.push({ step, to: -1 });
        continue;
      }
      const key = stateKey(next);
      let to = index.get(key);
      if (to === undefined) {
        if (out.states.length >= max) {
          out.truncated = true;
          break;
        }
        to = add(next, i, step);
      }
      edges.push({ step, to: to === i ? -1 : to });
    }
    if (!out.truncated) out.edges[i] = edges;
  }
  return out;
}

function safe<T>(fn: () => T): T | undefined {
  try {
    return fn();
  } catch {
    return undefined;
  }
}

/** The steps from the start to state `i` along the breadth-first tree (so: a shortest path). */
export function pathTo(walk: Explored, i: number): string[] {
  const steps: string[] = [];
  for (let at = i; at > 0; at = walk.parent[at] ?? 0) steps.push(walk.via[at] ?? "");
  return steps.reverse();
}

export interface ShortestWin {
  /** Undefined when no justified win was found: unwinnable unless `truncated`. */
  win?: {
    /** One step per action, ending with the accusation. */
    steps: string[];
    /** Clue ids held at the accusation, sorted. */
    clues: string[];
    /** Fewest clues held at any justified win found. */
    minClues: number;
  };
  /** The bound stopped the walk; a missing win (or a larger minClues) may be the bound's fault. */
  truncated: boolean;
  states: number;
}

/** The Speedrunner's code half: the fewest actions to a justified win, and the fewest clues. */
export function shortestWin(bp: Blueprint, opts: WalkOptions = {}): ShortestWin {
  const walk = explore(bp, opts);
  const base = { truncated: walk.truncated, states: walk.states.length };
  const first = walk.canWin.indexOf(true);
  if (first < 0 || bp.gameType !== "mystery") return base;
  let minClues = Number.POSITIVE_INFINITY;
  walk.canWin.forEach((ok, i) => {
    if (ok) minClues = Math.min(minClues, walk.states[i]?.clues.length ?? minClues);
  });
  const at = walk.states[first] as GameState;
  const accuse = toStep({ type: "accuse", characterId: bp.mystery.culprit });
  return {
    ...base,
    win: { steps: [...pathTo(walk, first), accuse], clues: [...at.clues].sort(), minClues },
  };
}
