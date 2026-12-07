// The game's entry: define the game once. The kit boots it (with game.json's controls and win/lose checks) after
// this module runs; never boot or loop yourself. PixiJS template: `view.scene` builds the stage once and redraws it
// to match the sim before each rendered frame (Pixi's tickers never run the game).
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
