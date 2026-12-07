---
name: game-template-phaser
description: "The Phaser 4 template: project layout, how defineGame wires the sim, rules and view.scene, building Phaser objects once and moving them to match a read-only store, HUD text, sound, cameras, optional Arcade or Matter physics, and what the kit has switched off."
---

# Game template: Phaser

The game is built on **Phaser 4.2.1**. The kit owns the boot, the fixed 60 Hz loop, input, sound and the tester API.
Phaser's own loop never runs the game: the kit steps Phaser's scenes once per tick (physics, tweens, animations) and
renders only when a frame is drawn. You write a pure simulation plus a scene that mirrors it.

## 1. Layout

```
src/main.ts            defineGame(...) once: wires sim and view.scene                      (coder)
src/game/sim.ts        Sim type, FIELD, init(rng), update(s, input, ctx), entities, hud    (coder)
src/game/rules.ts      won(s) and lost(s): the win and lose checks game.json names         (coder)
src/render/scene.ts    createScene(scene) once, drawScene(s) every rendered frame          (coder)
src/ui/hud.ts          createHud(scene), drawHud(s): Phaser Text from src/text and ce.world (coder)
src/text/strings.ts    STRINGS: every player-facing line                                   (scribe)
src/audio/sfx.ts       sfx.*(): ZzFX sound cues, called from the view                      (sound)
src/assets/manifest.ts ASSETS: static imports of asset files (empty: art is code)          (artist)
src/ce/**              the kit: index.ts (the API), adapter.ts, register.ts, world-data.ts (engine, read-only)
```

Owners in brackets are the usual split; your MODULE section says which paths are yours. Keep these files and names. Import
the kit only from its public entry (`"../ce"`, or `"./ce"` in `main.ts`) and Phaser as `import Phaser from "phaser"` (or
`import type Phaser from "phaser"` where only types are needed).

## 2. The starter game

The template seeds a tiny working game: arrow keys move a box onto a goal. It shows every pattern below. Replace it with
the designed game; leave no starter code or strings behind.

## 3. `src/main.ts`

```ts
import { defineGame } from "./ce";
import { entities, hud, init, timers, update } from "./game/sim";
import { createScene, drawScene, resetScene } from "./render/scene";

defineGame({
  init,
  update,
  entities,
  hud,
  timers,
  view: { scene: { create: createScene, draw: drawScene, reset: resetScene } },
});
```

The starter exports no `timers` or `resetScene`; add them when the game has scheduled hazards or engine-side state.
`defineGame` runs once at module load. Never create a `Phaser.Game`, a scene class, a loop or an input handler: the kit
boots the game with `game.json`'s controls, viewport, physics and checks, and calls your hooks:

- `create(scene, game)`: once, after Phaser is up and before frame 0. `scene` is the live `Phaser.Scene`.
- `draw(s, frame)`: before every rendered frame, with the read-only store.
- `reset(s)` (optional): after the game resets to frame 0, to rebuild engine-side state from the fresh store.

## 4. The simulation

`src/game/sim.ts` and `src/game/rules.ts` are the same on every engine: a JSON store built by `init(rng)`, changed only
by `update(s, input, ctx)`, read by `entities`, `hud`, `timers`, and pure `won`/`lost` checks. See `ours/tester-api` for the
hooks and `ours/input-camera-loop` for movement, collision and camera patterns.

- `input.isDown(a)`, `pressed(a)`, `released(a)`, `held()` with the design's action ids. There is no mouse position.
- `ctx.frame`, `ctx.dt` (`1/60`), `ctx.rng` (`next`, `float`, `int`, `pick`, `shuffle`), `ctx.emit(type, data)`.
- World units with per-tick speeds; numbers from the design in named constants.

## 5. The scene (`src/render/scene.ts`)

```ts
import type Phaser from "phaser";
import { FIELD, type Sim } from "../game/sim";

let k = 1;                                   // world units -> pixels
let hero: Phaser.GameObjects.Rectangle | undefined;

export function createScene(scene: Phaser.Scene): void {
  k = Math.min(scene.scale.width / FIELD.width, scene.scale.height / FIELD.height);
  scene.add.rectangle(0, 0, FIELD.width * k, FIELD.height * k, 0x1d2330).setOrigin(0, 0);
  hero = scene.add.rectangle(0, 0, 1, 1, 0x5fc9a8).setOrigin(0, 0);
}

export function drawScene(s: Readonly<Sim>): void {
  if (hero === undefined) return;
  hero.setPosition(s.player.x * k, s.player.y * k).setSize(s.player.w * k, s.player.h * k);
}
```

