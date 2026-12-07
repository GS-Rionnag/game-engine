---
name: game-template-three
description: "The three.js r187 template: project layout, how defineGame wires the sim, rules and view.scene, mapping a flat or 3D sim onto meshes built once, camera from the store, lights and materials, the canvas-texture HUD with ce.ui.text, sound, and the traps the kit set."
---

# Game template: Three.js

The game is built on **three.js r187** (3D). The kit owns the boot (it creates the renderer, a perspective camera and a
HUD overlay), the fixed 60 Hz loop, input, sound and the tester API. three.js has no loop here: the kit renders the scene
only when a frame is drawn. You write a pure simulation plus a scene that mirrors it.

## 1. Layout

```
src/main.ts            defineGame(...) once: wires sim and view.scene                      (coder)
src/game/sim.ts        Sim type, FIELD, init(rng), update(s, input, ctx), entities, hud    (coder)
src/game/rules.ts      won(s) and lost(s): the win and lose checks game.json names         (coder)
src/render/scene.ts    createScene(stage) once, drawScene(s) every rendered frame          (coder)
src/ui/hud.ts          createHud(stage), drawHud(s): canvas-texture HUD + ce.ui.text       (coder)
src/text/strings.ts    STRINGS: every player-facing line                                   (scribe)
src/audio/sfx.ts       sfx.*(): ZzFX sound cues, called from the view                      (sound)
src/assets/manifest.ts ASSETS: static imports of asset files (empty: art is code)          (artist)
src/ce/**              the kit: index.ts (the API), adapter.ts, register.ts, world-data.ts (engine, read-only)
```

Owners in brackets are the usual split; your MODULE section says which paths are yours. Keep these files and names. Import
the kit only from its public entry (`"../ce"`, or `"./ce"` in `main.ts`) and three by name:
`import { BoxGeometry, Mesh, MeshStandardMaterial } from "three"`. Addons come from `three/addons/<path>` (see
`ours/sandbox-rules` for the list).

## 2. The starter game

The template seeds a tiny working game: arrow keys move a box onto a goal on a ground plane. It shows every pattern
below. Replace it with the designed game; leave no starter code or strings behind.

## 3. `src/main.ts`

```ts
import { defineGame } from "./ce";
import { entities, hud, init, timers, update } from "./game/sim";
import { createScene, drawScene } from "./render/scene";

defineGame({ init, update, entities, hud, timers, view: { scene: { create: createScene, draw: drawScene } } });
```

The starter exports no `timers`; add it when the game has scheduled hazards. `defineGame` runs once at module load. Never
create a renderer, call `requestAnimationFrame` or `renderer.setAnimationLoop`, or attach input yourself. The kit calls:

- `create(stage, game)`: once, before frame 0. `stage` has `scene` (the 3D world), `camera` (a `PerspectiveCamera`,
  50 degree field of view, near 0.1, far 5000), `hud` (an overlay scene in canvas pixels, x right, y up, origin bottom-left),
  `width` and `height`. The template types it as `Stage` in `render/scene.ts`.
- `draw(s, frame)`: before every rendered frame, with the read-only store. The kit then renders `scene`, then `hud` on top.
- `reset(s)` (optional): after the game resets to frame 0, to rebuild engine-side state from the fresh store.

## 4. The simulation

`src/game/sim.ts` and `src/game/rules.ts` are the same on every engine: a JSON store built by `init(rng)`, changed only
by `update(s, input, ctx)`, read by `entities`, `hud`, `timers`, and pure `won`/`lost` checks. See `ours/tester-api` and
`ours/input-camera-loop`; `ours/genre-3d-explore` has 3D scale, speeds and collision.

- Many 3D games keep a **flat sim**: positions on the ground as `x` (right) and `y` (down the field), plus a height when
  something jumps. The starter maps sim `(x, y)` to world `(x, height, y)`. Entities then report `x, y, w, h` on the ground
  and may add `z` (height) and `d` (depth).
- Collision is hand-written in `update`: boxes, circles or a grid on the ground plane. No physics engine is needed for most
  games (section 8).
- Turning is an action (`turn-left`, `turn-right`) that changes a heading angle in the store. There is no mouse look and
  no pointer lock.

## 5. The scene (`src/render/scene.ts`)

