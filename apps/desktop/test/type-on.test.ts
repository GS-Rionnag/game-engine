import { describe, expect, it } from "vitest";
import {
  advance,
  BASE_CPS,
  commonPrefix,
  initialReveal,
  MAX_LAG_MS,
  nextShown,
  type RevealState,
  targetRate,
} from "../src/renderer/components/motion/type-on";

const FRAME = 1000 / 60;
const seg = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Every grapheme-boundary prefix of `text` (including "" and the whole string). */
function boundaryPrefixes(text: string): Set<string> {
  const out = new Set([""]);
  let at = 0;
  for (const { segment } of seg.segment(text)) {
    at += segment.length;
    out.add(text.slice(0, at));
  }
  return out;
}

/** Run frames until caught up (or `maxFrames`); returns the final state and frame count. */
function run(state: RevealState, target: string, maxFrames = 10_000) {
  let frames = 0;
  let s = state;
  while (s.shown !== target && frames < maxFrames) {
    s = advance(s, target, FRAME);
    frames++;
  }
  return { state: s, frames };
}

describe("commonPrefix", () => {
  it("returns the longest shared prefix", () => {
    expect(commonPrefix("hello world", "hello there")).toBe("hello ");
    expect(commonPrefix("abc", "abc")).toBe("abc");
    expect(commonPrefix("abc", "abcdef")).toBe("abc");
    expect(commonPrefix("abcdef", "abc")).toBe("abc");
    expect(commonPrefix("abc", "xyz")).toBe("");
    expect(commonPrefix("", "xyz")).toBe("");
  });

  it("never splits a surrogate pair", () => {
    // 👍 and 👎 share the high surrogate and differ in the low one.
    expect(commonPrefix("a👍", "a👎")).toBe("a");
    expect(commonPrefix("👍x", "👎y")).toBe("");
    expect(commonPrefix("a👍b", "a👍c")).toBe("a👍");
    for (const s of [commonPrefix("😀😁", "😀😂"), commonPrefix("😀", "😁")]) {
      const last = s.charCodeAt(s.length - 1);
      expect(last >= 0xd800 && last <= 0xdbff).toBe(false);
    }
  });
});

describe("targetRate", () => {
  it("is the base rate while the lag is small", () => {
    expect(targetRate(0)).toBe(BASE_CPS);
    expect(targetRate(10)).toBe(BASE_CPS);
  });

  it("rises so the remainder clears within the max lag", () => {
    const remaining = 900;
    const rate = targetRate(remaining);
    expect(rate).toBeGreaterThan(BASE_CPS);
    // remaining / rate (seconds) never exceeds the lag bound
    expect((remaining / rate) * 1000).toBeLessThanOrEqual(MAX_LAG_MS + 1e-6);
  });

  it("honours a custom base rate and lag bound", () => {
    expect(targetRate(0, { cps: 100 })).toBe(100);
    expect(targetRate(1000, { maxLagMs: 500 })).toBeCloseTo(2000);
  });
});

describe("nextShown", () => {
  it("reveals at the base rate while the lag is small", () => {
    const target = "x".repeat(20); // 20 / 0.5 s = 40 cps < base
    expect(nextShown("", target, 250, { cps: 45 }).length).toBe(11);
  });

  it("returns the same string when nothing is due or it is caught up", () => {
    expect(nextShown("abc", "abc", 1000)).toBe("abc");
    expect(nextShown("ab", "abcdef", 0)).toBe("ab");
  });

  it("never reveals past the target", () => {
    expect(nextShown("ab", "abc", 10_000)).toBe("abc");
  });

  it("jumps to the common prefix when the target diverges", () => {
    expect(nextShown("hello wor", "hello there", 0)).toBe("hello ");
    expect(nextShown("hello wor", "hello there", 1000).startsWith("hello ")).toBe(true);
  });

  it("speeds up when the target is far ahead", () => {
    const far = "y".repeat(2000);
    const slow = nextShown("", far.slice(0, 50), 100).length;
    const fast = nextShown("", far, 100).length;
    expect(fast).toBeGreaterThan(slow * 3);
  });
});

