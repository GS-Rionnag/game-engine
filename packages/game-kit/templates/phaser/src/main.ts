// The game's entry: define the game once. The kit boots it (with game.json's controls and win/lose checks) after
// this module runs; never boot or loop yourself. Phaser template: `view.scene` builds Phaser game objects once and
// moves them to match the sim before each rendered frame (Phaser's own loop never runs the game).
import { defineGame } from "./ce";
import { entities, hud, init, update } from "./game/sim";
import { createScene, drawScene } from "./render/scene";

defineGame({
  init,
  update,
  entities,
  hud,
  view: { scene: { create: createScene, draw: drawScene } },
});
