---
name: genre-platformer
description: "Side-view run-and-jump games: gravity and jump numbers, coyote time and input buffering, tile collision, hazards and checkpoints, and a store layout the testers can read."
---

# Genre: platformer

For games where the player runs and jumps through a side-view level to reach a goal. Read `ours/game-design-core` first.
The Designer fixes the numbers; coders read them from `design.md`. Units are world units (u); the starter field is 640 x 360.
Divide a per-second value by 60 for a per-tick value, and by 3600 for an acceleration per tick squared.

## Verbs and actions

`left`, `right`, `jump` (edge-triggered). Optional: `dash`, `down`. Two to four actions. No cursor aiming (`update` sees no
pointer position). Keyboard defaults: `ArrowLeft` / `KeyA`, `ArrowRight` / `KeyD`, `Space` / `ArrowUp` / `KeyW`.

## Numbers that feel right (player about 24 u wide, 32 u tall)

| Name | Value | Per tick |
|---|---|---|
| Run speed | 180 u/s | 3 u/tick |
| Acceleration to run speed | 6 ticks | ease in, not instant |
| Gravity | 1800 u/s^2 | 0.5 u/tick^2 |
| Jump height (hold) | about 80 u | initial velocity -537 u/s, -8.9 u/tick |
| Jump cut (release early) | multiply upward speed by 0.5 once | gives variable height |
| Max fall speed | 600 u/s | 10 u/tick |
| Coyote time | 6 frames | can jump this long after leaving a ledge |
| Jump buffer | 6 frames | a press just before landing still jumps |
| Hitbox shrink for hazards | 70 to 80% of the sprite | forgiveness |

Jump height from physics: `h = v0^2 / (2 g)`. Choose `h` first (3 player heights is a good default), then compute `v0`.
Make the widest gap clearable with at least 20% spare distance: compute it from the numbers and write the check in
`design.md`, so the testers can confirm it later.

## Collision (do it in the sim, not the engine)

Hand-written AABB collision is the most reliable and keeps replays exact:

1. Move on X by `vx`, then resolve overlaps against solid tiles on X only.
2. Move on Y by `vy`, then resolve on Y only. Set `onGround = true` when moving down is blocked.
3. Keep `|vx|` and `|vy|` per tick below the tile size so nothing tunnels through a wall; if a speed can exceed it, split
   the move into steps.
4. One-way platforms: solid only when moving down and the feet were above the top last tick.

Store the level as an array of strings (`"#"` solid, `"^"` spike, `"."` empty, `"S"` start, `"G"` goal) in a coder file such as
`src/game/levels.ts`; build the tile grid in `init`. Do not read the level from the network or the file system.

## State the testers read

```ts
type Sim = {
  player: { x: number; y: number; vx: number; vy: number; onGround: boolean; coyote: number; buffer: number; dead: boolean };
  level: number;
  coins: number;
  hazards: { id: string; x: number; y: number; w: number; h: number; nextToggleFrame?: number }[];
  checkpoint: { x: number; y: number };
};
```

Return the player first from `entities` with id `player`. Hazards that toggle on a schedule expose `nextToggleFrame` as an
absolute frame, and `timers` lists them. Put `coins`, `level` and `dead` in `hud`.

## Level design

- Introduce one thing per screen: a gap, then a spike, then a moving platform, then two together.
- Never require a blind jump. The landing is visible before the takeoff (scroll early, or keep the level one screen wide).
- Put a checkpoint every 20 to 30 seconds of play. Respawn takes under 1 second.
- Safe ground at the start and goal; the goal is visible from the start of each level.
- Collectibles are optional unless the brief makes them the objective; if the win needs `coins >= n`, `n` coins must exist.

## Win and lose

Win: `player` overlaps the goal on the final level (`reached` or `level >= levels.length`). Lose: `dead` and no lives left
(`lives <= 0`), or fall below the level floor. A fall is a death and respawn at the checkpoint, not a freeze.

## Pitfalls

- Reading `input.pressed("jump")` for variable jump height: use `isDown` for the hold and `released` for the cut.
- Using `ctx.dt` for movement and also per-tick numbers: pick one. The sim is fixed 60 Hz, so per-tick numbers are fine.
- Standing still on a moving platform: add the platform's velocity to the rider after moving it.
- Camera: keep it in the sim store (`s.cam`, smoothed in `update`) so a screenshot at a given frame is reproducible; only
  cosmetic offsets such as shake belong in the view (see `ours/input-camera-loop`).
- Physics engines are unnecessary here; use `physics: none`.
