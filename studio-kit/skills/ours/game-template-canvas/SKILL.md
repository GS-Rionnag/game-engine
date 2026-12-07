---
name: game-template-canvas
description: "The Canvas template: project layout, what each file is for, how defineGame wires the sim, rules, view and HUD, drawing a frame on the 2D context from a read-only store, sound from the view, and how to replace the starter game without breaking replays."
---

# Game template: Canvas

The game is built on the **Canvas** template: the browser's plain 2D drawing surface with no engine. The kit owns the boot,
the fixed 60 Hz loop, input, sound and the tester API. You write a pure simulation and a drawing function.

## 1. Layout

```
src/main.ts            defineGame(...) once: wires sim, rules hooks and the view          (coder)
src/game/sim.ts        Sim type, FIELD, init(rng), update(s, input, ctx), entities, hud    (coder)
src/game/rules.ts      won(s) and lost(s): the win and lose checks game.json names         (coder)
src/render/view.ts     drawView(s, d): draws one frame on the canvas                       (coder)
src/ui/hud.ts          drawHud(s, d): HUD text from src/text and ce.world                  (coder)
src/text/strings.ts    STRINGS: every player-facing line                                   (scribe)
src/audio/sfx.ts       sfx.*(): ZzFX sound cues, called from the view                      (sound)
src/assets/manifest.ts ASSETS: static imports of asset files (empty: art is code)          (artist)
src/ce/**              the kit: index.ts (the API), adapter.ts, register.ts, world-data.ts (engine, read-only)
```

The owners in brackets are the usual split; your MODULE section says which paths are yours. Keep these files and names:
other modules import them. Add new files next to them (`src/game/level.ts`, `src/render/sprites.ts`).

Everything imports the kit from its public entry only: `import { ce, defineGame, type CanvasDraw } from "../ce"` (from
`src/main.ts` it is `"./ce"`).

## 2. The starter game

The template seeds a tiny working game: arrow keys move a box onto a goal (`Sim` has `box`, `goal`, `steps`, `reached`).
It shows every pattern below. Replace it with the designed game; do not leave starter code or strings behind.

## 3. `src/main.ts`

```ts
import { defineGame } from "./ce";
import { entities, hud, init, timers, update } from "./game/sim";
import { drawView } from "./render/view";
import { drawHud } from "./ui/hud";

defineGame({
  init,
  update,
  entities,
  hud,
  timers,
  view: {
    canvas(s, d) {
      drawView(s, d);
      drawHud(s, d);
    },
  },
});
```

The starter exports no `timers`; add it when the game has scheduled hazards. `defineGame` is called exactly once, at
module load. Never boot, loop, or attach input yourself: the kit boots the
definition with `game.json`'s controls and checks. Add `level` and `investigate` here if the sim exports them (see
`ours/tester-api`). The win and lose checks are **not** passed here: `game.json` names them in `src/game/rules.ts`.

## 4. The simulation (`src/game/sim.ts`)

```ts
import type { InputView, Rng, TickCtx } from "../ce";

export const FIELD = { width: 640, height: 360 } as const;   // world units; the view scales them

export type Sim = { player: { x: number; y: number; w: number; h: number; vx: number }; coins: number; mode: "play" | "done" };

export function init(rng: Rng): Sim { /* build the whole starting state; use rng for random layout */ }
export function update(s: Sim, input: InputView, ctx: TickCtx): void { /* one tick: read input, change s */ }
export function entities(s: Readonly<Sim>) { return [{ id: "player", type: "player", ...box(s.player) }, /* … */]; }
export function hud(s: Readonly<Sim>) { return { coins: s.coins }; }
```

- `Sim` is plain JSON. Describe it as a type alias, not a class.
- `input.isDown(a)`, `input.pressed(a)` (went down this frame), `input.released(a)`, `input.held()`; `a` is an action id
  from the design's controls. There is no mouse position.
- `ctx.frame` is the frame being simulated, `ctx.dt` is `1/60`, `ctx.rng` is the seeded RNG (`next`, `float(min, max)`,
  `int(min, max)`, `pick(list)`, `shuffle(list)`), `ctx.emit(type, data)` records an event.