- **Build once, move every frame.** Create game objects in `create` (shapes, graphics, text, images, containers); in
  `draw`, set their position, size, visibility, tint, frame and depth from the store. Do not destroy and recreate objects
  every frame.
- **Things that come and go** (bullets, pickups): keep a pool keyed by the entity id from the store; show, hide or add
  objects in `draw` as ids appear and disappear.
- **Read-only.** `draw` never writes the store. Motion comes from the store and the frame number; visual-only randomness
  uses `ce.cosmetic.next()`. Tweens and particle emitters are fine for looks (the kit steps them each tick), never for
  anything the game's rules read.
- **Do not use Phaser's clock for rules.** `scene.time.addEvent`, `delayedCall` and tween callbacks must not change the
  game; cooldowns and timers are frames in the store.
- **Camera:** keep the camera position in the store (computed in `update`) and apply it in `draw` with
  `scene.cameras.main.setScroll(x * k, y * k)`. Shake and flashes are cosmetic and belong in `draw`.
- **Depth:** `setDepth(n)` orders layers; give background, world, actors and HUD clear bands (0, 10, 20, 100).
- Art: use the Artist's functions when the design lists them (for example drawing into a `scene.add.graphics()` once and
  turning it into a texture). `phaser/graphics-and-shapes`, `phaser/render-textures` and `phaser/sprites-and-images` have
  the API.

## 6. HUD and text (`src/ui/hud.ts`)

Create `scene.add.text(x, y, "", style)` objects once in `createHud`, then `setText(...)` in `drawHud`. Lines come from
`STRINGS`, names from `ce.world.name(slug)`. The kit reads every visible Text and BitmapText with its bounds each frame for
the Inspector and the critics: keep text inside the screen with a margin and give the HUD a high depth and
`setScrollFactor(0)` so a moving camera does not carry it away.

## 7. What the kit switched off

- **Input plugins are off.** Never use `scene.input.keyboard`, pointer events or gamepads: the store gets input only
  through `update`'s `input`.
- **The sound manager is off.** Play sound with the `sfx` cues from `src/audio/sfx.ts` (ZzFX through `ce.sound`), from
  `draw`, when the view sees a change (keep the last seen value in a module variable).
- **Phaser's loop is asleep.** Never call `game.loop.wake/start/step`, `game.step` or `game.headlessStep`: they are traps
  that make the game ineligible for proof.
- **No loader by URL.** `scene.load.*` with a path does not work; assets come from static imports (`ours/art-direction`).

## 8. Physics

The design's `physics` is `none`, `arcade` or `matter`. Prefer `none`: hand-written movement and box collision in
`update` are exact, small and easy for testers to read. If the design chose Arcade or Matter, the kit configures the
physics world (zero world gravity; set gravity per body) and steps it **after** `update` every tick. Then:

- Create bodies in `create` (for example `scene.physics.add.existing(rect)`) and keep them in a small registry module that
  both the scene and the sim import (`src/game/bodies.ts`), keyed by entity id.
- In `update`, first copy each body's position and velocity into the store, then decide (input, rules) and set velocities
  on the bodies. The body moves in the step that follows.
- Implement `reset(s)` to put every body back to the fresh store's values (positions, velocities, enabled flags).
- The store stays the truth for the rules, the HUD and `entities`. The kit hashes the bodies too, so they must replay.
- Read `phaser/physics-arcade` or `phaser/physics-matter` before writing this, and `ours/genre-physics` for constants.

## 9. Checklist

- `defineGame` once; no `Phaser.Game`, scene class, loop, input handler or timer of your own.
- The store is JSON, built fully in `init`, changed only in `update`; the scene mirrors it and never writes it.
- Objects are created once and pooled; text stays on screen; sounds fire on seen changes.
- `entities` lists the player first (id `player`); `hud` has the numbers that matter; scheduled hazards are in `timers`.
- Read `phaser/v3-to-v4-migration` when an API from Phaser 3 memory fails. `build_check` is clean.
