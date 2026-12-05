import type { Blueprint, BlueprintPlace, Effect, TilePos } from "@ce/contracts";
import type { Dir } from "../map";
import { applyEffects, type Value } from "./conditions";

type Outcome = "playing" | "won" | "lost";

export type Action =
  | { type: "move"; dir: Dir }
  | { type: "interact" }
  | { type: "choose"; index: number }
  | { type: "advance" }
  | { type: "accuse"; characterId: string }
  | { type: "useExit" };

interface DialogueState {
  readonly characterId: string;
  readonly nodeId: string;
}

/**
 * Everything the game knows. It is plain data: dispatch returns new objects and never mutates.
 * `blueprint` rides along (shared by reference, never changed) so `dispatch(state, action)`
 * needs no second argument.
 */
export interface GameState {
  readonly blueprint: Blueprint;
  readonly placeId: string;
  readonly pos: TilePos;
  /** Direction of the last move attempt (even a blocked one). Interaction uses it. */
  readonly facing: Dir;
  /** Collected clue ids in the order they were found. */
  readonly clues: readonly string[];
  readonly vars: Readonly<Record<string, Value>>;
  readonly dialogue: DialogueState | null;
  readonly outcome: Outcome;
  /** Text of the clue gained by the last action, otherwise null. For the view to flash. */
  readonly notice: string | null;
}

export const DELTAS: Record<Dir, TilePos> = {
  up: { x: 0, y: -1 },
  down: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
};
const DIR_ORDER: readonly Dir[] = ["up", "down", "left", "right"];

export const samePos = (a: TilePos, b: TilePos): boolean => a.x === b.x && a.y === b.y;

export function placeOf(bp: Blueprint, placeId: string): BlueprintPlace | undefined {
  return bp.places.find((p) => p.placeId === placeId);
}

/** The id of the non-player cast member standing on `pos` in `placeId`, if any. */
export function characterAt(bp: Blueprint, placeId: string, pos: TilePos): string | undefined {
  return bp.cast.find((c) => c.role !== "player" && c.placeId === placeId && samePos(c.tile, pos))
    ?.characterId;
}

function walkable(bp: Blueprint, place: BlueprintPlace, pos: TilePos): boolean {
  return (
    place.collision[pos.y]?.[pos.x] === false && characterAt(bp, place.placeId, pos) === undefined
  );
}

/**
 * Where the player appears after taking an exit from `fromPlaceId` into `place`:
 *  1. the tile of the exit in `place` that leads back to `fromPlaceId`, if walkable and free;
 *  2. else a free walkable tile orthogonally next to that exit (order up, down, left, right);
 *  3. else the first free walkable tile in row-major order.
 * Returns undefined only if the place has no free floor at all.
 */
export function spawnTile(
  bp: Blueprint,
  place: BlueprintPlace,
  fromPlaceId: string,
): TilePos | undefined {
  const back = place.exits.find((e) => e.to === fromPlaceId);
  if (back) {
    if (walkable(bp, place, back.at)) return back.at;
    for (const dir of DIR_ORDER) {
      const d = DELTAS[dir];
      const next = { x: back.at.x + d.x, y: back.at.y + d.y };
      if (walkable(bp, place, next)) return next;
    }
  }
  for (let y = 0; y < place.height; y++) {
    for (let x = 0; x < place.width; x++) {
      if (walkable(bp, place, { x, y })) return { x, y };
    }
  }
  return undefined;
}

function clueText(bp: Blueprint, clueId: string): string | undefined {
  if (bp.gameType !== "mystery") return undefined;
  return bp.mystery.clues.find((c) => c.id === clueId)?.text;
}

/** Applies effects to the game state and sets `notice` to the text of the first new clue. */
export function applyToState(state: GameState, effects: readonly Effect[]): GameState {
  const next = applyEffects(state, effects);
  const gained = next.clues.find((id) => !state.clues.includes(id));
  return {
    ...state,
    clues: next.clues,
    vars: next.vars,
    notice: gained === undefined ? null : (clueText(state.blueprint, gained) ?? gained),
  };
}

/** Starts a game at the player's cast position. Throws if the blueprint has no usable player. */
export function createGame(bp: Blueprint): GameState {
  const player = bp.cast.find((c) => c.role === "player");
  if (!player) throw new Error('blueprint has no cast member with role "player"');
  if (!placeOf(bp, player.placeId)) {
    throw new Error(`player's place ${player.placeId} is not one of the blueprint's places`);
  }
  return {
    blueprint: bp,
    placeId: player.placeId,
    pos: player.tile,
    facing: "down",
    clues: [],
    vars: Object.fromEntries(bp.logic.variables.map((v) => [v.name, v.initial])),
    dialogue: null,
    outcome: "playing",
    notice: null,
  };
}