- Work in world units with per-tick speeds (`SPEED = 4` units per tick). Keep numbers from the design in named constants.
- `ours/input-camera-loop` has movement, collision and camera patterns; `ours/game-feel-web` has juice that stays exact.

## 5. Rules (`src/game/rules.ts`)

```ts
import type { Sim } from "./sim";
export function won(s: Readonly<Sim>): boolean { return s.mode === "done" && s.coins >= 5; }
```

Export exactly the names the design's `winCheck` / `loseCheck` give (`won`, `lost` by convention). Pure, no `ce`.

## 6. Drawing (`src/render/view.ts`, `src/ui/hud.ts`)

The kit clears the canvas, then calls `view.canvas(s, d)` once per rendered frame, where `d` is
`{ ctx, width, height, frame }`: the 2D context, the canvas size in pixels and the committed frame.

```ts
import type { CanvasDraw } from "../ce";
import { FIELD, type Sim } from "../game/sim";

export function drawView(s: Readonly<Sim>, d: CanvasDraw): void {
  const k = Math.min(d.width / FIELD.width, d.height / FIELD.height);   // world units -> pixels
  d.ctx.fillStyle = "#1d2330";
  d.ctx.fillRect(0, 0, FIELD.width * k, FIELD.height * k);
  // draw each thing at (x * k, y * k), sized (w * k, h * k)
}
```

- The view **reads** `s` and never writes it. Motion comes from the store and `d.frame` (a bob: `Math.sin(d.frame / 10)`).
  Visual-only randomness (sparkles) uses `ce.cosmetic.next()`.
- Draw from back to front: background, level, items, actors, effects, then the HUD.
- Use the Artist's drawing functions when the design lists them (`drawHero(ctx, x, y, size, frame)`); colours live in
  their module, not in yours.
- Restore what you change: wrap transforms in `ctx.save()` / `ctx.restore()`; reset `globalAlpha`.
- Cheap frames: draw a static background once into an offscreen canvas (`document.createElement("canvas")`) and blit it
  with `drawImage`; avoid creating objects inside loops over many entities.
- `Path2D` takes SVG path strings for detailed shapes; build each once and reuse it.

**Text.** Draw HUD and dialogue with `fillText`, with lines from `STRINGS` and names from `ce.world.name(slug)`. Canvas
text is logged with its box for the Inspector and the critics, so keep every line inside the canvas with a margin
(measure with `ctx.measureText`). Set `font`, `textBaseline` and `fillStyle` before each block.

## 7. Sound

Sound is cosmetic and is played from the view, on a change the view sees: keep the last seen value in a module variable
and play the cue when it changes.

```ts
let lastCoins = 0;
// inside drawView:
if (s.coins > lastCoins) sfx.coin();
lastCoins = s.coins;
```

Never play sound from `update`. Test builds are silent.

## 8. Physics

`physics` in the design is `none` or `planck`. Prefer `none`: hand-written movement and box collision in `update` is
exact, small and easy to test. If the design chose `planck`:

- `import * as planck from "planck"` (the only allowed bare import on Canvas).
- Keep the planck world in a module variable, **rebuild it from scratch in `init`** (the kit calls `init` on every
  reset), and step it in `update` with the fixed step (`world.step(1 / 60)`), never in the view.
- After each step, copy every value the game depends on (positions, velocities, contacts that matter) into the store, so
  the store, the HUD and the entities show the truth.

## 9. Assets

Art is drawn in code by default. When the brief approved image or font files and they are in `assets/`, the Artist imports
them in `src/assets/manifest.ts` and turns them into handles with `ce.assets.*` before frame 0 (`ours/art-direction`).
Never load anything by path or URL.

## 10. Checklist

- `defineGame` once; no loops, timers or clocks anywhere.
- The store is JSON, built fully in `init`, changed only in `update`.
- The view and HUD only read; sounds fire on seen changes.
- `entities` lists the player first (id `player`); `hud` has the numbers that matter; scheduled hazards are in `timers`.
- No starter leftovers. `build_check` is clean.
