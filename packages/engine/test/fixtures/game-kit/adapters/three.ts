// Fixture kit (synthetic): the three adapter. Imports nothing from the engine, so the fixture needs no three.js file.
import type { GameDef } from "./index";

export const adapter = {
  name: "three",
  boot(width: number, def: GameDef<unknown> | null): void {
    if (def && width > 0) def.init();
  },
};

/** `ce:entry` calls this after main.ts; the fixture's register.ts already booted, so it does nothing. */
export function start(_game: unknown, _checks: unknown): void {}
