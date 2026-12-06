/**
 * The presentation queue (DESIGN.md 4.2). The reducer state is always current; the screen reveals it one visual step
 * (a pick, the Designer's plan, a board piece and its threads) at a time. A real build bursts: the Builder's twenty
 * patches land within ~30 ms, so without the queue every thread would arrive in one fade and none would be seen
 * drawing. Steps play `maxGapMs` apart; a burst is held to `budgetMs` by spacing its steps evenly over what is left
 * of the budget (so more arrivals compress the gaps smoothly), and a burst that would need gaps under `floorMs`
 * applies at once under one cross-fade. No DOM, no React: timers and the clock are injectable for tests.
 */

export const PACE = {
  /** Steps play this far apart when there is time (the thread draw-on overlaps the next placement). */
  maxGapMs: 200,
  /** A burst is fully shown within this long of its first step. */
  budgetMs: 5000,
  /** Gaps shorter than this read as one flash: apply the rest at once instead. */
  floorMs: 50,
  /** The cross-fade a burst applied at once lands under. */
  crossFadeMs: 200,
} as const;

interface Steps {
  /** Seqs of the paced visual steps, ascending. */
  steps: readonly number[];
  lastSeq: number;
}

export interface Presentation {
  /** The screen shows what events up to this seq produced. */
  cursor: number;
  /** A burst is being applied at once (cross-fade instead of per-step motion). */
  flushing: boolean;
}

interface Clock {
  now(): number;
}

export class PresentationQueue {
  private model: Steps;
  private snap: Presentation;
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private fadeTimer: ReturnType<typeof setTimeout> | undefined;
  /** When the current burst must be fully shown; null when nothing is queued. */
  private deadline: number | null = null;
  private lastStepAt = Number.NEGATIVE_INFINITY;
  private paced = true;
  private readonly now: () => number;

  /** Starts at what has already happened: a screen mounting mid-build shows it as it is, nothing replays. */
  constructor(model: Steps, clock: Clock = { now: () => performance.now() }) {
    this.model = model;
    this.now = () => clock.now();
    this.snap = { cursor: model.lastSeq, flushing: false };
  }

  snapshot = (): Presentation => this.snap;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** The presentation has caught up with the build: nothing queued, no cross-fade running. */
  settled(): boolean {
    return this.snap.cursor >= this.model.lastSeq && !this.snap.flushing;
  }

  /** A new model (every engine event). `paced: false` (reduced motion, a failed build) shows everything now. */
  update(model: Steps, paced: boolean) {
    this.model = model;
    this.paced = paced;
    // A new build restarts the seq counter.
    if (this.snap.cursor > model.lastSeq) this.set({ cursor: model.lastSeq });
    this.pump();
  }

  dispose() {
    clearTimeout(this.timer);
    clearTimeout(this.fadeTimer);
    this.listeners.clear();
  }

  private set(next: Partial<Presentation>) {
    const snap = { ...this.snap, ...next };
    if (snap.cursor === this.snap.cursor && snap.flushing === this.snap.flushing) return;
    this.snap = snap;
    for (const l of this.listeners) l();
  }

  private pending(): number[] {
    return this.model.steps.filter((s) => s > this.snap.cursor);
  }

  private pump() {
    clearTimeout(this.timer);
    this.timer = undefined;
    const { lastSeq } = this.model;
    if (!this.paced) {
      this.deadline = null;
      this.set({ cursor: lastSeq });
      return;
    }
    const pending = this.pending();
    if (pending.length === 0) {
      this.deadline = null;
      this.set({ cursor: lastSeq });
      return;
    }
    const now = this.now();
    this.deadline ??= now + PACE.budgetMs;
    // Spread what is queued evenly over what is left of the budget, measured from the last step shown.
    const from = Math.max(this.lastStepAt, now - PACE.maxGapMs);
    const even = (this.deadline - from) / pending.length;
    if (even < PACE.floorMs) {
      this.deadline = null;
      this.lastStepAt = now;
      this.set({ cursor: lastSeq, flushing: true });
      clearTimeout(this.fadeTimer);
      this.fadeTimer = setTimeout(() => this.set({ flushing: false }), PACE.crossFadeMs);
      return;
    }
    const gap = Math.min(PACE.maxGapMs, even);
    const wait = Math.max(0, Math.floor(from + gap - now));
    if (wait === 0) this.step();
    else this.timer = setTimeout(() => this.step(), wait);
  }

  private step() {
    const next = this.pending()[0];
    if (next === undefined) return this.pump();
    this.lastStepAt = this.now();
    this.set({ cursor: next });
    this.pump();
  }
}
