// The HUD: Pixi Text objects showing lines from src/text/strings.ts (and world names from `ce.world`, never typed by
// hand). The kit reads visible Text objects every frame, so the Inspector checks what the player actually sees.
import { type Application, Text } from "pixi.js";
import { ce } from "../ce";
import type { Sim } from "../game/sim";
import { STRINGS } from "../text/strings";

const STYLE = { fontFamily: "sans-serif", fontSize: 16, fill: "#e8ecf4" } as const;

let lines: { steps: Text; hint: Text } | undefined;

function line(app: Application, text: string, x: number, y: number): Text {
  const t = new Text({ text, style: STYLE });
  t.position.set(x, y);
  app.stage.addChild(t);
  return t;
}

export function createHud(app: Application): void {
  line(app, STRINGS.title, 12, 10);
  lines = { steps: line(app, "", 12, 32), hint: line(app, "", 12, app.screen.height - 28) };
}

export function drawHud(s: Readonly<Sim>): void {
  if (lines === undefined) return;
  lines.steps.text = `${STRINGS.steps}: ${s.steps}`;
  const hero = ce.world.slugs()[0];
  const hint = hero === undefined ? STRINGS.hint : `${ce.world.name(hero)}: ${STRINGS.hint}`;
  lines.hint.text = s.reached ? STRINGS.reached : hint;
}
