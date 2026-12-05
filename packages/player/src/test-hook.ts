import type { Action } from "./core";

/** What `PlayerHandle.state()` returns. The frame's wire schema is strict: keep exactly these. */
export type PlayerState = {
  placeId: string;
  player: { x: number; y: number };
  ready: boolean;
};

/** The richer snapshot exposed to tests through `window.__GAME__`. */
export type GameSnapshot = PlayerState & {
  facing: "up" | "down" | "left" | "right";
  clues: string[];
  outcome: "playing" | "won" | "lost";
  /** The open dialogue's current node, with its visible choice texts. */
  dialogue: {
    characterId: string;
    nodeId: string;
    speaker: string;
    line: string;
    choices: string[];
  } | null;
  /** Which keyboard owner is active. */
  mode: "world" | "dialogue" | "notebook" | "accuse" | "ended";
  notice: string | null;
};

export type GameHook = {
  ready: boolean;
  state(): GameSnapshot;
  step(ms: number): void;
  /** Applies a core action exactly as the keyboard would. */
  dispatch(action: Action): void;
};

declare global {
  interface Window {
    __GAME__?: GameHook;
  }
}

export function installTestHook(hook: GameHook): () => void {
  window.__GAME__ = hook;
  return () => {
    if (window.__GAME__ === hook) delete window.__GAME__;
  };
}
