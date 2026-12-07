// Seeded RNG for the game runtime (plan item 27): mulberry32. The whole state is one uint32, so it lives in the JSON
// sim store, goes into the state hash, and replay/rewind restore it with `setState`. Pure 32-bit integer math
// (`Math.imul`, `>>>`), so the sequence is identical on every platform and engine. No `Math.random` anywhere.
// Runs inside the game sandbox: no imports, no Node APIs.

/** The generator's whole state: a uint32. JSON-safe. */
export type RngState = number;

export interface Rng {
  /** Float in [0, 1): the next mulberry32 output divided by 2^32. */
  next(): number;
  /** Raw next mulberry32 output, a uint32. */
  uint32(): number;
  /** Float in [min, max). Defaults to [0, 1). */
  float(min?: number, max?: number): number;
  /** Integer in [min, max], both ends included. */
  int(min: number, max: number): number;
  /** A uniformly chosen element. Throws on an empty array. */
  pick<T>(items: readonly T[]): T;
  /** Fisher–Yates, in place; returns `items`. */
  shuffle<T>(items: T[]): T[];
  /** The current state (a uint32). */
  getState(): RngState;
  /** Restore a state taken from `getState()`. */
  setState(state: RngState): void;
}

const UINT32_RANGE = 0x1_0000_0000;
/** Captured at module evaluation, before game code can patch it. */
const $imul = Math.imul;

function assertUint32(n: unknown, what: string): asserts n is number {
  if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n >= UINT32_RANGE) {
    throw new RangeError(`${what} must be a uint32, got ${String(n)}`);
  }
}

/** FNV-1a (32-bit) over the string's UTF-16 code units: platform independent. */
export function seedFromString(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h = $imul(h ^ s.charCodeAt(i), 0x01000193);
  }
  return h >>> 0;
}

/** A generator seeded from a uint32 or a string. A uint32 seed is the initial state, so `getState()` returns it. */
export function createRng(seed: number | string): Rng {
  let s: number;
  if (typeof seed === "string") s = seedFromString(seed);
  else {
    assertUint32(seed, "seed");
    s = seed;
  }

  const uint32 = (): number => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = $imul(t ^ (t >>> 15), t | 1);
    t ^= t + $imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  };
  const next = (): number => uint32() / UINT32_RANGE;

  return {
    next,
    uint32,
    float(min = 0, max = 1) {
      if (!Number.isFinite(min) || !Number.isFinite(max) || max < min) {
        throw new RangeError(`float(${min}, ${max}): need finite min <= max`);
      }
      return min + next() * (max - min);
    },
    int(min, max) {
      if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || max < min) {
        throw new RangeError(`int(${min}, ${max}): need integers with min <= max`);
      }
      const span = max - min + 1;
      if (span > UINT32_RANGE) throw new RangeError(`int(${min}, ${max}): range exceeds 2^32`);
      return min + Math.floor(next() * span);
    },
    pick<T>(items: readonly T[]): T {
      if (items.length === 0) throw new RangeError("pick() from an empty array");
      return items[Math.floor(next() * items.length)] as T;
    },
    shuffle<T>(items: T[]): T[] {
      for (let i = items.length - 1; i > 0; i--) {
        const j = Math.floor(next() * (i + 1));
        const tmp = items[i] as T;
        items[i] = items[j] as T;
        items[j] = tmp;
      }
      return items;
    },
    getState: () => s,
    setState(state) {
      assertUint32(state, "state");
      s = state;
    },
  };
}
