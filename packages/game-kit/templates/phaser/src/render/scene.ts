// Builds the Phaser scene once, then moves its objects to match the sim before every rendered frame. View code only
// reads the sim (writing it breaks replays; test builds refuse it) and may use `ce.cosmetic` for purely visual
// randomness. Sounds play here, on what the view sees change.
import type Phaser from "phaser";
import { sfx } from "../audio/sfx";
import { FIELD, type Sim } from "../game/sim";
import { createHud, drawHud } from "../ui/hud";

const COLORS = { ground: 0x1d2330, goal: 0xf2c14e, box: 0x5fc9a8, edge: 0x0e1118 } as const;

type Rect = Phaser.GameObjects.Rectangle;
let shapes: { goal: Rect; box: Rect } | undefined;
/** World units → canvas pixels. */
let k = 1;
let celebrated = false;

export function createScene(scene: Phaser.Scene): void {
  k = Math.min(scene.scale.width / FIELD.width, scene.scale.height / FIELD.height);
  scene.add.rectangle(0, 0, FIELD.width * k, FIELD.height * k, COLORS.ground).setOrigin(0, 0);
  shapes = {
    goal: scene.add.rectangle(0, 0, 1, 1, COLORS.goal).setOrigin(0, 0),
    box: scene.add.rectangle(0, 0, 1, 1, COLORS.box).setOrigin(0, 0).setStrokeStyle(1, COLORS.edge),
  };
  createHud(scene);
}

export function drawScene(s: Readonly<Sim>): void {
  if (shapes === undefined) return;
  shapes.goal.setPosition(s.goal.x * k, s.goal.y * k).setSize(s.goal.w * k, s.goal.h * k);
  shapes.box.setPosition(s.box.x * k, s.box.y * k).setSize(s.box.w * k, s.box.h * k);
  if (s.reached && !celebrated) sfx.goal();
  celebrated = s.reached;
  drawHud(s);
}
