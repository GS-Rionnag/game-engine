---
name: game-template-pixi
description: "The PixiJS 8 template: project layout, how defineGame wires the sim, rules and view.scene, building the stage once and redrawing it from a read-only store, Graphics and Text in the v8 API, HUD, sound, and what the kit has switched off."
---

# Game template: PixiJS

The game is built on **PixiJS 8.23**. The kit owns the boot (it creates the `Application`), the fixed 60 Hz loop, input,
sound and the tester API. Pixi's tickers never run the game: the kit renders the stage only when a frame is drawn. You
write a pure simulation plus a scene that mirrors it.

## 1. Layout

```
src/main.ts            defineGame(...) once: wires sim and view.scene                      (coder)
src/game/sim.ts        Sim type, FIELD, init(rng), update(s, input, ctx), entities, hud    (coder)
src/game/rules.ts      won(s) and lost(s): the win and lose checks game.json names         (coder)
src/render/scene.ts    createScene(app) once, drawScene(s) every rendered frame            (coder)
src/ui/hud.ts          createHud(app), drawHud(s): Pixi Text from src/text and ce.world    (coder)
src/text/strings.ts    STRINGS: every player-facing line                                   (scribe)
src/audio/sfx.ts       sfx.*(): ZzFX sound cues, called from the view                      (sound)
src/assets/manifest.ts ASSETS: static imports of asset files (empty: art is code)          (artist)
src/ce/**              the kit: index.ts (the API), adapter.ts, register.ts, world-data.ts (engine, read-only)
```

Owners in brackets are the usual split; your MODULE section says which paths are yours. Keep these files and names. Import
the kit only from its public entry (`"../ce"`, or `"./ce"` in `main.ts`) and Pixi by name:
`import { type Application, Container, Graphics, Text } from "pixi.js"`.

## 2. The starter game

The template seeds a tiny working game: arrow keys move a box onto a goal. It shows every pattern below. Replace it with
the designed game; leave no starter code or strings behind.

## 3. `src/main.ts`

```ts
import { defineGame } from "./ce";
import { entities, hud, init, timers, update } from "./game/sim";
import { createScene, drawScene } from "./render/scene";

defineGame({ init, update, entities, hud, timers, view: { scene: { create: createScene, draw: drawScene } } });
```

The starter exports no `timers`; add it when the game has scheduled hazards. `defineGame` runs once at module load. Never
create an `Application`, call `app.init`, start a ticker or attach input yourself. The kit calls your hooks:

- `create(app, game)`: once, after Pixi is up and before frame 0. `app` is the live `Application`.
- `draw(s, frame)`: before every rendered frame, with the read-only store.
- `reset(s)` (optional): after the game resets to frame 0, to rebuild engine-side state from the fresh store.

## 4. The simulation

`src/game/sim.ts` and `src/game/rules.ts` are the same on every engine: a JSON store built by `init(rng)`, changed only
by `update(s, input, ctx)`, read by `entities`, `hud`, `timers`, and pure `won`/`lost` checks. See `ours/tester-api` for the
hooks and `ours/input-camera-loop` for movement, collision and camera patterns.

- `input.isDown(a)`, `pressed(a)`, `released(a)`, `held()` with the design's action ids. There is no mouse position.
- `ctx.frame`, `ctx.dt` (`1/60`), `ctx.rng` (`next`, `float`, `int`, `pick`, `shuffle`), `ctx.emit(type, data)`.

## 5. The scene (`src/render/scene.ts`)

