import { currentNode, type GameState, visibleChoices } from "../core";
import { characterAt, DELTAS, placeOf, samePos } from "../core/state";
import { nameIn } from "./names";

export interface DialogueView {
  speaker: string;
  line: string;
  /** Visible choice texts; the n-th is chosen with key n+1. */
  choices: string[];
}

export function dialogueView(state: GameState): DialogueView | null {
  const node = currentNode(state);
  if (!state.dialogue || !node) return null;
  return {
    speaker: nameIn(state.blueprint, state.dialogue.characterId),
    line: node.line,
    choices: visibleChoices(state).map((c) => c.text),
  };
}

/** Collected clues as readable text, in the order found. */
export function notebookView(state: GameState): string[] {
  const bp = state.blueprint;
  return state.clues.map(
    (id) =>
      (bp.gameType === "mystery" ? bp.mystery.clues.find((c) => c.id === id)?.text : undefined) ??
      id,
  );
}

/** Everyone who can be accused: the whole cast except the player. */
export function accuseList(state: GameState): { characterId: string; name: string }[] {
  return state.blueprint.cast
    .filter((c) => c.role !== "player")
    .map((c) => ({ characterId: c.characterId, name: nameIn(state.blueprint, c.characterId) }));
}

/** What Space/E would do right now, mirroring the core's interaction priority. */
export function interactHint(state: GameState): string | null {
  const bp = state.blueprint;
  const d = DELTAS[state.facing];
  const front = { x: state.pos.x + d.x, y: state.pos.y + d.y };
  const who = characterAt(bp, state.placeId, front);
  if (who !== undefined && bp.dialogue.some((g) => g.characterId === who)) {
    return `Talk to ${nameIn(bp, who)}`;
  }
  for (const tile of [front, state.pos]) {
    for (const obj of bp.objects) {
      if (obj.placeId !== state.placeId || !samePos(obj.tile, tile)) continue;
      if (obj.interaction === "use" || obj.clueId === undefined) continue;
      if (state.clues.includes(obj.clueId)) continue;
      return obj.interaction === "collect" ? "Pick up" : "Inspect";
    }
  }
  const exit = placeOf(bp, state.placeId)?.exits.find((e) => samePos(e.at, state.pos));
  return exit ? `Go to ${nameIn(bp, exit.to)}` : null;
}

export interface EndingView {
  won: boolean;
  title: string;
  detail: string;
}

/** The win/lose screen text. `accusedId` is whom the player last accused (the core doesn't keep it). */
export function endingView(state: GameState, accusedId?: string): EndingView | null {
  if (state.outcome === "playing") return null;
  const bp = state.blueprint;
  if (state.outcome === "won") {
    const culprit = bp.gameType === "mystery" ? bp.mystery.culprit : undefined;
    const motive = bp.gameType === "mystery" ? bp.mystery.motive : "";
    const who = culprit ? `${nameIn(bp, culprit)} did it. ` : "";
    return { won: true, title: "Case closed", detail: `${who}${motive}`.trim() };
  }
  const who = accusedId ? `${nameIn(bp, accusedId)} is innocent. ` : "";
  return { won: false, title: "Wrong accusation", detail: `${who}The real culprit got away.` };
}
