---
name: input-camera-loop
description: "Coder's guide to the kit's fixed 60 Hz loop and action-based input (isDown, pressed, released), input buffering, frame timers, AABB collision helpers, cameras kept in the sim, and pause and restart patterns."
---

# Input, camera and the loop

How a game runs here, and the patterns that fit it. The kit owns the loop; you write `init`, `update` and a view.

## The loop

Each tick of frame `f`, in this order: the frame's inputs apply, then `update(state, input, ctx)`, then the engine/physics step
(if the template has one), then the win and lose checks on a frozen copy of the state. Ticks are fixed at 60 per second;
`ctx.dt` is always `1/60`. Rendering happens separately and never changes the sim.

- Never start your own loop: no `requestAnimationFrame`, `setTimeout`, `setInterval`, engine tickers or
  `setAnimationLoop`. The build lint refuses them.
- Time is the frame number: `ctx.frame` in `update`, `ce.time.frame()` in the view. A cooldown is an absolute frame:
  `s.readyAtFrame = ctx.frame + 12`; it is ready when `ctx.frame >= s.readyAtFrame`.
- After a win or lose check turns true, `update` is never called again. Death and retry live inside the sim as state.
- Randomness: `ctx.rng` (or `ce.rng`) in `init` and `update` only; `ce.cosmetic` in the view. `Math.random` is refused.
- The state is plain JSON, at most 64 levels deep, with finite numbers. A copy is made for the checks, so keep it small
  (a few KiB to tens of KiB).
- The view's `draw(s, frame)` gets the state and the frame number only. Draw positions straight from the state; there is no
  interpolation value.

## Input

`update` receives an `InputView` over **action ids** from the game's controls (not keys):

| Call | True when |
|---|---|
| `isDown(a)` | the action is held this frame |
| `pressed(a)` | it went up to down this frame (an edge) |
| `released(a)` | it went down to up this frame |
| `held()` | list of held action ids |

A quick tap whose press and release land in the same frame leaves the action up but fires **both** edges, so no tap is lost.
Mouse buttons and gamepad buttons are just more bindings for an action. Pointer position is **not** available. Use `isDown`
for continuous things (move, hold to charge), `pressed` for one-shots (jump, fire once, menu choice).

### Buffering and coyote time

Counters in the state turn tight timing into forgiving timing:

```ts
if (input.pressed("jump")) s.player.jumpBuffer = 6;            // frames the press stays valid
else if (s.player.jumpBuffer > 0) s.player.jumpBuffer--;
s.player.coyote = s.player.onGround ? 6 : Math.max(0, s.player.coyote - 1);
if (s.player.jumpBuffer > 0 && s.player.coyote > 0) {
  s.player.vy = -JUMP_SPEED;
  s.player.jumpBuffer = 0;
  s.player.coyote = 0;
}
```

### Movement

- Direction from two actions: `dx = (input.isDown("right") ? 1 : 0) - (input.isDown("left") ? 1 : 0)`.
- Diagonals: if both axes are non-zero, multiply by 0.7071.
- Acceleration: `vx += (target - vx) * 0.25` toward the target speed, per tick, so starts and stops have weight.
- Held repeat: a menu moves on `pressed`, and repeats every 8 frames after an initial 20 while held.

## Collision (hand-written, in `update`)

```ts
type Rect = { x: number; y: number; w: number; h: number };
const overlaps = (a: Rect, b: Rect): boolean =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
```

- Move on one axis, resolve overlaps on that axis, then the other (see `ours/genre-platformer` and `ours/genre-top-down`).
- Keep each per-tick move below the smallest obstacle's thickness; split large moves into steps.
- For many objects, use a uniform grid: key `Math.floor(x / cell) + "," + Math.floor(y / cell)`, then test only nearby cells.
- Circles: `dx*dx + dy*dy < (r1 + r2)^2`, no square roots.
- Order of operations matters for replays: process entities in array order, and keep the array order stable.

## Cameras

A camera is a point and a zoom the view uses to place things. One rule: **the camera lives in the sim store**,
`s.cam = { x, y }`, updated each tick: `s.cam.x += (target.x - s.cam.x) * 0.12`. Screenshots and text positions at a given
frame are then reproducible. Only purely cosmetic offsets (shake, a small sway) are added in the view, from `ce.cosmetic`.

Clamp the camera to the level bounds. Add a small dead zone (about 20 u) so the camera does not twitch. Lead the player in
their facing direction by 20 to 40 u in fast games. For 3D third-person, place the camera behind the player by a fixed
offset and look at a point slightly above them; keep the offset in constants.

## Pause, restart, game modes

- Pause is a state: `s.paused` toggled by `input.pressed("pause")`; `update` returns early while paused (frames still count).
  Show a pause message from the state.
- Restart: an action that rebuilds the state in place from a `newGame(rng)` function by assigning each field (the `init`
  function can share it). Do not replace the store object.
- Modes: `s.mode` of `"play" | "dialogue" | "menu"`; `update` switches on it. Keep the win and lose checks reading only the state.

## Viewport

The game's viewport is fixed in `game.json` (between 320 x 240 and 3840 x 2160). Keep world units separate from pixels:
the template scales the play field with `k = Math.min(width / FIELD.width, height / FIELD.height)`. Do the same.

## Pitfalls

- `isDown` for a one-shot (a single press fires every tick).
- Counting frames in the view and using them in the sim.
- Letting speeds exceed obstacle thickness (tunnelling).
- Mutating arrays while iterating them.
- Camera position kept in view variables instead of `s.cam`.
- Re-creating objects every tick in hot loops (garbage collection stutter): reuse arrays and objects.
