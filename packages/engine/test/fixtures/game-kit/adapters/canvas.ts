// Fixture kit (synthetic): the canvas adapter.
import type { GameDef } from "./index";

export const adapter = {
  name: "canvas",
  boot(width: number, def: GameDef<unknown> | null): void {
    if (def && width > 0) def.init();
  },
};

/** `ce:entry` calls this after main.ts; the fixture's register.ts already booted, so it does nothing. */
export function start(_game: unknown, _checks: unknown): void {}
