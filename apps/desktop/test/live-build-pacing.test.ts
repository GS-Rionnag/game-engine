import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PACE, PresentationQueue } from "../src/renderer/lib/live-build/pacing";

/** A model as the queue sees it: the paced steps' seqs and the newest seq. */
const model = (steps: number[], lastSeq = Math.max(-1, ...steps)) => ({ steps, lastSeq });
const range = (from: number, n: number, every = 2) =>
  Array.from({ length: n }, (_, i) => from + i * every);

let q: PresentationQueue;
const shownAt: { cursor: number; at: number }[] = [];
let t0 = 0;

beforeEach(() => {
  vi.useFakeTimers();
  t0 = Date.now();
  shownAt.length = 0;
});
afterEach(() => {
  q?.dispose();
  vi.useRealTimers();
});

function track(queue: PresentationQueue) {
  q = queue;
  queue.subscribe(() => shownAt.push({ cursor: queue.snapshot().cursor, at: Date.now() - t0 }));
  return queue;
}
const gaps = () => shownAt.slice(1).map((s, i) => s.at - (shownAt[i]?.at ?? 0));

describe("PresentationQueue (DESIGN.md 4.2)", () => {
  it("starts at what has already happened: nothing replays on mount", () => {
    const queue = track(new PresentationQueue(model(range(10, 5)), { now: Date.now }));
    expect(queue.snapshot().cursor).toBe(18);
  });

  it("reveals a burst one step at a time at a readable tempo", () => {
    const queue = track(new PresentationQueue(model([]), { now: Date.now }));
    const steps = range(100, 10);
    queue.update(model(steps), true);
    // The first step shows at once, the rest follow MAX_GAP apart.
    expect(queue.snapshot().cursor).toBe(100);
    vi.advanceTimersByTime(PACE.maxGapMs * 9);
    expect(shownAt.map((s) => s.cursor)).toEqual(steps);
    for (const g of gaps()) {
      expect(g).toBeGreaterThanOrEqual(140);
      expect(g).toBeLessThanOrEqual(220);
    }
  });

  it("caps a large burst to the budget by compressing the gaps evenly", () => {
    const queue = track(new PresentationQueue(model([]), { now: Date.now }));
    const steps = range(100, 40);
    queue.update(model(steps), true);
    vi.advanceTimersByTime(PACE.budgetMs + 50);
    expect(queue.snapshot().cursor).toBe(steps.at(-1));
    expect(shownAt.length).toBe(40);
    expect(shownAt.at(-1)?.at).toBeLessThanOrEqual(PACE.budgetMs);
    const g = gaps();
    expect(Math.max(...g) - Math.min(...g)).toBeLessThanOrEqual(2);
    expect(queue.snapshot().flushing).toBe(false);
  });

  it("compresses smoothly when more steps keep arriving mid-burst, still inside the budget", () => {
    const queue = track(new PresentationQueue(model([]), { now: Date.now }));
    let steps = range(100, 12);
    queue.update(model(steps), true);
    for (let i = 0; i < 4; i++) {
      vi.advanceTimersByTime(500);
      steps = [...steps, ...range((steps.at(-1) ?? 0) + 2, 6)];
      queue.update(model(steps), true);
    }
    vi.advanceTimersByTime(PACE.budgetMs);
    expect(queue.snapshot().cursor).toBe(steps.at(-1));
    expect(shownAt.at(-1)?.at).toBeLessThanOrEqual(PACE.budgetMs);
    // Gaps only ever shrink by small amounts between neighbours: no lurch.
    const g = gaps();
    for (let i = 1; i < g.length; i++)
      expect(Math.abs((g[i] ?? 0) - (g[i - 1] ?? 0))).toBeLessThanOrEqual(60);
  });

  it("applies a burst too large for the floor at once, under a cross-fade", () => {
    const queue = track(new PresentationQueue(model([]), { now: Date.now }));
    const steps = range(100, Math.ceil(PACE.budgetMs / PACE.floorMs) + 5);
    queue.update(model(steps), true);
    expect(queue.snapshot()).toEqual({ cursor: steps.at(-1), flushing: true });
    vi.advanceTimersByTime(PACE.crossFadeMs);
    expect(queue.snapshot().flushing).toBe(false);
  });

  it("lets non-step events through at once when nothing is queued", () => {
    const queue = track(new PresentationQueue(model([4]), { now: Date.now }));
    queue.update(model([4], 9), true);
    expect(queue.snapshot().cursor).toBe(9);
  });

  it("holds verdicts that follow queued steps until the steps are shown, then drains", () => {
    const queue = track(new PresentationQueue(model([]), { now: Date.now }));
    queue.update(model(range(100, 5), 140), true);
    expect(queue.snapshot().cursor).toBe(100);
    vi.advanceTimersByTime(PACE.maxGapMs * 4);
    expect(queue.snapshot().cursor).toBe(140);
    expect(queue.settled()).toBe(true);
  });

  it("drains a late burst so it settles within the budget (the reveal waits on this)", () => {
    const queue = track(new PresentationQueue(model([]), { now: Date.now }));
    queue.update(model(range(100, 20), 150), true);
    expect(queue.settled()).toBe(false);
    vi.advanceTimersByTime(PACE.budgetMs);
    expect(queue.settled()).toBe(true);
  });

  it("shows everything immediately when not paced (reduced motion, a failed build)", () => {
    const queue = track(new PresentationQueue(model([]), { now: Date.now }));
    queue.update(model(range(100, 20)), true);
    queue.update(model(range(100, 20)), false);
    expect(queue.snapshot()).toEqual({ cursor: 138, flushing: false });
    vi.advanceTimersByTime(5000);
    expect(shownAt.at(-1)?.cursor).toBe(138);
  });

  it("restarts when the seq counter does (a new build)", () => {
    const queue = track(new PresentationQueue(model(range(100, 3)), { now: Date.now }));
    queue.update(model([], 2), true);
    expect(queue.snapshot().cursor).toBe(2);
  });

  it("a new step after a quiet spell shows at once", () => {
    const queue = track(new PresentationQueue(model([]), { now: Date.now }));
    queue.update(model([10]), true);
    vi.advanceTimersByTime(3000);
    queue.update(model([10, 12]), true);
    expect(queue.snapshot().cursor).toBe(12);
  });
});
