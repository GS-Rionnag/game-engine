// The HUD: Phaser Text objects showing lines from src/text/strings.ts (and world names from `ce.world`, never typed
// by hand). The kit reads visible Text objects every frame, so the Inspector checks what the player actually sees.
import type Phaser from "phaser";
import { ce } from "../ce";
import type { Sim } from "../game/sim";
import { STRINGS } from "../text/strings";

const STYLE = { fontFamily: "sans-serif", fontSize: "16px", color: "#e8ecf4" } as const;

type Line = Phaser.GameObjects.Text;
let lines: { steps: Line; hint: Line } | undefined;

export function createHud(scene: Phaser.Scene): void {
  scene.add.text(12, 10, STRINGS.title, STYLE);
  lines = {
    steps: scene.add.text(12, 32, "", STYLE),
    hint: scene.add.text(12, scene.scale.height - 28, "", STYLE),
  };
}

export function drawHud(s: Readonly<Sim>): void {
  if (lines === undefined) return;
  lines.steps.setText(`${STRINGS.steps}: ${s.steps}`);
  const hero = ce.world.slugs()[0];
  const hint = hero === undefined ? STRINGS.hint : `${ce.world.name(hero)}: ${STRINGS.hint}`;
  lines.hint.setText(s.reached ? STRINGS.reached : hint);
}
