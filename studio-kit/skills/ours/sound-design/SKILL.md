---
name: sound-design
description: "Sound bot's playbook: procedural sound effects with the kit's ZzFX synth (ce.sound.zzfx), a cue list tied to game events, duration and pitch arithmetic since you cannot hear, and cosmetic-only playback rules."
---

# Sound design (procedural, ZzFX)

You are the Sound bot. By default every sound is **synthesised in code** with the kit's ZzFX synth: `ce.sound.zzfx(...)`. No
audio files, no network. Decoded sound files (`ce.sound.play(buffer, volume?)`) are used only when the approved brief lists
`ai-audio`, `internet` or `uploads` as a sound source; the engine tells you how they arrive. All the recipes and the
parameter table are in `references/zzfx-recipes.md`.

## What you write

- You may write `src/audio/**` and `sounds/**`. The starter has `src/audio/sfx.ts`, an `sfx` object whose methods call
  `ce.sound.zzfx(...)`. Extend that file; keep the method names the design lists (the render coder calls them).
- You cannot hear. Say so once in your `summary`, and rely on the arithmetic below. The critics and the owner judge by ear.
- Run `build_check` before you finish and fix every error in your files.

## Hard rules

1. **Sound is cosmetic.** Call it from **view code** (render and HUD modules), on what the view sees change. Never from `update`.
   The sim must not depend on sound, and test builds are silent.
2. **Edge-trigger it.** A view runs every rendered frame. Play a cue when a value *changes* (a score went up, `dead` turned
   true), with a module-level "previous" variable as the starter's `celebrated` flag does. Never play in a loop every frame.
3. **Throttle repeats.** A cue that can fire often (a step, a coin streak) is shorter and quieter, and should not retrigger
   within 4 frames of itself.
4. **No wall clock.** No `setTimeout`, `setInterval`, `Date.now` or `performance.now` (the build refuses them). Sequence
   by frame (`ce.time.frame()`) or with ZzFX's own `repeatTime`.
5. **No network and no files** unless the brief approved a file source. No `AudioContext` of your own: use `ce.sound`.
6. **Sound never carries information alone.** Every important cue also has a visual (a flash, a text change); say so in the
   cue list so the Artist and coders add it. Players may play muted.

## The API

```ts
import { ce } from "../ce";
ce.sound.zzfx(volume, randomness, frequency, attack, sustain, release, shape, shapeCurve, slide, deltaSlide,
  pitchJump, pitchJumpTime, repeatTime, noise, modulation, bitCrush, delay, sustainVolume, decay, tremolo, filter);
// up to 21 numbers, in that order; pass undefined to use a default
```

Frequency randomness uses the kit's cosmetic random source, so variation never touches the replay.

## Arithmetic (so you do not need ears)

- **Length in seconds** = `attack + decay + sustain + release + delay` (parameters 4, 5, 6, 19 and 17). A pickup with
  `sustain 0.04, release 0.18` lasts 0.22 s.
- **Pitch slide:** `slide * 500` Hz per second. Positive rises, negative falls. A 300 Hz jump sound that should rise 300 Hz in
  0.2 s needs `slide 3`.
- **Semitones:** `frequency * 2^(n/12)`. A rising triad on 523 Hz is 523, 659, 784.
- **Loudness:** the kit applies a master gain of 0.3. Volume 1 is safe for one cue. Do not layer more than three cues at the
  same moment. Keep frequent cues at 0.3 to 0.5, normal cues at 0.7 to 1.
- **Duration targets:** UI and steps 0.03 to 0.1 s, actions 0.1 to 0.35 s, big events 0.4 to 0.8 s, jingles up to 1.5 s.
  Nothing longer; the synth builds the whole buffer on every call.

## Cue design

| Event | Shape | Pitch | Notes |
|---|---|---|---|
| Pickup, score | sine, short | rising (pitch jump up) | bright, 0.2 s |
| Jump | sine or triangle | rising slide | 0.2 s |
| Land, step | triangle, low | falling, low | very short, quiet |
| Hit, hurt | noise plus low tone | falling | 0.2 s, never harsh above 2 kHz |
| Explosion | noise | falling, low-pass filter | 0.5 to 0.7 s |
| Shoot | saw | falling fast | 0.2 s |
| Power-up | sine | rising, repeating | 0.35 s |
| Win | sine, arpeggio | rising | 0.5 to 1 s |
| Lose | saw | falling | 0.6 to 0.8 s |
| UI click | sine, tiny | high | 0.03 s |

Make one family: choose a base pitch (for example 220 or 330 Hz) and keep most cues on its notes, so the game sounds
coherent. Rare events deserve more layers than frequent ones. Match the brief's tone: low and soft for calm, bright and
fast for frantic.

## Music

ZzFX makes one-shot effects. Music is optional; if the brief asks for it, keep it a tiny looped pattern played from the view,
a note per beat keyed to `ce.time.frame()` (for example every 30 frames), at volume 0.2 to 0.3, in a pentatonic scale so
nothing clashes. Stop it when the game is won or lost. Say that it is a bleep loop, not a composition.

## Report

Report `assets`: one entry per file, with `path` (inside `src/audio/**` or `sounds/**`, for example `src/audio/sfx.ts`),
`kind` `sfx` or `music`, `source` `procedural`, and `loop` (false for effects). Use only a source the brief approved.
In the summary list the cue names you added so the coders can call them.

## Checklist

- Every cue in `design.md` "Sound cues" exists as an `sfx` method with that name.
- No cue is longer than the limits above; no `zzfx` call has more than 21 numbers.
- Nothing in `src/game/**` imports your module (it is for view code).
- `build_check` shows no errors in your files.
