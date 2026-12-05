import type { DialogueNode } from "@ce/contracts";
import { evalCondition } from "./conditions";
import { applyToState, type GameState } from "./state";

type Choice = NonNullable<DialogueNode["choices"]>[number];

/** The node the open dialogue is on, if any. */
export function currentNode(state: GameState): DialogueNode | undefined {
  if (!state.dialogue) return undefined;
  const { characterId, nodeId } = state.dialogue;
  return state.blueprint.dialogue
    .find((g) => g.characterId === characterId)
    ?.nodes.find((n) => n.id === nodeId);
}

/** The choices of the current node whose `requires` hold. `choose(i)` indexes this list. */
export function visibleChoices(state: GameState): Choice[] {
  return (currentNode(state)?.choices ?? []).filter(
    (c) => !c.requires || evalCondition(c.requires, state),
  );
}

/** Opens a character's dialogue at its start node. Undefined if they have none. */
export function startDialogue(state: GameState, characterId: string): GameState | undefined {
  const graph = state.blueprint.dialogue.find((g) => g.characterId === characterId);
  if (!graph?.nodes.some((n) => n.id === graph.start)) return undefined;
  return { ...state, dialogue: { characterId, nodeId: graph.start }, notice: null };
}

function goTo(state: GameState, nextId: string | undefined): GameState {
  const characterId = state.dialogue?.characterId;
  const exists =
    characterId !== undefined &&
    nextId !== undefined &&
    state.blueprint.dialogue
      .find((g) => g.characterId === characterId)
      ?.nodes.some((n) => n.id === nextId);
  return { ...state, dialogue: exists ? { characterId, nodeId: nextId } : null };
}

/** Follows the node's `next`. A node with visible choices must be answered with `choose`. */
export function advanceDialogue(state: GameState): GameState {
  const node = currentNode(state);
  if (!node) return state;
  if (visibleChoices(state).length > 0) return state;
  return { ...goTo(state, node.next), notice: null };
}

/** Picks the `index`-th visible choice: applies its effects, then moves to its target node. */
export function chooseOption(state: GameState, index: number): GameState {
  const choice = visibleChoices(state)[index];
  if (!choice) return state;
  const withEffects = applyToState(state, choice.effects ?? []);
  return goTo(withEffects, choice.next);
}
