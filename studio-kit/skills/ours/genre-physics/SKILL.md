---
name: genre-physics
description: "Games built on physics (launch, stack, roll, swing): when to use an engine and which, constants to design with, determinism limits, tolerant win conditions, and settle detection."
---

# Genre: physics

For games where the verb is physical: launch a ball, stack blocks, roll to a goal, swing on a rope. Read
`ours/game-design-core` first. Use physics only when the brief needs it; most games are simpler and safer with
hand-written motion in `update` (`physics: none`).

## Which physics

The engine pins what is available. `meta.physics` must be one of these for the brief's engine:

| Engine | Options | Pick when |
|---|---|---|
| Phaser | `none`, `arcade`, `matter` | `arcade` for boxes and circles with no rotation; `matter` for rotation, stacking, joints |
| Pixi | `none`, `rapier2d` | `rapier2d` for rigid bodies in 2D |
| Three | `none`, `rapier3d` | `rapier3d` for 3D rigid bodies |
| Canvas | `none`, `planck` | `planck` for 2D rigid bodies (Box2D style) |

Choose the lightest option that supports the verb. Rotation, stacking or joints need a rigid-body engine; everything else
does not.

## How the kit steps physics

- The kit's fixed 60 Hz loop calls `update`, then the template adapter steps the physics once with the fixed dt. Never
  call the engine's own loop, ticker or step: the build lint flags it and the page loses its proof eligibility.
- Game rules stay in the sim store. The adapter feeds the bodies' pose and velocity into the state hash, and the template skill
  in your system prompt says how `update` reads and writes bodies. Keep the authoritative score, ammo and win flags in the store.
- Physics is deterministic for the same seed, inputs and fixed dt, but small changes in constants change everything. Replays
  are exact; players are not. Design for tolerance.

## Constants to design with

Write them in `design.md` and in `meta.physicsConstants` (at most 24, camelCase, numbers only) so no coder invents them.

| Constant | Start with | Notes |
|---|---|---|
| gravity | 600 to 1200 u/s^2 for a 640 x 360 field | high gravity feels heavy and responsive |
| restitution (bounce) | 0.0 to 0.5 | above 0.8 makes things never settle |
| friction | 0.3 to 0.8 | low friction makes stacks slide |
| linear damping | 0.05 to 0.3 | stops endless sliding |
| body sizes | 16 to 48 u | smaller bodies tunnel and jitter |
| max speed | below one body width per tick | avoids tunnelling |

## Design for tolerance

- A winning shot must work over a **window** of inputs, not one exact value. Aim for a success window of at least 10% of the
  input range (for example 6 degrees of launch angle).
- Chaos games (pachinko, big stacks) are not testable. Keep chains short: one launch, one collision, one result.
- Provide a visible **preview** (a trajectory dotted line) or a few free attempts. A tester has limited turns.
- Reset between attempts quickly (`restart` action) and cap attempts (for example 5) so the game can be lost.

## Win conditions: wait until things settle

A win must not flicker on one frame of contact. Require the state to hold for N frames:

```ts
// in update, using store fields only
s.inGoalFrames = ballInGoal ? s.inGoalFrames + 1 : 0;
s.won = s.inGoalFrames >= 30; // half a second
```

Settled stacks: speed below a small threshold for 30 frames. Put the counter in the store and the check in `winCheck`.

## State the testers read

Expose body poses in `entities` (`{ id, type, x, y, w, h }`) from the store copies you update each tick, and the key
numbers in `hud` (`attempts`, `angle`, `power`, `inGoalFrames`). Timers (a fuse) are absolute frames.

## Pitfalls

- Mixing hand-moved and engine-moved positions for the same body.
- Letting objects fall forever: add a floor or kill zone and treat it as a lost attempt.
- Tiny or very fast bodies (tunnelling), and stacked bodies spawned overlapping (explosive jitter).
- Wall-clock timing for fuses or delays: count frames (`ctx.frame`).
- WebAssembly physics (`rapier2d`, `rapier3d`) loads asynchronously: the template handles its startup; do not add your own
  loading code.
