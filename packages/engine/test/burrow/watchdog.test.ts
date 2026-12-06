import { describe, expect, it, vi } from "vitest";
import { createWatchdog, osProbe, START_WINDOW_MS, WATCHDOG_IDLE_MS } from "../../src/burrow";
import { FakeClock } from "./helpers";

const CFG = { startWindowMs: 30_000, idleMs: 90_000 };

describe("createWatchdog", () => {
  it("fires once when no touch arrives within the start window", () => {
    const clock = new FakeClock();
    const onFire = vi.fn();
    createWatchdog(clock, CFG, onFire);
    clock.advance(29_999);
    expect(onFire).not.toHaveBeenCalled();
    clock.advance(1);
    expect(onFire).toHaveBeenCalledTimes(1);
    clock.advance(1_000_000);
    expect(onFire).toHaveBeenCalledTimes(1);
    expect(clock.pending()).toBe(0);
  });

  it("after the first touch the idle window applies, not the start window", () => {
    const clock = new FakeClock();
    const onFire = vi.fn();
    const w = createWatchdog(clock, CFG, onFire);
    clock.advance(10_000);
    w.touch();
    clock.advance(89_999);
    expect(onFire).not.toHaveBeenCalled();
    clock.advance(1);
    expect(onFire).toHaveBeenCalledTimes(1);
  });

  it("touch resets the idle timer every time", () => {
    const clock = new FakeClock();
    const onFire = vi.fn();
    const w = createWatchdog(clock, CFG, onFire);
    w.touch();
    for (let i = 0; i < 10; i++) {
      clock.advance(80_000);
      w.touch();
    }
    expect(onFire).not.toHaveBeenCalled();
    clock.advance(89_999);
    expect(onFire).not.toHaveBeenCalled();
    clock.advance(1);
    expect(onFire).toHaveBeenCalledTimes(1);
  });

  it("a touch just before the start window ends postpones the fire to idleMs later", () => {
    const clock = new FakeClock();
    const onFire = vi.fn();
    const w = createWatchdog(clock, CFG, onFire);
    clock.advance(29_999);
    w.touch();
    clock.advance(30_000);
    expect(onFire).not.toHaveBeenCalled();
    clock.advance(60_000);
    expect(onFire).toHaveBeenCalledTimes(1);
  });

  it("never fires after stop(), and stop() cancels the timer", () => {
    const clock = new FakeClock();
    const onFire = vi.fn();
    const w = createWatchdog(clock, CFG, onFire);
    w.touch();
    w.stop();
    expect(clock.pending()).toBe(0);
    clock.advance(10_000_000);
    expect(onFire).not.toHaveBeenCalled();
  });

  it("stop() before the first touch also prevents the start-window fire", () => {
    const clock = new FakeClock();
    const onFire = vi.fn();
    const w = createWatchdog(clock, CFG, onFire);
    w.stop();
    clock.advance(10_000_000);
    expect(onFire).not.toHaveBeenCalled();
  });

  it("touch after stop() or after firing does nothing", () => {
    const clock = new FakeClock();
    const onFire = vi.fn();
    const w = createWatchdog(clock, CFG, onFire);
    clock.advance(30_000);
    expect(onFire).toHaveBeenCalledTimes(1);
    w.touch();
    expect(clock.pending()).toBe(0);
    clock.advance(10_000_000);
    expect(onFire).toHaveBeenCalledTimes(1);
  });

  it("stop() is idempotent", () => {
    const clock = new FakeClock();
    const w = createWatchdog(clock, CFG, () => {});
    w.stop();
    expect(() => w.stop()).not.toThrow();
  });

  it("works with the real constants (30 s start, 90 s / 300 s idle)", () => {
    expect(START_WINDOW_MS).toBe(30_000);
    expect(WATCHDOG_IDLE_MS).toEqual({ noTools: 90_000, tools: 300_000 });
    const clock = new FakeClock();
    const onFire = vi.fn();
    const w = createWatchdog(
      clock,
      { startWindowMs: START_WINDOW_MS, idleMs: WATCHDOG_IDLE_MS.tools },
      onFire,
    );
    w.touch();
    clock.advance(299_999);
    expect(onFire).not.toHaveBeenCalled();
    clock.advance(1);
    expect(onFire).toHaveBeenCalledTimes(1);
  });
});

describe("osProbe", () => {
  it("returns positive memory and cpu counts", () => {
    const s = osProbe.snapshot();
    expect(s.freeMemMb).toBeGreaterThan(0);
    expect(s.cpus).toBeGreaterThan(0);
    expect(s.at).toBeGreaterThan(0);
  });
});
