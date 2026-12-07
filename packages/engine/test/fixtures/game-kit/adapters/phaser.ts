// Fixture kit (synthetic): the phaser adapter, importing the kit's fake engine.
import Phaser from "phaser";
import type { GameDef } from "./index";

export const adapter = {
  name: "phaser",
  boot(width: number, def: GameDef<unknown> | null): void {
    new Phaser.Game({ width, height: width });
    if (def) def.init();
  },
};
