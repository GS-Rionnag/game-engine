// Builds the Pixi stage once, then redraws it to match the sim before every rendered frame. View code only reads the
// sim (writing it breaks replays; test builds refuse it) and may use `ce.cosmetic` for purely visual randomness.
// Sounds play here, on what the view sees change.
import { type Application, Graphics } from "pixi.js";
import { sfx } from "../audio/sfx";
import { FIELD, type Sim } from "../game/sim";
import { createHud, drawHud } from "../ui/hud";

const COLORS = { ground: 0x1d2330, goal: 0xf2c14e, box: 0x5fc9a8, edge: 0x0e1118 } as const;

let field: Graphics | undefined;
/** World units → canvas pixels. */
let k = 1;
let celebrated = false;

export function createScene(app: Application): void {
  k = Math.min(app.screen.width / FIELD.width, app.screen.height / FIELD.height);
  field = new Graphics();
  app.stage.addChild(field);
  createHud(app);
}

export function drawScene(s: Readonly<Sim>): void {
  if (field === undefined) return;
  field.clear();
  field.rect(0, 0, FIELD.width * k, FIELD.height * k).fill(COLORS.ground);
  field.rect(s.goal.x * k, s.goal.y * k, s.goal.w * k, s.goal.h * k).fill(COLORS.goal);
  field
    .rect(s.box.x * k, s.box.y * k, s.box.w * k, s.box.h * k)
    .fill(COLORS.box)
    .stroke({ width: 1, color: COLORS.edge });
  if (s.reached && !celebrated) sfx.goal();
  celebrated = s.reached;
  drawHud(s);
}
