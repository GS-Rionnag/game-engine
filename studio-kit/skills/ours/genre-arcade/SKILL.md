---
name: genre-arcade
description: "Score-attack and wave games (dodgers, shooters, breakout-likes): waves, spawning from the seeded RNG, lives and invulnerability, a winnable target, and fairness numbers."
---

# Genre: arcade

For short, fast games with a score, waves of hazards and a limited number of lives: dodgers, fixed-screen shooters,
breakout-likes, catch games. Read `ours/game-design-core` first.

## The win rule (important)

Classic arcade games never end. The studio's proof needs a win, so define one:

- **Score target:** `score >= target`, where the target takes about the brief's length (short: 60 to 90 seconds of good play).
- **Survive the clock:** `frame >= surviveUntilFrame` while alive. Simple and easy to test.
- **Clear the waves:** `wave > lastWave`.

A lose is `lives <= 0`. Show the target in the HUD from the start ("Score 40 / 100").

## Verbs and actions

Two to four actions: `left`, `right`, optional `up`, `down`, `fire`. One verb carries the game (move to dodge, or move and
fire). No cursor aiming. A held `fire` auto-repeats on a fixed cooldown (for example every 12 frames) rather than needing
a tap per shot.

## Waves and spawning

- Spawns come from `ctx.rng` inside `update`: `ctx.rng.int(0, lanes - 1)`, `ctx.rng.float(a, b)`, `ctx.rng.pick(list)`.
- Use a wave table, not an endless formula: `[{ at: 0, every: 90, speed: 2 }, { at: 600, every: 70, speed: 2.5 }, ...]`. A tester
  reads the current wave from `hud`.
- Telegraph each spawn for 30 frames (a marker at the edge). Never spawn within 120 u of the player.
- Cap live hazards (for example 40) so the store and the frame cost stay small.
- Difficulty ramps by wave. Each step changes one number (speed, interval, count), never several at once.

## Player and damage

| Name | Value |
|---|---|
| Player speed | 200 to 260 u/s |
| Hitbox for hazards | 60 to 70% of the sprite |
| Lives | 3 (easy 5, hard 1 to 2) |
| Invulnerability after a hit | 60 to 90 frames, shown by blinking |
| Fire cooldown | 10 to 15 frames |
| Pickup magnet or grace | 10 u extra reach |

Hits remove a life and trigger invulnerability. Never remove two lives in one frame.

## State the testers read

```ts
type Sim = {
  player: { x: number; y: number; invulnUntilFrame: number };
  hazards: { id: string; kind: string; x: number; y: number; vx: number; vy: number; w: number; h: number }[];
  shots: { id: string; x: number; y: number }[];
  score: number; lives: number; wave: number; nextSpawnFrame: number; won: boolean;
};
```

Use absolute frames for timers (`invulnUntilFrame`, `nextSpawnFrame`). Return the player first from `entities`; give hazards
and shots stable ids from a counter in the store. `hud` returns `score`, `target`, `lives`, `wave`.

## Feel

Score pops, a short hit-stop on hits (3 frames), and a sound on every score change make a simple game feel alive. See
`ours/game-feel-web`. All of it is cosmetic and must not change the sim.

## Pitfalls

- A score target the best route cannot reach in the brief's length. Compute it: points per second times seconds, minus a
  third for mistakes.
- Spawn patterns that are impossible to dodge. Keep a gap the player can reach with a speed margin of 20%.
- Using `Math.random` or `Date.now`. The build refuses them; use `ctx.rng` and `ctx.frame`.
- Removing items while iterating a list: build a new list or iterate backwards.
- `physics: none`. Circle and box overlap tests are a few lines each.
