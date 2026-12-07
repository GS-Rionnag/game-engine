// The game's entry: define the game once. The kit boots it (with game.json's controls and win/lose checks) after
// this module runs; never boot or loop yourself. Canvas template: `view.canvas` draws each frame on a 2D canvas.
import { defineGame } from "./ce";
import { entities, hud, init, update } from "./game/sim";
import { drawView } from "./render/view";
import { drawHud } from "./ui/hud";

defineGame({
  init,
  update,
  entities,
  hud,
  view: {
    canvas(s, d) {
      drawView(s, d);
      drawHud(s, d);
    },
  },
});
