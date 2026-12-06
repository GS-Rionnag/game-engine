import type { Action, GameState } from "../core";

export type Panel = "notebook" | "accuse";
/** Which part of the UI owns the keyboard right now. */
export type UiMode = "world" | "dialogue" | Panel | "ended";

export type Intent =
  | { kind: "action"; action: Action }
  /** Interact with what is in front, falling back to taking the exit underfoot. */
  | { kind: "interact" }
  | { kind: "panel"; panel: Panel }
  | { kind: "close" }
  | { kind: "select"; delta: -1 | 1 }
  | { kind: "selectIndex"; index: number }
  | { kind: "confirm" }
  | { kind: "restart" }
  /** After a wrong accusation: reopen the case with the clues found so far. */
  | { kind: "resume" }
  /** After a wrong accusation: an explicit opt-in to see the culprit and motive. */
  | { kind: "reveal" };

export function uiMode(state: GameState, panel: Panel | null): UiMode {
  if (state.outcome !== "playing") return "ended";
  if (state.dialogue) return "dialogue";
  return panel ?? "world";
}

const MOVES: Record<string, Action> = {
  ArrowUp: { type: "move", dir: "up" },
  ArrowDown: { type: "move", dir: "down" },
  ArrowLeft: { type: "move", dir: "left" },
  ArrowRight: { type: "move", dir: "right" },
};

/** 1-9 as a zero-based index; undefined for any other key. */
function digit(key: string): number | undefined {
  return /^[1-9]$/.test(key) ? Number(key) - 1 : undefined;
}

/**
 * Which intent, if any, the owner of the keyboard gives to `key`. Input outside the owner's
 * keys is ignored (null), so a panel or dialogue swallows movement. `endingChoice` is set after a
 * wrong accusation, when the ending offers "keep investigating" and "reveal the answer".
 */
export function routeKey(
  mode: UiMode,
  key: string,
  opts: { endingChoice?: boolean } = {},
): Intent | null {
  const k = key.length === 1 ? key.toLowerCase() : key;
  switch (mode) {
    case "world": {
      const move = MOVES[k];
      if (move) return { kind: "action", action: move };
      if (k === "e" || k === " ") return { kind: "interact" };
      if (k === "c") return { kind: "panel", panel: "notebook" };
      if (k === "a") return { kind: "panel", panel: "accuse" };
      return null;
    }
    case "dialogue": {
      if (k === " " || k === "Enter") return { kind: "action", action: { type: "advance" } };
      const index = digit(k);
      return index === undefined ? null : { kind: "action", action: { type: "choose", index } };
    }
    case "notebook":
      return k === "c" || k === "Escape" ? { kind: "close" } : null;
    case "accuse": {
      if (k === "Escape" || k === "a") return { kind: "close" };
      if (k === "ArrowUp") return { kind: "select", delta: -1 };
      if (k === "ArrowDown") return { kind: "select", delta: 1 };
      if (k === "Enter") return { kind: "confirm" };
      const index = digit(k);
      return index === undefined ? null : { kind: "selectIndex", index };
    }
    case "ended":
      if (opts.endingChoice) {
        if (k === "Enter" || k === " ") return { kind: "resume" };
        return k === "r" ? { kind: "reveal" } : null;
      }
      return k === "Enter" || k === " " ? { kind: "restart" } : null;
  }
}
