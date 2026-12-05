import type { Blueprint } from "@ce/contracts";
import { visibleChoices } from "./dialogue";
import { dispatch } from "./reducer";
import { type Action, createGame, type GameState } from "./state";

export interface SolveResult {
  solvable: boolean;
  /** Human-readable problems; empty when solvable. */
  reasons: string[];
  /** A winning action sequence from `createGame`; present only when solvable. */
  path?: Action[];
}

const MAX_STATES = 200_000;
const MOVES: Action[] = [
  { type: "move", dir: "up" },
  { type: "move", dir: "down" },
  { type: "move", dir: "left" },
  { type: "move", dir: "right" },
];

function actionsFor(state: GameState): Action[] {
  if (state.dialogue) {
    const choices = visibleChoices(state);
    if (choices.length === 0) return [{ type: "advance" }];
    return choices.map((_, index): Action => ({ type: "choose", index }));
  }
  return [...MOVES, { type: "interact" }, { type: "useExit" }];
}

function keyOf(s: GameState): string {
  const vars = Object.entries(s.vars)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([k, v]) => `${k}=${String(v)}`)
    .join(",");
  const d = s.dialogue ? `${s.dialogue.characterId}:${s.dialogue.nodeId}` : "-";
  return `${s.placeId}|${s.pos.x},${s.pos.y}|${s.facing}|${vars}|${d}`;
}

/** Breadth-first search for the shortest actions that gain at least one more clue. */
function nextClue(start: GameState): { actions: Action[]; state: GameState } | undefined {
  const seen = new Set([keyOf(start)]);
  const nodes: { state: GameState; parent: number; action?: Action }[] = [
    { state: start, parent: -1 },
  ];
  for (let i = 0; i < nodes.length && nodes.length < MAX_STATES; i++) {
    const node = nodes[i];
    if (!node) break;
    for (const action of actionsFor(node.state)) {
      const state = dispatch(node.state, action);
      if (state === node.state) continue;
      if (state.clues.length > start.clues.length) {
        const actions: Action[] = [action];
        for (let at = i; nodes[at]?.parent !== -1; at = nodes[at]?.parent ?? -1) {
          const a = nodes[at]?.action;
          if (a) actions.unshift(a);
        }
        return { actions, state };
      }
      const key = keyOf(state);
      if (seen.has(key)) continue;
      seen.add(key);
      nodes.push({ state, parent: i, action });
    }
  }
  return undefined;
}

/** Clue ids that some object or dialogue choice can hand out. */
function clueSources(bp: Blueprint): Set<string> {
  const ids = new Set<string>();
  for (const o of bp.objects) if (o.clueId !== undefined) ids.add(o.clueId);
  for (const g of bp.dialogue) {
    for (const n of g.nodes) {
      for (const c of n.choices ?? []) {
        for (const e of c.effects ?? []) if ("giveClue" in e) ids.add(e.giveClue);
      }
    }
  }
  return ids;
}

/** The culprit must be pointed at by strictly more clues than anyone else. */
function implicationReasons(bp: Blueprint & { gameType: "mystery" }): string[] {
  const counts = new Map<string, number>();
  for (const c of bp.mystery.clues) counts.set(c.implies, (counts.get(c.implies) ?? 0) + 1);
  const culprit = bp.mystery.culprit;
  const own = counts.get(culprit) ?? 0;
  if (own === 0) return [`no clue implies the culprit ${culprit}`];
  const rivals = [...counts].filter(([id, n]) => id !== culprit && n >= own).map(([id]) => id);
  return rivals.length
    ? [`clues do not single out the culprit ${culprit}: ${rivals.join(", ")} implied as often`]
    : [];
}

/**
 * Decides whether a mystery can be won, by playing it with the real reducer.
 *
 * Static checks: the culprit is in the cast; the clues point at the culprit more than anyone;
 * every clue has a source. Then a search (BFS per clue, so greedy across clues) walks the real
 * `dispatch` from `createGame` collecting every clue, and finally accuses the culprit.
 * Sound for the path it returns; "unreachable" is exact for monotone gating (hasClue, one-way
 * variable sets) and may be pessimistic for puzzles that must un-set a variable.
 */
export function solve(bp: Blueprint): SolveResult {
  if (bp.gameType !== "mystery") {
    return { solvable: false, reasons: ["only mystery blueprints can be solved"] };
  }
  const reasons: string[] = [];
  const culprit = bp.mystery.culprit;
  if (!bp.cast.some((c) => c.characterId === culprit && c.role !== "player")) {
    reasons.push(`the culprit ${culprit} is not in the cast, so cannot be accused`);
  }
  reasons.push(...implicationReasons(bp));

  const sources = clueSources(bp);
  const required = bp.mystery.clues.map((c) => c.id);
  for (const id of required) {
    if (!sources.has(id)) reasons.push(`clue ${id} has no source (no object or dialogue gives it)`);
  }

  let state: GameState;
  try {
    state = createGame(bp);
  } catch (e) {
    return { solvable: false, reasons: [...reasons, (e as Error).message] };
  }

  const path: Action[] = [];
  const wanted = required.filter((id) => sources.has(id));
  while (wanted.some((id) => !state.clues.includes(id))) {
    const found = nextClue(state);
    if (!found) break;
    path.push(...found.actions);
    state = found.state;
  }
  for (const id of wanted) {
    if (!state.clues.includes(id)) reasons.push(`clue ${id} is unreachable`);
  }

  if (reasons.length === 0) {
    path.push({ type: "accuse", characterId: culprit });
    if (dispatch(state, path[path.length - 1] as Action).outcome !== "won") {
      reasons.push("accusing the culprit did not win the game");
    }
  }
  return reasons.length === 0 ? { solvable: true, reasons, path } : { solvable: false, reasons };
}
