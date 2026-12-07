---
name: genre-puzzle
description: "Grid and logic puzzles (sokoban-likes, match, sliding, switches): turn-based sim on action presses, undo history in the store, guaranteed-solvable levels, and a recorded solution for the proof."
---

# Genre: puzzle

For games where the player thinks and then moves: push-block, sliding tiles, lights-out, match and clear, path and switch
puzzles. Read `ours/game-design-core` first.

## Turn-based on a 60 Hz loop

The kit ticks 60 times a second, but a puzzle changes only when the player acts.

- Apply one move per **press**: `input.pressed("left")`, not `isDown`. A held key must not run away (or add a repeat
  every 8 to 10 frames if the brief wants held movement).
- Accept at most one move per tick. If two directions are pressed the same tick, take the first in a fixed order.
- While an animation plays (a block sliding), either ignore input (store `busyUntilFrame` as an absolute frame) or queue one move.
  Animate in the view from `ce.time.frame()` minus the store's `moveFrame`; the sim already has the final position.

## Actions

Directions or selection (`left`, `right`, `up`, `down`), `confirm` or `rotate`, `undo`, `restart`. No cursor: select cells with
a keyboard cursor stored in the sim (`cursor: { x, y }`). A mouse binding is only a button, not a position.

## State

Plain data, small and complete:

```ts
type Sim = {
  level: number;
  grid: string[];            // one string per row, e.g. "#..B.G#"
  player: { x: number; y: number };
  moves: number;
  history: string[];         // previous states as compact strings, for undo (cap at 200)
  busyUntilFrame: number;
  solved: boolean;
};
```

Undo pops `history` and restores. Restart rebuilds the level from its definition. Store the **level definitions** in a coder
file (`src/game/levels.ts`) as strings, plus the **known solution** of each as an action list for the testers' notes.

## Levels that are always solvable

An unsolvable puzzle cannot be proven. Do one of:

1. **Author by hand with a solution:** write each level with its solution as an action string (`"rrddlu"`), record it in
   `design.md`, and walk it through move by move before you report. Nothing else checks it for you.
2. **Generate backwards:** start from a solved board and apply random **reverse moves** from `ctx.rng` (a seeded generator in
   `init`). The result is solvable by construction, and the number of reverse moves sets the difficulty.
3. For match and clear games: guarantee a legal move exists after every refill; reshuffle with `ctx.rng` when none does.

Never generate by random placement alone.

## Difficulty and pacing

- Level 1 solves in 3 to 6 moves and shows the whole idea. Each level adds one rule or one object.
- A level takes 20 to 90 seconds. Long chains need a visible progress cue (lit switches, counters).
- Hints are cheap: an optional `hint` action that shows the next move for a small cost, or a move counter with a par.
- Tester-friendly: expose the grid in the state so a reader can plan; `hud` returns `moves`, `par`, `level`.

## Win and lose

Win: a predicate over the grid (all targets covered, all lights off, goal reached) after the final level. Lose: usually none
(leave `loseCheck` out); a move limit should reset the level inside `update`, because the run ends for good when a check is
true. Provide `undo` and `restart` so no state is a dead end.

## Pitfalls

- Reading `isDown` for a move (one press becomes ten moves).
- Randomness in the view: use `ce.cosmetic`; use `ctx.rng` only in `init` and `update`.
- Storing derived data (a precomputed solution path) that can disagree with the grid.
- A "deadlock" the game never detects. Detect common dead states (a block in a corner) and offer undo.
- Heavy search (solvers) in `update`; keep per-tick work tiny. A solver, if needed, runs once in `init`.
- `physics: none`.
