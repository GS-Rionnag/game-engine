# Difficulty and pacing

Numbers are starting points for a 60 Hz sim. Write the final ones into `design.md`; coders do not guess.

## Frames and seconds

| Seconds | Frames | Use |
|---|---|---|
| 0.1 | 6 | coyote time, input buffer |
| 0.25 | 15 | a human reaction; the floor for any reaction demand |
| 0.5 | 30 | minimum telegraph for a new hazard |
| 1 | 60 | a typical hazard cycle step |
| 60 | 3600 | a "short" game's whole length |

## The shape of a game

Teach, test, twist. Every mechanic is introduced where it cannot kill, used where a mistake costs a little, and then
combined with something it has not met.

1. **First 15 seconds:** the player does the core verb and succeeds once. No fail state yet.
2. **First minute:** one pressure, introduced slowly. A first failure is cheap (restart in under 2 seconds, no menu).
3. **Middle:** each level or wave adds exactly one new idea (a hazard, a speed, a rule). Never two at once.
4. **Climax:** the previous ideas combined once, with a clear last obstacle the player can see before they reach it.
5. **End:** the win state stops the sim and shows a line of text. Do not make the player hunt for the last step.

## Length targets (brief `length`)

| Brief | Winning route | Levels or waves | Notes |
|---|---|---|---|
| short | 45 to 90 s of play | 1 to 3 | one mechanic, one twist |
| medium | 2 to 4 minutes | 3 to 6 | two or three mechanics |
| long | 5 to 8 minutes | 6 to 10 | reuse mechanics, add one twist each |

A tester plays through tool calls and has about 80 turns, so keep a winning route legible: no step needs more than a few
seconds of precise timing, and long walks have no hazards.

## Difficulty knobs (brief `difficulty`)

Change numbers, not rules. Put the three sets of values in `design.md`; the brief picks one.

| Knob | easy | normal | hard |
|---|---|---|---|
| Player hit points or lives | 5 | 3 | 1 or 2 |
| Hazard telegraph (frames) | 60 | 40 | 30 (never lower) |
| Enemy speed vs player speed | 50% | 70% | 90% |
| Spawn interval | x1.5 | x1 | x0.7 |
| Forgiveness (coyote, hitbox shrink) | generous: 8 frames, 60% hitbox | 6 frames, 70% | 4 frames, 80% |
| Time limit, if any | x1.5 | x1 | x0.75 |
| Checkpoints | every room | every level | start of level |

## Ramps

- **Linear ramp:** `speed = base + k * elapsedSeconds`, capped. Simple and safe.
- **Stepped ramp (waves):** a wave table in the design: `[{ at: 0, spawnEvery: 90, speed: 1 }, ...]`. Easy to test: the tester
  can read which wave it is in.
- **Rubber band:** after a fail, ease the next attempt a little (more lives, slower first hazard). Do not hide it.
- A ramp never makes the game unwinnable: the hardest moment must still allow a window of at least 30 frames to act.

## Pacing a level

Alternate tension and rest. After a hard section, give 5 to 10 seconds of low pressure (a pickup, a long safe path). Put
rewards just before a difficulty step, not after it. Place the goal in view early (an arrow, a light) so the player always
knows where to go.

## Fairness checks

- Every death has a visible cause, and the player could have seen it coming at least 30 frames earlier.
- No unavoidable damage. No random outcome decides a win unless the player can influence the odds.
- The player is never stuck with no legal move (a softlock). If a level can trap the player, there is a reset action.
- Randomness (spawn positions, loot) comes from `ctx.rng`, is bounded, and cannot spawn on top of the player. Keep a
  minimum distance and a spawn telegraph.
- Restart is fast: one action, no confirmation.
