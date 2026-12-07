---
name: game-feel-web
description: "Coder's guide to game feel that keeps replays exact: which effects belong in the sim (hit-stop, shake trauma) and which in the view (particles, squash, flashes), with numbers, easing helpers, and accessible defaults."
---

# Game feel for the web (replay-safe)

"Feel" is response and feedback: the game answers every input and event quickly, clearly and a little exaggerated. In this
studio the sim must stay deterministic, so each effect has a **home**.

## Where an effect lives

| Effect | Home | Why |
|---|---|---|
| Hit-stop (a brief freeze on impact) | sim | it changes timing; the replay must repeat it |
| Screen-shake amount (trauma) | sim number, view offset | the number decays in `update`; the view turns it into pixels |
| Invulnerability blink, cooldown, combo timers | sim | they affect rules |
| Particles, trails, dust | view | cosmetic; use `ce.cosmetic` for randomness |
| Squash and stretch, bobbing, pulses | view | derived from store values and the frame |
| Colour flash, tint, outline | view | derived from a stored frame (`hitFrame`) |
| Camera position and smoothing | sim (`s.cam`); only shake offsets in the view | see `ours/input-camera-loop` |
| Sound | view | see `ours/sound-design` |

View code only **reads** the store. A write from the view throws in test builds. To let the view react to an event, the sim
records **when it happened** as an absolute frame (`s.fx.hitFrame = ctx.frame`), and the view compares it with the last frame
it remembers. The view cannot read the event log.

## Numbers that work (60 Hz)

| Effect | Value |
|---|---|
| Hit-stop, light hit | 3 frames |
| Hit-stop, heavy hit | 6 to 8 frames |
| Shake trauma added, light / heavy | 0.3 / 0.5 (cap at 1) |
| Trauma decay | 1.0 per second (0.0167 per tick) |
| Shake offset | `maxOffset * trauma^2 * noise`, `maxOffset` about 2 to 3% of the screen height |
| Hit flash | 2 to 4 frames of white or a bright tint |
| Anticipation before a big move | 3 to 5 frames |
| Pop on pickup | scale 1 to 1.4 to 1 over 10 to 14 frames |
| Landing squash | scale Y 0.75 for 2 frames, back over 8 |
| UI panel in or out | 8 to 15 frames (ease out in, ease in out) |
| Particles per burst | 6 to 12, life 20 to 30 frames |
| Particle speed | 60 to 180 u/s with gravity 300 to 600 u/s^2 |
| Input to visible response | the same frame (never later than the next) |

## Sim side: hit-stop and trauma

```ts
// In update, before moving anything that should freeze.
if (ctx.frame < s.fx.hitStopUntilFrame) return;         // a frozen world; frames still count
s.fx.trauma = Math.max(0, s.fx.trauma - ctx.dt);         // 1.0 per second
// On impact:
s.fx.hitStopUntilFrame = ctx.frame + 3;
s.fx.hitFrame = ctx.frame;
s.fx.trauma = Math.min(1, s.fx.trauma + 0.3);
```

Keep inputs flowing while frozen if the player can queue a move (buffer it in the store), or the freeze will feel like lag.

## View side: shake, flash, squash, particles

```ts
import { ce } from "../ce";

const shakeOffset = (trauma: number, max: number): { x: number; y: number } => {
  const t = trauma * trauma;
  return { x: max * t * (ce.cosmetic.next() * 2 - 1), y: max * t * (ce.cosmetic.next() * 2 - 1) };
};

const popScale = (frame: number, startFrame: number): number => {
  const t = Math.min(1, (frame - startFrame) / 12);
  return t >= 1 ? 1 : 1 + 0.4 * Math.sin(t * Math.PI);
};
```

Particles are small view-only pools (arrays of `{ x, y, vx, vy, life }`) updated once per rendered frame and cleared on
reset. They never touch the store. Spawn a burst when the remembered `hitFrame` changes, using `ce.cosmetic.next()` for
spread. Cap the pool (for example 200 particles).

## Easing (pure functions you can paste)

```ts
export const easeOutCubic = (t: number): number => 1 - (1 - t) ** 3;
export const easeInOutCubic = (t: number): number => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
export const easeOutBack = (t: number): number => 1 + 2.70158 * (t - 1) ** 3 + 1.70158 * (t - 1) ** 2;
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
```

Drive them from frames: `t = clamp01((frame - startFrame) / durationFrames)`. Never from the wall clock.

## Priorities

1. **Respond to the verb first.** Press jump, the character starts moving that frame; shoot, the shot and a flash appear that
   frame. Then juice the verb: a squash, a puff, a sound.
2. **Make hits readable.** Flash the target, freeze briefly, push it back, make a sound. Make misses quiet.
3. **Reward progress.** Pickups pop, score numbers tick, a milestone gets a bigger cue than a step.
4. **Keep the screen clear.** Particles are short and sparse. Do not hide hazards behind effects.
5. **Rare is bigger.** The more often something happens, the smaller its feedback.

## Accessibility and safety

- Keep shake, flashes and camera kicks **small and short**. No more than three flashes in a second. Never put required
  information in an effect.
- Put every strength in one `FX` constant (`{ shake: 1, flash: 1, particles: 1 }`) so it can be dialled down.
- In 3D games avoid camera sway and field-of-view jolts by default.

## Pitfalls

- Using `Math.random` in an effect: use `ce.cosmetic.next()` (view only) or `ctx.rng` (sim only).
- Starting a timer with `setTimeout`: use frame counters.
- Writing the store from the view to "remember" an effect: keep view memory in module variables, and reset it when the store's
  frame goes back to 0.
- Freezing the sim for more than about 8 frames: it reads as lag.
- Shaking the HUD along with the world: shake the world layer only.
