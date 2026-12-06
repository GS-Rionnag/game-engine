import { currentNode, type GameState, visibleChoices } from "../core";
import { characterAt, DELTAS, placeOf, samePos } from "../core/state";
import { castInitials, initials, moodLine, nameIn } from "./names";
import { type FactQuotes, type SourceCard, sourceCards } from "./quote";

export interface DialogueView {
  speakerId: string;
  speaker: string;
  /** The letter on the speaker chip, matching their token on the board. */
  initial: string;
  /** Speech-style traits, else what they are to the case. May be empty. */
  mood: string;
  line: string;
  /** Visible choice texts; the n-th is chosen with key n+1. */
  choices: string[];
  /** "Built on this line" cards: one per fact the node cites. */
  sources: SourceCard[];
}

export function dialogueView(state: GameState, quotes?: FactQuotes): DialogueView | null {
  const node = currentNode(state);
  if (!state.dialogue || !node) return null;
  const bp = state.blueprint;
  const id = state.dialogue.characterId;
  const role = bp.cast.find((c) => c.characterId === id)?.role ?? "";
  return {
    speakerId: id,
    speaker: nameIn(bp, id),
    initial: castInitialOf(state, id),
    mood: moodLine(node.traits, role),
    line: node.line,
    choices: visibleChoices(state).map((c) => c.text),
    sources: node.kind === "fact" ? sourceCards(bp, node.cites, quotes) : [],
  };
}

/** The token letter for a cast member, distinct across the whole cast. */
function castInitialOf(state: GameState, characterId: string): string {
  const cast = state.blueprint.cast;
  const all = castInitials(cast.map((c) => nameIn(state.blueprint, c.characterId)));
  const i = cast.findIndex((c) => c.characterId === characterId);
  return all[i] ?? initials(nameIn(state.blueprint, characterId));
}

export interface NotebookEntry {
  id: string;
  /** 1-based, in the order found. */
  n: number;
  text: string;
  /** Where it turned up: an object or a person. Absent when the plan does not say. */
  source?: { kind: "object" | "character"; name: string };
}

/** Collected clues in the order found. Deliberately omits what each one implies. */
export function notebookEntries(state: GameState): NotebookEntry[] {
  const bp = state.blueprint;
  return state.clues.map((id, i) => {
    const clue = bp.gameType === "mystery" ? bp.mystery.clues.find((c) => c.id === id) : undefined;
    const entry: NotebookEntry = { id, n: i + 1, text: clue?.text ?? id };
    if (clue?.foundAt.objectId) {
      entry.source = { kind: "object", name: nameIn(bp, clue.foundAt.objectId) };
    } else if (clue?.foundAt.characterId) {
      entry.source = { kind: "character", name: nameIn(bp, clue.foundAt.characterId) };
    }
    return entry;
  });
}

export interface Suspect {
  characterId: string;
  name: string;
  initial: string;
}

/** Everyone who can be accused: the whole cast except the player. */
export function accuseList(state: GameState): Suspect[] {
  return state.blueprint.cast
    .filter((c) => c.role !== "player")
    .map((c) => ({
      characterId: c.characterId,
      name: nameIn(state.blueprint, c.characterId),
      initial: castInitialOf(state, c.characterId),
    }));
}

/** Texts of the clues already found that point at this suspect. */
export function supportingClues(state: GameState, characterId: string): string[] {
  const bp = state.blueprint;
  if (bp.gameType !== "mystery") return [];
  return bp.mystery.clues
    .filter((c) => c.implies === characterId && state.clues.includes(c.id))
    .map((c) => c.text);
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
  /** Who it was and why, in a sentence or two. */
  detail: string;
  culprit?: Suspect;
  /** Whom the player accused, on a loss. */
  accused?: { name: string; initial: string };
  clueCount: number;
}

/** The win/lose screen. `accusedId` is whom the player last accused (the core doesn't keep it). */
export function endingView(state: GameState, accusedId?: string): EndingView | null {
  if (state.outcome === "playing") return null;
  const bp = state.blueprint;
  const won = state.outcome === "won";
  const view: EndingView = {
    won,
    title: won ? "Case closed." : "That's not who did it.",
    detail: "",
    clueCount: state.clues.length,
  };
  if (bp.gameType === "mystery") {
    const id = bp.mystery.culprit;
    const name = nameIn(bp, id);
    view.culprit = { characterId: id, name, initial: castInitialOf(state, id) };
    view.detail =
      `${won ? "" : "It was "}${name}${won ? " did it." : "."} ${bp.mystery.motive}`.trim();
  } else if (!won) {
    view.detail = "Not this time.";
  }
  if (!won && accusedId) {
    const name = nameIn(bp, accusedId);
    view.accused = { name, initial: castInitialOf(state, accusedId) };
  }
  return view;
}