```ts
import { AmbientLight, BoxGeometry, DirectionalLight, Mesh, MeshStandardMaterial } from "three";
import type { PerspectiveCamera, Scene } from "three";
import type { Sim } from "../game/sim";
import type { HudStage } from "../ui/hud";

/** As in the starter: the 3D world, its camera and the HUD overlay. */
export type Stage = HudStage & { scene: Scene; camera: PerspectiveCamera };

let hero: Mesh | undefined;

export function createScene(stage: Stage): void {
  stage.scene.add(new AmbientLight(0xffffff, 0.6));
  const sun = new DirectionalLight(0xffffff, 1.2);
  sun.position.set(200, 400, 100);
  stage.scene.add(sun);
  hero = new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial({ color: 0x5fc9a8, flatShading: true }));
  stage.scene.add(hero);
}

export function drawScene(s: Readonly<Sim>): void {
  if (hero === undefined) return;
  hero.scale.set(s.player.w, 24, s.player.h);
  hero.position.set(s.player.x + s.player.w / 2, 12, s.player.y + s.player.h / 2);
}
```

- **Build once, move every frame.** Create geometries, materials and meshes in `create`; in `draw` set `position`,
  `rotation`, `scale` and `visible` from the store. Share one geometry and one material among many meshes; use an
  `InstancedMesh` for hundreds of the same thing. Never create geometries or materials inside `draw`.
- **Lighting:** `MeshBasicMaterial` ignores lights (flat colour, as the starter uses). `MeshStandardMaterial` and
  `MeshLambertMaterial` need lights: an `AmbientLight` or `HemisphereLight` plus one `DirectionalLight` is enough. Skip
  shadows unless the design asks; they are costly.
- **Camera:** compute the camera's position and target in `update` and keep them in the store (a follow camera with
  smoothing is just state). In `draw`: `stage.camera.position.set(...)` then `stage.camera.lookAt(...)`. Add only cosmetic
  shake in the view, from `ce.cosmetic`.
- **Read-only.** `draw` never writes the store. Motion comes from the store and the frame number.
- **Readable scenes:** strong colour contrast between the player, hazards, goals and the ground; a fog
  (`scene.fog = new Fog(color, near, far)`) hides the far edge cheaply.
- `three` is the reference router; `three-core/threejs-geometry`, `-materials`, `-lighting` and `-performance` cover the
  core classes (written for r186; the r187 notes are in their preamble).

## 6. HUD and text (`src/ui/hud.ts`)

three.js has no text object. The template draws HUD lines with `fillText` onto a 2D canvas shown as a `CanvasTexture` on a
plane in `stage.hud`, and registers each line with `ce.ui.text(id, text, { x, y, w, h })` (canvas pixels, y down) so the
Inspector and the critics get its box. Keep that pattern: redraw the canvas in `drawHud`, set `texture.needsUpdate = true`,
call `ce.ui.text` for every line you draw and `ce.ui.clear(id)` for a line you stop showing. Lines come from `STRINGS`,
names from `ce.world.name(slug)`. Keep text inside the canvas with a margin.

## 7. Traps the kit set

- **`renderer.setAnimationLoop` is a trap**: it never runs and makes the game ineligible for proof. So are
  `requestAnimationFrame` and timers. Per-frame drawing goes in `draw`.
- **No input of your own.** No keyboard or pointer listeners, no `OrbitControls` or `PointerLockControls` driving the
  game: the store gets input only through `update`'s `input`.
- **Sound** is the `sfx` cues from `src/audio/sfx.ts` (ZzFX through `ce.sound`), played from `draw` when the view sees a
  change. Not `THREE.Audio`.
- **No loading by URL.** Loaders with paths do not work; models and textures come from static imports when the brief
  approved files (`ours/art-direction`, `three-core/threejs-loaders`). KTX2 and Basis textures are not available.

## 8. Physics

The design's `physics` is `none` or `rapier3d`. Use `none`: hand-written collision on the ground plane is exact and easy
for testers to read. Rapier 3D needs an asynchronous start (`RAPIER.init()`) and a game has no hook that waits for one
before frame 0. If the design names `rapier3d`, write the physics by hand anyway and say so in your report.

## 9. Checklist

- `defineGame` once; no renderer, loop, listener, control or timer of your own.
- The store is JSON, built fully in `init`, changed only in `update`; the scene mirrors it and never writes it.
- Geometries and materials are created once and shared; lights match the materials; the camera comes from the store.
- Every HUD line is drawn on the canvas texture and registered with `ce.ui.text`; sounds fire on seen changes.
- `entities` lists the player first (id `player`); `hud` has the numbers that matter; scheduled hazards are in `timers`.
- `build_check` is clean.
