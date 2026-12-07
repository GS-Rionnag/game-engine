// The HUD: lines from src/text/strings.ts (and world names from `ce.world`, never typed by hand) drawn with
// `fillText` on a canvas that a texture shows over the 3D view, redrawn every rendered frame. Each line is also
// registered with `ce.ui.text`, which gives the Inspector its box; drawn text reaches the game's text log, so the
// Inspector checks what the player actually sees.
import { CanvasTexture, Mesh, MeshBasicMaterial, PlaneGeometry, type Scene } from "three";
import { ce } from "../ce";
import type { Sim } from "../game/sim";
import { STRINGS } from "../text/strings";

/** The overlay the kit draws over the 3D view: canvas pixels, x right, y up, (0, 0) at the bottom-left. */
export type HudStage = { hud: Scene; width: number; height: number };

const FONT_PX = 16;
const LEFT = 12;

let hud: { ctx: CanvasRenderingContext2D; texture: CanvasTexture } | undefined;

export function createHud(stage: HudStage): void {
  const canvas = document.createElement("canvas");
  canvas.width = stage.width;
  canvas.height = stage.height;
  const ctx = canvas.getContext("2d");
  if (ctx === null) throw new Error("this player has no 2D canvas for the HUD");
  const texture = new CanvasTexture(canvas);
  const plane = new Mesh(
    new PlaneGeometry(stage.width, stage.height),
    new MeshBasicMaterial({ map: texture, transparent: true, depthTest: false }),
  );
  plane.position.set(stage.width / 2, stage.height / 2, 0);
  stage.hud.add(plane);
  hud = { ctx, texture };
}

/** Draws one line at the top-left `y` (canvas pixels, y down) and registers it with `ce.ui`. */
function line(id: string, text: string, y: number): void {
  if (hud === undefined) return;
  hud.ctx.fillText(text, LEFT, y);
  const w = hud.ctx.measureText(text).width;
  ce.ui.text(id, text, { x: LEFT, y, w, h: FONT_PX });
}

export function drawHud(s: Readonly<Sim>): void {
  if (hud === undefined) return;
  const { ctx } = hud;
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.fillStyle = "#e8ecf4";
  ctx.font = `${FONT_PX}px sans-serif`;
  ctx.textBaseline = "top";
  const hero = ce.world.slugs()[0];
  const hint = hero === undefined ? STRINGS.hint : `${ce.world.name(hero)}: ${STRINGS.hint}`;
  line("title", STRINGS.title, 10);
  line("steps", `${STRINGS.steps}: ${s.steps}`, 32);
  line("hint", s.reached ? STRINGS.reached : hint, ctx.canvas.height - 28);
  hud.texture.needsUpdate = true;
}
