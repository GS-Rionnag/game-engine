// Builds the 3D scene once, then moves its meshes to match the sim before every rendered frame. The sim's flat field
// (x right, y down) lies on the ground plane (x, z). View code only reads the sim (writing it breaks replays; test
// builds refuse it) and may use `ce.cosmetic` for purely visual randomness. Sounds play here, on what the view sees
// change.
import {
  BoxGeometry,
  Mesh,
  MeshBasicMaterial,
  type PerspectiveCamera,
  PlaneGeometry,
  type Scene,
} from "three";
import { sfx } from "../audio/sfx";
import { FIELD, type Sim } from "../game/sim";
import { createHud, drawHud, type HudStage } from "../ui/hud";

/** What the kit hands the scene: the 3D world, its camera and the HUD overlay. */
export type Stage = HudStage & { scene: Scene; camera: PerspectiveCamera };

const COLORS = { ground: 0x1d2330, goal: 0xf2c14e, box: 0x5fc9a8 } as const;
const BOX_HEIGHT = 24;
const GOAL_HEIGHT = 2;

let meshes: { goal: Mesh; box: Mesh } | undefined;
let celebrated = false;

const flat = (color: number) => new MeshBasicMaterial({ color });

export function createScene(stage: Stage): void {
  const ground = new Mesh(new PlaneGeometry(FIELD.width, FIELD.height), flat(COLORS.ground));
  ground.rotation.x = -Math.PI / 2;
  ground.position.set(FIELD.width / 2, 0, FIELD.height / 2);
  const unit = new BoxGeometry(1, 1, 1);
  meshes = { goal: new Mesh(unit, flat(COLORS.goal)), box: new Mesh(unit, flat(COLORS.box)) };
  stage.scene.add(ground, meshes.goal, meshes.box);
  stage.camera.position.set(FIELD.width / 2, 430, FIELD.height + 300);
  stage.camera.lookAt(FIELD.width / 2, 0, FIELD.height / 2);
  createHud(stage);
}

/** Places a unit box over a sim rectangle, `h` world units tall. */
function place(m: Mesh, r: Sim["box"], h: number): void {
  m.scale.set(r.w, h, r.h);
  m.position.set(r.x + r.w / 2, h / 2, r.y + r.h / 2);
}

export function drawScene(s: Readonly<Sim>): void {
  if (meshes === undefined) return;
  place(meshes.goal, s.goal, GOAL_HEIGHT);
  place(meshes.box, s.box, BOX_HEIGHT);
  if (s.reached && !celebrated) sfx.goal();
  celebrated = s.reached;
  drawHud(s);
}
