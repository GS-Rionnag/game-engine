/*

ZzFX - Zuper Zmall Zound Zynth v1.4.0 by Frank Force
https://github.com/KilledByAPixel/ZzFX

*/
/*

  ZzFX MIT License

  Copyright (c) 2019 - Frank Force

  Permission is hereby granted, free of charge, to any person obtaining a copy
  of this software and associated documentation files (the "Software"), to deal
  in the Software without restriction, including without limitation the rights
  to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
  copies of the Software, and to permit persons to whom the Software is
  furnished to do so, subject to the following conditions:

  The above copyright notice and this permission notice shall be included in all
  copies or substantial portions of the Software.

  THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
  IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
  FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
  AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
  LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
  OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
  SOFTWARE.

*/

// Vendored from the zzfx npm package 1.4.0 (`ZzFX.js`, `ZZFX.buildSamples`) for the Character Engine game kit
// (plan item 33: procedural sound is the default). Changes from upstream, all outside the synthesis maths:
// - ported to TypeScript: `buildSamples` is the standalone `zzfxSamples(params, random, sampleRate)`;
// - `Math.random()` (frequency randomness) is replaced by an injected `random()` — the game passes its render-only
//   cosmetic RNG, so the kit holds no `Math.random` and sound never touches the sim;
// - no AudioContext is created at module load; `createSound` takes one and plays through a gain node (no
//   StereoPannerNode, no ZZFXSound class, no `getNote`).
// Sound is cosmetic: it never reads or writes the sim store and is muted in test builds.

/** Upstream default. */
export const ZZFX_SAMPLE_RATE = 44100;
/** Upstream default master volume. */
const ZZFX_VOLUME = 0.3;

/**
 * ZzFX `buildSamples`: the samples for one sound. `params` are the usual zzfx parameters, in order: volume,
 * randomness, frequency, attack, sustain, release, shape, shapeCurve, slide, deltaSlide, pitchJump, pitchJumpTime,
 * repeatTime, noise, modulation, bitCrush, delay, sustainVolume, decay, tremolo, filter (missing or `undefined` →
 * upstream defaults).
 */
export function zzfxSamples(
  params: readonly (number | undefined)[],
  random: () => number,
  sampleRate: number = ZZFX_SAMPLE_RATE,
): Float32Array {
  const p = (i: number, d: number): number => {
    const v = params[i];
    return v === undefined ? d : v;
  };
  const volume = p(0, 1);
  const randomness = p(1, 0.05);
  let frequency = p(2, 220);
  let attack = p(3, 0);
  let sustain = p(4, 0);
  let release = p(5, 0.1);
  const shape = p(6, 0);
  const shapeCurve = p(7, 1);
  let slide = p(8, 0);
  let deltaSlide = p(9, 0);
  let pitchJump = p(10, 0);
  let pitchJumpTime = p(11, 0);
  let repeatTime = p(12, 0);
  const noise = p(13, 0);
  let modulation = p(14, 0);
  const bitCrush = p(15, 0);
  let delay = p(16, 0);
  const sustainVolume = p(17, 1);
  let decay = p(18, 0);
  const tremolo = p(19, 0);
  const filter = p(20, 0);

  // init parameters
  const PI2 = Math.PI * 2;
  const abs = Math.abs;
  const sign = (v: number): number => (v < 0 ? -1 : 1);
  slide *= (500 * PI2) / sampleRate / sampleRate;
  const startSlide = slide;
  frequency *= ((1 + randomness * 2 * random() - randomness) * PI2) / sampleRate;
  let startFrequency = frequency;
  let modOffset = 0; // modulation offset
  let repeat = 0; // repeat offset
  let crush = 0; // bit crush offset
  let jump = 1; // pitch jump timer
  let t = 0; // sample time
  let i = 0; // sample index
  let s = 0; // sample value
  let f: number; // wave frequency

  // biquad LP/HP filter
  const quality = 2;
  const w = (PI2 * abs(filter) * 2) / sampleRate;
  const cos = Math.cos(w);
  const alpha = Math.sin(w) / 2 / quality;
  const a0 = 1 + alpha;
  const a1 = (-2 * cos) / a0;
  const a2 = (1 - alpha) / a0;
  const b0 = (1 + sign(filter) * cos) / 2 / a0;
  const b1 = -(sign(filter) + cos) / a0;
  const b2 = b0;
  let x2 = 0;
  let x1 = 0;
  let y2 = 0;
  let y1 = 0;

  // scale by sample rate
  const minAttack = 9; // prevent pop if attack is 0
  attack = attack * sampleRate || minAttack;
  decay *= sampleRate;
  sustain *= sampleRate;
  release *= sampleRate;
  delay *= sampleRate;
  deltaSlide *= (500 * PI2) / sampleRate ** 3;
  modulation *= PI2 / sampleRate;
  pitchJump *= PI2 / sampleRate;
  pitchJumpTime *= sampleRate;
  repeatTime = (repeatTime * sampleRate) | 0;

  // allocate the full sample buffer up front, much faster than growing an array
  const length = (attack + decay + sustain + release + delay) | 0;
  const b = new Float32Array(Math.max(0, length));

  // generate waveform
  for (; i < length; b[i++] = s * volume) {
    // sample
    if (!(++crush % ((bitCrush * 100) | 0))) {
      // bit crush
      s = shape
        ? shape > 1
          ? shape > 2
            ? shape > 3
              ? shape > 4
                ? (t / PI2) % 1 < shapeCurve / 2
                  ? 1
                  : -1 // 5 square duty
                : Math.sin(t ** 3) // 4 noise
              : Math.max(Math.min(Math.tan(t), 1), -1) // 3 tan
            : 1 - (((((2 * t) / PI2) % 2) + 2) % 2) // 2 saw
          : 1 - 4 * abs(Math.round(t / PI2) - t / PI2) // 1 triangle
        : Math.sin(t); // 0 sin

      s =
        (repeatTime
          ? 1 - tremolo + tremolo * Math.sin((PI2 * i) / repeatTime) // tremolo
          : 1) *
        (shape > 4 ? s : sign(s) * abs(s) ** shapeCurve) * // shape curve
        (i < attack
          ? i / attack // attack
          : i < attack + decay // decay
            ? 1 - ((i - attack) / decay) * (1 - sustainVolume) // decay falloff
            : i < attack + decay + sustain // sustain
              ? sustainVolume // sustain volume
              : i < length - delay // release
                ? ((length - i - delay) / release) * // release falloff
                  sustainVolume // release volume
                : 0); // post release

      s = delay
        ? s / 2 +
          (delay > i
            ? 0 // delay
            : ((i < length - delay ? 1 : (length - i) / delay) * // release delay
                (b[(i - delay) | 0] as number)) /
              2 /
              volume) // sample delay
        : s;

      if (filter) {
        // apply filter
        const y = b2 * x2 + b1 * x1 + b0 * s - a2 * y2 - a1 * y1;
        x2 = x1;
        x1 = s;
        y2 = y1;
        y1 = y;
        s = y;
      }
    }

    slide += deltaSlide; // upstream: f = (frequency += slide += deltaSlide) * Math.cos(...)
    frequency += slide;
    f = frequency * Math.cos(modulation * modOffset++); // frequency, modulation
    t += f + f * noise * (((i * i * PI2) % 2) - 1); // noise

    if (jump && ++jump > pitchJumpTime) {
      // pitch jump
      frequency += pitchJump; // apply pitch jump
      startFrequency += pitchJump; // also apply to start
      jump = 0; // stop pitch jump time
    }

    if (repeatTime && !(++repeat % repeatTime)) {
      // repeat
      frequency = startFrequency; // reset frequency
      slide = startSlide; // reset slide
      jump ||= 1; // reset pitch jump time
    }
  }

  return b; // return sample buffer
}

