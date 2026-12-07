// Draws the play field. View code only reads the sim (writing it breaks replays; test builds refuse it) and may use
// `ce.cosmetic` for purely visual randomness. Sounds play here, on what the view sees change.
import { sfx } from "../audio/sfx";
import type { CanvasDraw } from "../ce";
import { FIELD, type Sim } from "../game/sim";

const COLORS = { ground: "#1d2330", goal: "#f2c14e", box: "#5fc9a8", edge: "#0e1118" } as const;

let celebrated = false;

export function drawView(s: Readonly<Sim>, d: CanvasDraw): void {
  const { ctx } = d;
  const k = Math.min(d.width / FIELD.width, d.height / FIELD.height);
  ctx.fillStyle = COLORS.ground;
  ctx.fillRect(0, 0, FIELD.width * k, FIELD.height * k);
  ctx.fillStyle = COLORS.goal;
  ctx.fillRect(s.goal.x * k, s.goal.y * k, s.goal.w * k, s.goal.h * k);
  ctx.fillStyle = COLORS.box;
  ctx.fillRect(s.box.x * k, s.box.y * k, s.box.w * k, s.box.h * k);
  ctx.strokeStyle = COLORS.edge;
  ctx.strokeRect(s.box.x * k, s.box.y * k, s.box.w * k, s.box.h * k);
  if (s.reached && !celebrated) sfx.goal();
  celebrated = s.reached;
}
