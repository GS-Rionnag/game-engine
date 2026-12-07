---
name: genre-top-down
description: "Top-down exploration and action games: 8-way movement, tile or room maps, sliding collision, keys and doors, simple enemy states, and win and lose patterns."
---

# Genre: top-down

For games seen from above: dungeon crawls, collect-and-escape, stealth, light adventure. Read `ours/game-design-core` first.
The starter template is already a top-down box moving to a goal; extend it rather than replace its layout.

## Verbs and actions

`up`, `down`, `left`, `right`, plus one or two of `interact`, `attack`, `dash`. No cursor aiming: face the last movement
direction and attack that way. Keyboard defaults: arrows and WASD for movement, `Space` or `KeyE` for the main action.

## Movement

- Read direction: `dx = right - left`, `dy = down - up` using `isDown`. If both are non-zero, multiply by 0.7071 so diagonals
  are not faster.
- Speed 120 to 180 u/s (2 to 3 u/tick) for a 24 u character. Optional acceleration of 4 to 6 ticks.
- Store `facing` (a unit step: `{ x: 0, y: 1 }`) so `interact` and `attack` have a direction.

## Collision

Axis-separated AABB against a tile grid, as in `ours/genre-platformer` (move X, resolve, move Y, resolve). This gives
sliding along walls for free. Keep the character box a little smaller than a tile (for example 20 u in a 32 u tile) so doors
and corridors are easy to enter. Never let a per-tick move exceed half a tile.

## Maps and rooms

- Write the map as an array of strings in a coder file (for example `src/game/levels.ts`): `#` wall, `.` floor, `D` door, `K` key,
  `S` start, `E` exit, `e` enemy. Parse it in `init`.
- One screen per room for short games; scroll the camera in the view only for larger maps.
- The exit is reachable. Check it: every key a door needs is reachable before that door. A tester cannot beat an
  unreachable exit.

## Items, doors, interaction

Items live in the store as `{ id, kind, x, y, taken }`. `interact` acts on the nearest thing within 24 u in the facing
direction. A key opens a door and is consumed in the store (`keys: number`). Show what the player holds in the HUD.

## Enemies

Keep enemy logic to three states and put the state in the store:

| State | Behaviour | Changes when |
|---|---|---|
| patrol | walk between two points | player within sight range (160 u, line clear) |
| chase | move toward the player at 70% of player speed | player beyond 240 u for 90 frames, then patrol |
| stunned | no movement for 60 frames | after a hit |

Use `nextChangeFrame` fields for timers. Never let an enemy start adjacent to the player; touching is damage with 60 to 90
frames of invulnerability. Give a visible "alert" cue 20 frames before chase starts.

## State the testers read

```ts
type Sim = {
  player: { x: number; y: number; facing: { x: number; y: number }; hp: number; invulnUntilFrame: number };
  keys: number; room: number; items: { id: string; kind: string; x: number; y: number; taken: boolean }[];
  enemies: { id: string; x: number; y: number; state: "patrol" | "chase" | "stunned"; nextChangeFrame: number }[];
  reached: boolean;
};
```

`entities` returns the player first, then doors, items and enemies with stable ids; `hud` returns `hp`, `keys`, `room`.

## Win and lose

Win: reach `E` (and hold the required items), or collect all `n` items, or defeat the room's guard. Lose (`loseCheck`): `hp <= 0`
with no lives left. With lives left, reset the room inside `update` with the player at its start and keep collected items
taken; once `loseCheck` is true the run ends and `update` stops.

## Pitfalls

- Diagonal speed boost; sticky corners (use a smaller box and axis-separated moves).
- Enemies that never lose the player (add the 240 u leash).
- A key behind its own door. Walk the dependency order when you design the map.
- Pathfinding libraries are unnecessary: patrol points and straight-line chase with wall sliding are enough.
- `physics: none` unless the brief demands bodies.
