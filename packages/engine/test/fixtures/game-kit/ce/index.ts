// Fixture kit (synthetic): the smallest public runtime API the build tests need.
export interface GameDef<S> {
  init(): S;
  update(s: S, frame: number): void;
}

let current: GameDef<unknown> | null = null;
const texts: { id: string; text: string }[] = [];

export function defineGame<S>(g: GameDef<S>): GameDef<S> {
  current = g as GameDef<unknown>;
  return g;
}

export function currentGame(): GameDef<unknown> | null {
  return current;
}

export const ce = {
  ui: {
    text(id: string, text: string): void {
      texts.push({ id, text });
    },
  },
  world: {
    name(slug: string): string {
      return slug;
    },
  },
};