```ts
import { type Application, Container, Graphics } from "pixi.js";
import { FIELD, type Sim } from "../game/sim";

let k = 1;                                         // world units -> pixels
let world: Container | undefined;
let hero: Graphics | undefined;

export function createScene(app: Application): void {
  k = Math.min(app.screen.width / FIELD.width, app.screen.height / FIELD.height);
  const ground = new Graphics().rect(0, 0, FIELD.width * k, FIELD.height * k).fill(0x1d2330);
  hero = new Graphics().rect(0, 0, 24 * k, 24 * k).fill(0x5fc9a8);   // drawn once, moved below
  world = new Container();
  world.addChild(ground, hero);
  app.stage.addChild(world);
}

export function drawScene(s: Readonly<Sim>): void {
  if (hero === undefined) return;
  hero.position.set(s.player.x * k, s.player.y * k);
}
```

- **PixiJS 8 Graphics:** build a shape, then fill or stroke it: `.rect(x, y, w, h)`, `.circle(x, y, r)`,
  `.roundRect(x, y, w, h, r)`, `.poly([x0, y0, x1, y1, ...])`, then `.fill(color)` or `.fill({ color, alpha })` and
  `.stroke({ width, color })`. `beginFill`, `drawRect`, `lineStyle` and `endFill` are v7 and do not exist.
- **Draw once, move every frame.** Build a `Graphics` per thing in `create` and change its `position`, `scale`,
  `rotation`, `alpha` and `visible` in `draw`. A shape that really changes every frame may `clear()` and redraw, but keep
  that to a few objects.
- **Many similar things** (bullets, tiles): turn one drawn `Graphics` into a texture once
  (`app.renderer.generateTexture(g)`) and show it with `Sprite`s from a pool keyed by entity id.
- **Layers:** a `Container` per layer (background, world, actors, effects, HUD), added in that order. Move the world
  container for the camera; keep the HUD container still.
- **Read-only.** `draw` never writes the store. Motion comes from the store and the frame number; visual-only randomness
  uses `ce.cosmetic.next()`.
- Camera: keep its position in the store (computed in `update`) and apply it in `draw`: `world.position.set(-cx * k, -cy * k)`.
- The `pixijs` skill is the full v8 reference; read the part you need with `kit_read`.

## 6. HUD and text (`src/ui/hud.ts`)

Create `new Text({ text: "", style: { fontFamily: "sans-serif", fontSize: 16, fill: "#e8ecf4" } })` objects once, add
them to the HUD container, and set `.text` in `drawHud`. Lines come from `STRINGS`, names from `ce.world.name(slug)`.
The kit reads every visible Text, BitmapText and HTMLText with its bounds each frame for the Inspector and the critics:
keep text inside the screen with a margin. Set `.text` only when it changes (Pixi rebuilds the texture on each change).

## 7. What the kit switched off

- **Tickers never run the game.** Never call `ticker.start`, `Ticker.shared.start`, `app.start`, or add game logic with
  `ticker.add`: these are traps that make the game ineligible for proof. Per-frame drawing goes in `draw`.
- **No input of your own.** No pointer or keyboard listeners: the store gets input only through `update`'s `input`.
- **Sound** is the `sfx` cues from `src/audio/sfx.ts` (ZzFX through `ce.sound`), played from `draw` when the view sees a
  change (keep the last seen value in a module variable). Pixi has no sound of its own here.
- **No loading by URL.** `Assets.load` with a path does not work; art is drawn in code, and approved files come from
  static imports (`ours/art-direction`).

## 8. Physics

The design's `physics` is `none` or `rapier2d`. Use `none`: hand-written movement and box collision in `update` are exact,
small and easy for testers to read. Rapier 2D needs an asynchronous start (`RAPIER.init()`) and a game has no hook that
waits for one before frame 0. If the design names `rapier2d`, write the physics by hand anyway and say so in your report.

## 9. Checklist

- `defineGame` once; no `Application`, ticker, loop, listener or timer of your own.
- The store is JSON, built fully in `init`, changed only in `update`; the scene mirrors it and never writes it.
- Graphics use the v8 API; objects are created once and pooled; text stays on screen; sounds fire on seen changes.
- `entities` lists the player first (id `player`); `hud` has the numbers that matter; scheduled hazards are in `timers`.
- `build_check` is clean.
