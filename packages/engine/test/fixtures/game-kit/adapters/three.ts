// Fixture kit (synthetic): the three adapter. Imports nothing from the engine, so the fixture needs no three.js file.
import type { GameDef } from "./index";

export const adapter = {
  name: "three",
  boot(width: number, def: GameDef<unknown> | null): void {
    if (def && width > 0) def.init();
  },
};
