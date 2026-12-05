import type { BlueprintObject } from "@ce/contracts";
import { type Dir, tryMove } from "../map";
import { advanceDialogue, chooseOption, startDialogue } from "./dialogue";
import {
  type Action,
  applyToState,
  characterAt,
  DELTAS,
  type GameState,
  placeOf,
  samePos,
  spawnTile,
} from "./state";

function move(state: GameState, dir: Dir): GameState {
  const place = placeOf(state.blueprint, state.placeId);
  if (!place) return state;
  let pos = tryMove(place, state.pos, dir);
  if (characterAt(state.blueprint, state.placeId, pos) !== undefined) pos = state.pos;
  return { ...state, pos, facing: dir, notice: null };
}

/** An inspect/collect object gives its clue; returns undefined if that changes nothing. */
function inspect(state: GameState, obj: BlueprintObject): GameState | undefined {
  if (obj.interaction === "use" || obj.clueId === undefined) return undefined;
  if (state.clues.includes(obj.clueId)) return undefined;
  return applyToState(state, [{ giveClue: obj.clueId }]);
}

function interact(state: GameState): GameState {
  const bp = state.blueprint;
  const d = DELTAS[state.facing];
  const front = { x: state.pos.x + d.x, y: state.pos.y + d.y };

  const who = characterAt(bp, state.placeId, front);
  if (who !== undefined) {
    const talking = startDialogue(state, who);
    if (talking) return talking;
  }
  // The object in front first, then one underfoot.
  for (const tile of [front, state.pos]) {
    for (const obj of bp.objects) {
      if (obj.placeId !== state.placeId || !samePos(obj.tile, tile)) continue;
      const next = inspect(state, obj);
      if (next) return next;
    }
  }
  return state;
}

function useExit(state: GameState): GameState {
  const bp = state.blueprint;
  const here = placeOf(bp, state.placeId);
  const exit = here?.exits.find((e) => samePos(e.at, state.pos));
  const target = exit && placeOf(bp, exit.to);
  if (!target) return state;
  const pos = spawnTile(bp, target, state.placeId);
  if (!pos) return state;
  return { ...state, placeId: target.placeId, pos, notice: null };
}

function accuse(state: GameState, characterId: string): GameState {
  const bp = state.blueprint;
  if (bp.gameType !== "mystery") return state;
  return {
    ...state,
    dialogue: null,
    notice: null,
    outcome: characterId === bp.mystery.culprit ? "won" : "lost",
  };
}

/**
 * The single reducer. Pure: returns a new state (or the same object for an action that
 * changes nothing) and never mutates its input. Once the outcome is decided, everything is ignored.
 * While a dialogue is open only choose/advance/accuse have effect.
 */
export function dispatch(state: GameState, action: Action): GameState {
  if (state.outcome !== "playing") return state;
  if (action.type === "accuse") return accuse(state, action.characterId);
  if (state.dialogue) {
    if (action.type === "choose") return chooseOption(state, action.index);
    if (action.type === "advance") return advanceDialogue(state);
    return state;
  }
  switch (action.type) {
    case "move":
      return move(state, action.dir);
    case "interact":
      return interact(state);
    case "useExit":
      return useExit(state);
    default:
      return state;
  }
}
