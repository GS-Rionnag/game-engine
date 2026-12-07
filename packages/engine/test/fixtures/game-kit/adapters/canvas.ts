// Fixture kit (synthetic): the canvas adapter.
import type { GameDef } from "./index";

export const adapter = {
  name: "canvas",
  boot(width: number, def: GameDef<unknown> | null): void {
    if (def && width > 0) def.init();
  },
};
