// The HUD: text drawn on the canvas from src/text/strings.ts (and world names from `ce.world`, never typed by hand).
// Drawn text reaches the game's text log, so the Inspector checks what the player actually sees.
import { type CanvasDraw, ce } from "../ce";
import type { Sim } from "../game/sim";
import { STRINGS } from "../text/strings";

export function drawHud(s: Readonly<Sim>, d: CanvasDraw): void {
  const { ctx } = d;
  ctx.fillStyle = "#e8ecf4";
  ctx.font = "16px sans-serif";
  ctx.textBaseline = "top";
  ctx.fillText(STRINGS.title, 12, 10);
  ctx.fillText(`${STRINGS.steps}: ${s.steps}`, 12, 32);
  const hero = ce.world.slugs()[0];
  const hint = hero === undefined ? STRINGS.hint : `${ce.world.name(hero)}: ${STRINGS.hint}`;
  ctx.fillText(s.reached ? STRINGS.reached : hint, 12, d.height - 28);
}