// ── playback (Character Engine) ────────────────────────────────────────────────────────────────────────────────────

/** The part of an AudioContext playback needs (injected; tests pass a fake). */
export interface AudioOut {
  readonly destination: unknown;
  createBuffer(channels: number, length: number, sampleRate: number): AudioBufferLike;
  createBufferSource(): {
    buffer: unknown;
    connect(node: unknown): unknown;
    start(): void;
  };
  createGain(): { gain: { value: number }; connect(node: unknown): unknown };
}

interface AudioBufferLike {
  getChannelData(channel: number): Float32Array;
}

export interface Sound {
  /** Plays a procedural ZzFX sound (the default sound path). No-op when muted or without audio. */
  zzfx(...params: (number | undefined)[]): void;
  /** Plays a decoded buffer (from `ce.assets.sound`). */
  play(buffer: unknown, volume?: number): void;
  setMuted(muted: boolean): void;
  isMuted(): boolean;
}

export interface SoundOptions {
  audio?: AudioOut;
  /** Frequency randomness source: the cosmetic RNG. */
  random: () => number;
  muted?: boolean;
  volume?: number;
}

const PARAMS_MAX = 21;

export function createSound(opts: SoundOptions): Sound {
  let muted = opts.muted ?? false;
  const volume = opts.volume ?? ZZFX_VOLUME;
  const out = (buffer: unknown, scale: number): void => {
    const a = opts.audio;
    if (a === undefined) return;
    const source = a.createBufferSource();
    source.buffer = buffer;
    const gain = a.createGain();
    gain.gain.value = volume * scale;
    gain.connect(a.destination);
    source.connect(gain);
    source.start();
  };
  return Object.freeze({
    zzfx(...params: (number | undefined)[]) {
      if (muted || opts.audio === undefined) return;
      if (
        params.length > PARAMS_MAX ||
        params.some((v) => v !== undefined && !Number.isFinite(v))
      ) {
        throw new RangeError(`zzfx takes at most ${PARAMS_MAX} finite numbers`);
      }
      const samples = zzfxSamples(params, opts.random);
      if (samples.length === 0) return;
      const buf = opts.audio.createBuffer(1, samples.length, ZZFX_SAMPLE_RATE);
      buf.getChannelData(0).set(samples);
      out(buf, 1);
    },
    play(buffer: unknown, v = 1) {
      if (muted) return;
      if (!Number.isFinite(v) || v < 0) throw new RangeError("volume must be a finite number >= 0");
      out(buffer, v);
    },
    setMuted(m: boolean) {
      muted = m;
    },
    isMuted: () => muted,
  });
}
