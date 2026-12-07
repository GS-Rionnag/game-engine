# ZzFX parameters and recipes

ZzFX is a tiny sound synthesiser (MIT, Frank Force). The kit's copy is `ce.sound.zzfx(...)`: up to 21 numbers in this order.
Pass `undefined` (or fewer arguments) for a default.

| # | Name | Default | Meaning and useful range |
|---|---|---|---|
| 1 | volume | 1 | 0 to 1 (the kit also applies a master gain of 0.3) |
| 2 | randomness | 0.05 | random frequency variation, 0 to 0.2 |
| 3 | frequency | 220 | Hz; 60 to 2000 for most cues |
| 4 | attack | 0 | seconds to fade in; 0 is a hard start (a tiny click is prevented) |
| 5 | sustain | 0 | seconds at full level |
| 6 | release | 0.1 | seconds to fade out |
| 7 | shape | 0 | 0 sine, 1 triangle, 2 sawtooth, 3 tangent (harsh), 4 noise |
| 8 | shapeCurve | 1 | 0 to 3; below 1 squarer, above 1 more pointed |
| 9 | slide | 0 | pitch change in units of 500 Hz per second (positive up) |
| 10 | deltaSlide | 0 | change of the slide over time (curves the pitch) |
| 11 | pitchJump | 0 | Hz added at the jump time (positive up) |
| 12 | pitchJumpTime | 0 | seconds until the pitch jump |
| 13 | repeatTime | 0 | seconds between restarts of the slide and jump (arpeggio, trill) |
| 14 | noise | 0 | 0 to 1, adds noise to the tone |
| 15 | modulation | 0 | frequency modulation, a wobble or buzz |
| 16 | bitCrush | 0 | lo-fi crunch, 0 to 1 |
| 17 | delay | 0 | seconds of echo (adds to the length) |
| 18 | sustainVolume | 1 | level during sustain, 0 to 1 |
| 19 | decay | 0 | seconds to fall from full to `sustainVolume` |
| 20 | tremolo | 0 | volume wobble, 0 to 1 |
| 21 | filter | 0 | positive low-pass, negative high-pass; the magnitude sets the cutoff |

Length in seconds = `attack + decay + sustain + release + delay`.

## Recipes (starting points)

These were checked with the kit's synthesiser for length and pitch direction, not by ear. Adjust frequency, slide and
release to fit the game's family of notes. Put them in `src/audio/sfx.ts` as methods:

```ts
import { ce } from "../ce";

export const sfx = {
  pickup(): void { ce.sound.zzfx(1, 0.05, 880, 0, 0.04, 0.18, 0, 1, 0, 0, 440, 0.06); },
  jump(): void { ce.sound.zzfx(1, 0.05, 300, 0.01, 0.05, 0.15, 0, 1, 3); },
  land(): void { ce.sound.zzfx(0.6, 0.05, 140, 0, 0.02, 0.1, 1, 1, -0.8, 0, 0, 0, 0, 0.1); },
  hit(): void { ce.sound.zzfx(0.8, 0.1, 160, 0, 0.03, 0.2, 4, 1, -2, 0, 0, 0, 0, 0.3, 0, 0, 0, 1, 0, 0, 1200); },
  shoot(): void { ce.sound.zzfx(0.7, 0.05, 900, 0, 0.05, 0.2, 2, 1, -5.6); },
  explosion(): void {
    ce.sound.zzfx(1, 0.1, 90, 0.01, 0.1, 0.5, 4, 1, -0.2, 0, 0, 0, 0, 0.5, 0, 0, 0, 0.8, 0.05, 0, 800);
  },
  powerup(): void { ce.sound.zzfx(1, 0.05, 330, 0.01, 0.1, 0.25, 0, 1, 2, 0, 0, 0, 0.07); },
  click(): void { ce.sound.zzfx(0.5, 0, 1200, 0, 0.005, 0.03, 0, 1); },
  lose(): void { ce.sound.zzfx(1, 0.05, 330, 0.01, 0.2, 0.5, 2, 1, -0.5, 0, 0, 0, 0, 0, 0, 0, 0, 0.8, 0.1); },
  win(): void { ce.sound.zzfx(1, 0.05, 523, 0.01, 0.15, 0.4, 0, 1, 0, 0, 262, 0.08, 0.16); },
};
```

| Recipe | Length | Pitch path |
|---|---|---|
| pickup | 0.22 s | 880 Hz, jumps up 440 Hz after 0.06 s |
| jump | 0.21 s | 300 Hz rising about 1500 Hz per second |
| land | 0.12 s | 140 Hz falling, triangle |
| hit | 0.23 s | noise, low-pass filtered |
| shoot | 0.25 s | 900 Hz falling fast |
| explosion | 0.66 s | noise with low-pass filter |
| powerup | 0.36 s | 330 Hz rising, restarts every 0.07 s (trill) |
| click | 0.035 s | 1200 Hz, tiny |
| lose | 0.81 s | 330 Hz falling slowly |
| win | 0.56 s | 523 Hz, jump up 262 Hz and repeat every 0.16 s |

Tune one thing at a time. If a sound is too harsh, lower the frequency, switch the shape toward sine, or add a low-pass
`filter` (a positive value). If it is too weak, raise `sustain` or `volume`, not `release`.

## Notes (Hz)

C4 262, D4 294, E4 330, F4 349, G4 392, A4 440, B4 494, C5 523, D5 587, E5 659, G5 784, C6 1047. A pentatonic set
(C, D, E, G, A) never clashes. A rising run feels like success, a falling one like failure.

## Edge-triggered playback in a view

```ts
import { sfx } from "../audio/sfx";
let lastScore = 0;
let lastHit = false;
export function playCues(s: Readonly<{ score: number; hitThisTick: boolean }>): void {
  if (s.score > lastScore) sfx.pickup();
  if (s.hitThisTick && !lastHit) sfx.hit();
  lastScore = s.score;
  lastHit = s.hitThisTick;
}
```

Reset the "previous" variables if the game restarts (when the store's frame goes back to 0).

## A bleep loop (optional music)

```ts
import { ce } from "../ce";
const NOTES = [262, 330, 392, 330, 294, 349, 440, 349]; // C major arpeggio walk
let lastBeat = -1;
export function music(on: boolean): void {
  const beat = Math.floor(ce.time.frame() / 30); // one beat every 30 sim frames
  if (beat === lastBeat) return; // the view may run several times per beat (displays above 60 Hz)
  lastBeat = beat;
  if (on) ce.sound.zzfx(0.25, 0, NOTES[beat % NOTES.length], 0, 0.1, 0.2, 1);
}
```

Call it from view code once per rendered frame; it plays only when the beat number changes (edge-triggered). Reset `lastBeat`
to -1 when the game restarts. It is a placeholder rhythm, so keep it quiet and stop it on win and lose.
