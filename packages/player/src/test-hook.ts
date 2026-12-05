export type PlayerState = {
  placeId: string;
  player: { x: number; y: number };
  ready: boolean;
};

export type GameHook = {
  ready: boolean;
  state(): PlayerState;
  step(ms: number): void;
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