describe("advance", () => {
  it("accumulates sub-character credit across frames", () => {
    // 45 cps at 60 fps is 0.75 chars/frame: the string must still grow.
    const target = "x".repeat(100);
    let s = initialReveal();
    for (let i = 0; i < 60; i++) s = advance(s, target, FRAME, { maxLagMs: 10_000 }); // backlog never raises the rate
    expect(s.shown.length).toBeGreaterThanOrEqual(43);
    expect(s.shown.length).toBeLessThanOrEqual(47);
  });

  it("clamps a huge frame gap (hidden tab) instead of dumping the text", () => {
    const target = "x".repeat(500);
    const s = advance(initialReveal(), target, 30_000);
    expect(s.shown.length).toBeLessThan(100);
  });

  it("clears a long static backlog in seconds, not minutes", () => {
    const target = "word ".repeat(400); // 2000 chars: the base rate alone would take 44 s
    const { frames } = run(initialReveal(), target);
    expect(frames * FRAME).toBeLessThan(MAX_LAG_MS * 6);
  });

  it("types a short string at the base rate", () => {
    const target = "x".repeat(20); // small backlog: base rate (20 / 45 cps ~ 444 ms)
    const { frames } = run(initialReveal(), target);
    expect(frames * FRAME).toBeGreaterThan(380);
    expect(frames * FRAME).toBeLessThan(560);
  });

  it("keeps the lag of a fast live stream under ~1 s and never goes backwards", () => {
    const STREAM_CPS = 400;
    const full = "lorem ipsum ".repeat(300);
    let s = initialReveal();
    let received = 0;
    let prevLen = 0;
    let worstLagMs = 0;
    // 50 ms batches, like order.progress
    for (let t = 0; t < 6000; t += FRAME) {
      if (Math.floor((t + FRAME) / 50) > Math.floor(t / 50)) {
        received = Math.min(full.length, received + (STREAM_CPS * 50) / 1000);
      }
      const target = full.slice(0, Math.floor(received));
      s = advance(s, target, FRAME);
      expect(s.shown.length).toBeGreaterThanOrEqual(prevLen);
      prevLen = s.shown.length;
      if (t > 500)
        worstLagMs = Math.max(worstLagMs, ((target.length - s.shown.length) / STREAM_CPS) * 1000);
    }
    expect(worstLagMs).toBeLessThan(1000);
  });

  it("keeps the lag bounded for a slow stream without speeding up", () => {
    const STREAM_CPS = 20; // slower than the base rate
    const full = "slow words here ".repeat(60);
    let s = initialReveal();
    let received = 0;
    for (let t = 0; t < 4000; t += FRAME) {
      received = Math.min(full.length, received + (STREAM_CPS * FRAME) / 1000);
      s = advance(s, full.slice(0, Math.floor(received)), FRAME);
    }
    // caught up (or one char behind) — the display never lags a slow stream
    expect(Math.floor(received) - s.shown.length).toBeLessThanOrEqual(1);
    expect(s.rate).toBeLessThan(BASE_CPS * 1.5);
  });

  it("reconciles to a validated output: keeps the shared prefix instantly, types only the rest", () => {
    const provisional = "The innkeeper hesitates, then slides the key across the counter.";
    const validated = "The innkeeper hesitates, then slides a rusted key across the oak counter.";
    const first = run(initialReveal(), provisional);
    expect(first.state.shown).toBe(provisional);

    const shared = commonPrefix(provisional, validated);
    const afterSwap = advance(first.state, validated, 0);
    expect(afterSwap.shown).toBe(shared); // no flash, no full re-type
    expect(shared.length).toBeGreaterThan(30);

    const done = run(afterSwap, validated);
    expect(done.state.shown).toBe(validated);
    expect(done.frames * FRAME).toBeLessThan(2000);
  });

  it("restarts cleanly on a retry that shares nothing", () => {
    const first = run(initialReveal(), "Attempt one: the old story.");
    const next = advance(first.state, "Totally different.", FRAME);
    expect(next.shown).toBe("");
    expect(run(next, "Totally different.").state.shown).toBe("Totally different.");
  });

  it("shows the target at once when it shrinks to a prefix of what is shown", () => {
    const s = advance({ shown: "hello world", credit: 0, rate: BASE_CPS }, "hello", FRAME);
    expect(s.shown).toBe("hello");
  });

  it("is unicode-safe: only ever shows whole characters", () => {
    const text = "a👍🏽b 👨‍👩‍👧 c🇯🇵é́d 🏳️‍🌈 end";
    const allowed = boundaryPrefixes(text);
    let s = initialReveal();
    let steps = 0;
    while (s.shown !== text && steps++ < 5000) {
      s = advance(s, text, FRAME);
      expect(allowed.has(s.shown)).toBe(true);
    }
    expect(s.shown).toBe(text);
  });

  it("never exposes a lone surrogate while a stream grows mid-emoji", () => {
    const text = "hi 😀😀😀 there 👩‍🚀";
    let s = initialReveal();
    for (let n = 1; n <= text.length; n++) {
      s = advance(s, text.slice(0, n), 200); // target may end between surrogate halves
      const last = s.shown.charCodeAt(s.shown.length - 1);
      expect(last >= 0xd800 && last <= 0xdbff).toBe(false);
    }
  });

  it("snaps a reconciled prefix that would cut a grapheme back to its boundary", () => {
    const a = "x 👨‍👩‍👧 y";
    const b = "x 👨‍👩‍👦 y"; // family differs in the last member only
    const s = advance({ shown: a, credit: 0, rate: BASE_CPS }, b, 0);
    expect(boundaryPrefixes(b).has(s.shown)).toBe(true);
    expect(b.startsWith(s.shown)).toBe(true);
  });
});
