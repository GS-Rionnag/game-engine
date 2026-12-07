// Fixed-timestep loop for the game runtime (plan item 27): 60 Hz ticks, manual `step(n)`, pause/resume, and a live
// accumulator driven by an injected frame driver (rAF in the player; a manual driver in tests and headless replay).
//
// One tick of frame f, always in this order:
//   1. `applyInputs(f)`  — the frame-keyed input queue applies frame f's events (input.ts);
//   2. `afterInputs(f)`  — the checkpoint hook: hash here (HASH_COVERS: after inputs apply, pending queue excluded);
//   3. `update(dt, f)`   — the simulation, with the fixed dt;
//   4. the frame counter becomes f + 1 (the committed frame).
// `render(alpha)` never runs inside a tick and must not write sim state, so rendering never changes a hash.
//
// Time is accumulated in "ms × 60" units, so a tick is exactly 1000 units and whole-ms deltas never round.
// Runs inside the game sandbox: no imports, no Node APIs, no wall clock — time comes only from the driver.

export const TICK_HZ = 60;
/** One tick in milliseconds. */
export const TICK_MS = 1000 / TICK_HZ;
/** The fixed dt `update` receives, in seconds. */
export const TICK_DT = 1 / TICK_HZ;
/** Live play runs at most this many ticks per driver callback; any older backlog is dropped. */
export const MAX_TICKS_PER_CALLBACK = 5;
/** A driver callback counts at most this much elapsed time (a stalled tab does not fast-forward). */
export const MAX_CALLBACK_DELTA_MS = 250;
/** Mirrors `CHECKPOINT_EVERY` in @ce/contracts (a value import is not allowed here; a test keeps them equal). */
export const LOOP_CHECKPOINT_EVERY = 60;

const TICK_UNITS = 1000;

/** True when frame `f`'s after-inputs state is a route checkpoint. */
export function isCheckpointFrame(f: number): boolean {
  return f % LOOP_CHECKPOINT_EVERY === 0;
}

/** Schedules one callback per display frame with a monotonic timestamp in ms. */
export interface FrameDriver {
  request(cb: (nowMs: number) => void): number;
  cancel(handle: number): void;
}

/** A driver over an injected `requestAnimationFrame` (the player passes its `window`). */
export function rafDriver(host: {
  requestAnimationFrame(cb: (nowMs: number) => void): number;
  cancelAnimationFrame(handle: number): void;
}): FrameDriver {
  return {
    request: (cb) => host.requestAnimationFrame(cb),
    cancel: (h) => host.cancelAnimationFrame(h),
  };
}

export interface ManualDriver extends FrameDriver {
  /** Runs the pending callbacks (those requested before this call) at time `nowMs`. */
  fire(nowMs: number): void;
  /** Number of callbacks waiting. */
  pending(): number;
}

/** A driver the caller fires by hand: tests, and headless runs that want live-loop timing. */
export function manualDriver(): ManualDriver {
  let next = 1;
  const waiting = new Map<number, (nowMs: number) => void>();
  return {
    request(cb) {
      const h = next++;
      waiting.set(h, cb);
      return h;
    },
    cancel(h) {
      waiting.delete(h);
    },
    fire(nowMs) {
      const due = [...waiting.entries()];
      waiting.clear();
      for (const [, cb] of due) cb(nowMs);
    },
    pending: () => waiting.size,
  };
}

export interface LoopOptions {
  /** Applies frame f's queued input. Runs first in each tick. */
  applyInputs?(frame: number): void;
  /** After inputs, before update: where the checkpoint hash is taken. */
  afterInputs?(frame: number): void;
  /** The simulation step; `dt` is always TICK_DT. */
  update(dt: number, frame: number): void;
  /** Draws; `alpha` ∈ [0, 1) is the fraction of a tick accumulated but not yet simulated. */
  render?(alpha: number): void;
  /** Driver for live play. Without one, only `step` advances. */
  driver?: FrameDriver;
  /** Test builds start paused (the default); live play may start unpaused. */
  startPaused?: boolean;
}

