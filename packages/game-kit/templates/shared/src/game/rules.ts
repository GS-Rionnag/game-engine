// Win and lose rules: pure predicates over a frozen copy of the sim. `game.json` names them (`winCheck`, `loseCheck`),
// and the kit checks them after every tick; the proof must reach a win this way.
import type { Sim } from "./sim";

/** Starter rule: the box has reached the goal. */
export function won(s: Readonly<Sim>): boolean {
  return s.reached;
}
