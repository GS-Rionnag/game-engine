// The game's entry: define the game once. The kit boots it (with game.json's controls and win/lose checks) after
// this module runs; never boot or loop yourself. Three.js template: `view.scene` builds meshes once and moves them
// to match the sim before each rendered frame; the HUD is canvas text on a texture over the 3D view.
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