export interface FixedLoop {
  /** The committed frame: ticks completed since frame 0, i.e. the next frame to run. */
  frame(): number;
  /** Runs n ticks now, paused or not; returns n. Throws on a non-integer or negative n, or inside a tick. */
  step(n: number): number;
  pause(): void;
  resume(): void;
  isPaused(): boolean;
  /** Live-play speed multiplier (> 0); `step` ignores it. */
  setScale(x: number): void;
  /** Attaches to the driver (idempotent). */
  start(): void;
  /** Detaches from the driver. */
  stop(): void;
  isRunning(): boolean;
  /** Swaps the driver; a running loop moves to the new one. */
  setDriver(driver: FrameDriver): void;
  /** Calls `render(alpha)` once now. */
  render(): void;
  /** Sets the committed frame (default 0) and clears the accumulator. Callers reset the sim and input themselves. */
  reset(frame?: number): void;
}

function assertFrameCount(n: number, what: string): void {
  if (!Number.isSafeInteger(n) || n < 0) {
    throw new RangeError(`${what} must be an integer >= 0, got ${String(n)}`);
  }
}

export function createLoop(opts: LoopOptions): FixedLoop {
  let frame = 0;
  let paused = opts.startPaused ?? true;
  let scale = 1;
  let acc = 0; // ms × 60; a tick is TICK_UNITS
  let last: number | undefined;
  let driver = opts.driver;
  let handle: number | undefined;
  let ticking = false;

  const tick = (): void => {
    const f = frame;
    opts.applyInputs?.(f);
    opts.afterInputs?.(f);
    opts.update(TICK_DT, f);
    frame = f + 1;
  };

  const runTicks = (n: number): void => {
    if (ticking) throw new Error("step() is not re-entrant: it was called from inside a tick");
    ticking = true;
    try {
      for (let i = 0; i < n; i++) tick();
    } finally {
      ticking = false;
    }
  };

  const draw = (): void => opts.render?.(acc / TICK_UNITS);

  const onFrame = (now: number): void => {
    handle = undefined;
    if (!paused && last !== undefined) {
      const dt = Math.min(MAX_CALLBACK_DELTA_MS, Math.max(0, now - last));
      acc += dt * TICK_HZ * scale;
      let n = 0;
      while (acc >= TICK_UNITS && n < MAX_TICKS_PER_CALLBACK) {
        acc -= TICK_UNITS;
        n++;
      }
      if (acc >= TICK_UNITS) acc %= TICK_UNITS; // drop the backlog instead of spiralling
      runTicks(n);
    }
    last = paused ? undefined : now;
    draw();
    if (driver !== undefined && handle === undefined) handle = driver.request(onFrame);
  };

  const detach = (): void => {
    if (handle !== undefined) driver?.cancel(handle);
    handle = undefined;
  };

  return {
    frame: () => frame,
    step(n) {
      assertFrameCount(n, "step count");
      runTicks(n);
      return n;
    },
    pause() {
      paused = true;
      acc = 0;
      last = undefined;
    },
    resume() {
      if (!paused) return;
      paused = false;
      last = undefined; // the next callback only sets the time base
    },
    isPaused: () => paused,
    setScale(x) {
      if (!Number.isFinite(x) || x <= 0)
        throw new RangeError(`scale must be > 0, got ${String(x)}`);
      scale = x;
    },
    start() {
      if (driver === undefined) throw new Error("start() needs a frame driver");
      if (handle === undefined) handle = driver.request(onFrame);
    },
    stop() {
      detach();
      last = undefined;
    },
    isRunning: () => handle !== undefined,
    setDriver(d) {
      const wasRunning = handle !== undefined;
      detach();
      driver = d;
      last = undefined;
      if (wasRunning) handle = d.request(onFrame);
    },
    render: draw,
    reset(f = 0) {
      assertFrameCount(f, "frame");
      frame = f;
      acc = 0;
      last = undefined;
    },
  };
}
