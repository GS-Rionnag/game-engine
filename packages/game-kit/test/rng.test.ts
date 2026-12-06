import { describe, expect, it } from "vitest";
import { createRng, seedFromString } from "../src/runtime/rng";

// Known answers from an independent reference mulberry32 (the S3 research snippet), raw uint32 outputs.
const VECTORS: [seed: number, outputs: number[]][] = [
  [0, [1144304738, 1416247, 958946056, 627933444, 2007157716]],
  [1, [2693262067, 11749833, 2265367787, 4213581821, 4159151403]],
  [0xdeadbeef, [4043151706, 1147597007, 3315858022, 1538288752, 2042435954]],
];

describe("createRng", () => {
  it.each(VECTORS)("seed %i matches the reference sequence", (seed, outputs) => {
    const r = createRng(seed);
    expect(outputs.map(() => r.uint32())).toEqual(outputs);
  });

  it("next() is uint32 / 2^32, in [0, 1)", () => {
    const r = createRng(0);
    expect(r.next()).toBe(1144304738 / 4294967296);
    for (let i = 0; i < 1000; i++) {
      const v = r.next();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  it("the same seed gives the same sequence; different seeds differ", () => {
    const a = createRng(42);
    const b = createRng(42);
    const c = createRng(43);
    const sa = Array.from({ length: 50 }, () => a.next());
    expect(Array.from({ length: 50 }, () => b.next())).toEqual(sa);
    expect(Array.from({ length: 50 }, () => c.next())).not.toEqual(sa);
  });

  it("seeds from a string deterministically (FNV-1a over UTF-16 units)", () => {
    expect(seedFromString("")).toBe(0x811c9dc5);
    expect(seedFromString("a")).toBe(0xe40c292c);
    expect(seedFromString("foobar")).toBe(0xbf9cf968);
    expect(createRng("foobar").getState()).toBe(0xbf9cf968);
    expect(createRng("hello").uint32()).toBe(createRng("hello").uint32());
    expect(createRng("hello").uint32()).not.toBe(createRng("hellp").uint32());
  });

  it("refuses seeds that are not a uint32", () => {
    for (const bad of [-1, 1.5, 2 ** 32, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => createRng(bad)).toThrow(RangeError);
    }
  });

  it("state round-trips: restoring it replays the same outputs", () => {
    const r = createRng(7);
    for (let i = 0; i < 10; i++) r.next();
    const saved = r.getState();
    expect(Number.isInteger(saved) && saved >= 0 && saved < 2 ** 32).toBe(true);
    const after = Array.from({ length: 20 }, () => r.next());

    const other = createRng(999);
    other.setState(saved);
    expect(Array.from({ length: 20 }, () => other.next())).toEqual(after);
    expect(createRng(saved).next()).toBe(after[0]);
    // The state survives JSON, as it does inside the sim store.
    expect(JSON.parse(JSON.stringify({ s: saved })).s).toBe(saved);
  });

  it("a fresh generator reports its seed as its state", () => {
    expect(createRng(123).getState()).toBe(123);
  });

  it("setState refuses a non-uint32", () => {
    const r = createRng(1);
    expect(() => r.setState(-1)).toThrow(RangeError);
    expect(() => r.setState(0.5)).toThrow(RangeError);
    expect(() => r.setState(2 ** 32)).toThrow(RangeError);
  });

  it("never touches Math.random", () => {
    const original = Math.random;
    Math.random = () => {
      throw new Error("Math.random called");
    };
    try {
      const r = createRng("x");
      r.next();
      r.int(0, 9);
      r.float();
      r.pick([1, 2, 3]);
      r.shuffle([1, 2, 3]);
    } finally {
      Math.random = original;
    }
  });
});

describe("int / float", () => {
  it("int is inclusive at both ends and hits every value", () => {
    const r = createRng(5);
    const seen = new Set<number>();
    for (let i = 0; i < 500; i++) seen.add(r.int(-2, 2));
    expect([...seen].sort((a, b) => a - b)).toEqual([-2, -1, 0, 1, 2]);
  });

  it("int(n, n) is n and consumes one output", () => {
    const r = createRng(5);
    const ref = createRng(5);
    expect(r.int(4, 4)).toBe(4);
    ref.next();
    expect(r.getState()).toBe(ref.getState());
  });

  it("int has a pinned known answer", () => {
    const r = createRng(0);
    // next() = 1144304738 / 2^32 = 0.26642..., so int(1, 6) = 1 + floor(0.26642 * 6) = 2.
    expect(r.int(1, 6)).toBe(2);
  });

  it("int refuses non-integers, reversed bounds and ranges past 2^32", () => {
    const r = createRng(1);
    expect(() => r.int(1.5, 3)).toThrow(RangeError);
    expect(() => r.int(3, 1)).toThrow(RangeError);
    expect(() => r.int(0, 2 ** 32)).toThrow(RangeError);
    expect(r.int(0, 2 ** 32 - 1)).toBeLessThan(2 ** 32);
  });

  it("float stays in [min, max) and refuses bad ranges", () => {
    const r = createRng(9);
    for (let i = 0; i < 500; i++) {
      const v = r.float(2, 5);
      expect(v).toBeGreaterThanOrEqual(2);
      expect(v).toBeLessThan(5);
    }
    expect(createRng(0).float()).toBe(1144304738 / 4294967296);
    expect(() => r.float(5, 2)).toThrow(RangeError);
    expect(() => r.float(0, Number.NaN)).toThrow(RangeError);
  });
});

describe("pick / shuffle", () => {
  it("pick returns an element deterministically and refuses an empty array", () => {
    const items = ["a", "b", "c", "d"];
    const a = createRng(3);
    const b = createRng(3);
    const picks = Array.from({ length: 20 }, () => a.pick(items));
    expect(Array.from({ length: 20 }, () => b.pick(items))).toEqual(picks);
    for (const p of picks) expect(items).toContain(p);
    expect(() => createRng(1).pick([])).toThrow(RangeError);
  });

  it("shuffle permutes in place, returns the same array, and is deterministic", () => {
    const base = [1, 2, 3, 4, 5, 6, 7, 8];
    const a = [...base];
    const out = createRng(11).shuffle(a);
    expect(out).toBe(a);
    expect([...a].sort((x, y) => x - y)).toEqual(base);
    expect(a).not.toEqual(base);
    const b = [...base];
    createRng(11).shuffle(b);
    expect(b).toEqual(a);
  });

  it("shuffle has a pinned known answer", () => {
    expect(createRng(1).shuffle([1, 2, 3, 4, 5])).toEqual([5, 3, 2, 1, 4]);
  });

  it("shuffle of 0 or 1 elements consumes nothing", () => {
    const r = createRng(2);
    r.shuffle([]);
    r.shuffle([1]);
    expect(r.getState()).toBe(2);
  });
});
