import { CHECKPOINT_EVERY } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import {
  createLoop,
  isCheckpointFrame,
  LOOP_CHECKPOINT_EVERY,
  MAX_CALLBACK_DELTA_MS,
  MAX_TICKS_PER_CALLBACK,
  manualDriver,
  rafDriver,
  TICK_DT,
  TICK_HZ,
  TICK_MS,
} from "../src/runtime/loop";

function recorder() {
  const log: string[] = [];
  const loop = createLoop({
    applyInputs: (f) => log.push(`in${f}`),
    afterInputs: (f) => log.push(`ck${f}`),
    update: (dt, f) => {
      expect(dt).toBe(TICK_DT);
      log.push(`up${f}`);
    },
    render: (alpha) => log.push(`r${alpha.toFixed(2)}`),
  });
  return { log, loop };
}

describe("fixed-step loop", () => {
  it("runs 60 Hz ticks: inputs, then the after-inputs hook, then update", () => {
    const { log, loop } = recorder();
    expect(TICK_HZ).toBe(60);
    expect(TICK_MS).toBeCloseTo(1000 / 60, 12);
    expect([MAX_TICKS_PER_CALLBACK, MAX_CALLBACK_DELTA_MS]).toEqual([5, 250]);
    expect(loop.frame()).toBe(0);
    expect(loop.step(2)).toBe(2);
    expect(loop.frame()).toBe(2);
    expect(log).toEqual(["in0", "ck0", "up0", "in1", "ck1", "up1"]);
  });

  it("step(0) is a no-op; bad counts throw", () => {
    const { log, loop } = recorder();
    expect(loop.step(0)).toBe(0);
    expect(log).toEqual([]);
    for (const n of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => loop.step(n)).toThrow(RangeError);
    }
  });

  it("refuses to step from inside a tick", () => {
    const loop = createLoop({ update: () => loop.step(1) });
    expect(() => loop.step(1)).toThrow(/re-entrant/);
  });

  it("starts paused; the driver ticks from accumulated time, at most 5 per callback", () => {
    const driver = manualDriver();
    const { log, loop } = recorder();
    const live = createLoop({ update: () => {}, driver });
    expect(live.isPaused()).toBe(true);
    live.start();
    driver.fire(0);
    driver.fire(1000);
    expect(live.frame()).toBe(0); // paused: the driver never ticks
    live.resume();
    driver.fire(1100); // first callback after resume sets the time base only
    expect(live.frame()).toBe(0);
    driver.fire(1150); // 50 ms = 3 ticks
    expect(live.frame()).toBe(3);
    driver.fire(1158); // 8 ms: not a full tick yet
    expect(live.frame()).toBe(3);
    driver.fire(1175); // 25 ms accumulated = 1 tick, 8.33 ms carried
    expect(live.frame()).toBe(4);
    driver.fire(2175); // a 1 s stall: capped at 5 ticks, backlog dropped
    expect(live.frame()).toBe(9);
    driver.fire(2175 + 50);
    expect(live.frame()).toBe(12);
    live.pause();
    driver.fire(5000);
    expect(live.frame()).toBe(12);
    expect(loop.frame()).toBe(0);
    expect(log).toEqual([]);
  });

  it("time scale speeds the live loop up or down", () => {
    const driver = manualDriver();
    const loop = createLoop({ update: () => {}, driver, startPaused: false });
    loop.setScale(2);
    loop.start();
    driver.fire(0);
    driver.fire(50); // 50 ms × 2 = 6 ticks, capped at 5
    expect(loop.frame()).toBe(5);
    loop.setScale(0.5);
    driver.fire(150); // 100 ms × 0.5 = 3 ticks
    expect(loop.frame()).toBe(8);
    expect(() => loop.setScale(0)).toThrow(RangeError);
  });

  it("renders every driver callback with alpha = leftover fraction of a tick", () => {
    const driver = manualDriver();
    const alphas: number[] = [];
    const loop = createLoop({ update: () => {}, render: (a) => alphas.push(a), driver });
    loop.start();
    loop.resume();
    driver.fire(0);
    driver.fire(25);
    expect(alphas[0]).toBe(0);
    expect(alphas[1]).toBeCloseTo(0.5, 9);
    loop.pause();
    driver.fire(100);
    expect(alphas).toHaveLength(3); // still draws while paused
  });

  it("stop cancels the driver; start twice keeps one callback chain", () => {
    const driver = manualDriver();
    const loop = createLoop({ update: () => {}, driver });
    loop.start();
    loop.start();
    expect(driver.pending()).toBe(1);
    loop.stop();
    expect(driver.pending()).toBe(0);
    expect(loop.isRunning()).toBe(false);
  });

  it("reset puts the frame counter back and clears the accumulator", () => {
    const loop = createLoop({ update: () => {} });
    loop.step(10);
    loop.reset();
    expect(loop.frame()).toBe(0);
    loop.reset(120);
    expect(loop.frame()).toBe(120);
    expect(() => loop.reset(-1)).toThrow(RangeError);
  });

  it("checkpoint frames match the contract", () => {
    expect(LOOP_CHECKPOINT_EVERY).toBe(CHECKPOINT_EVERY);
    expect([0, 59, 60, 120, 121].map(isCheckpointFrame)).toEqual([true, false, true, true, false]);
  });

  it("rafDriver wraps an injected requestAnimationFrame", () => {
    const calls: string[] = [];
    let cb: ((t: number) => void) | undefined;
    const d = rafDriver({
      requestAnimationFrame: (f) => {
        cb = f;
        calls.push("req");
        return 7;
      },
      cancelAnimationFrame: (h) => calls.push(`cancel${h}`),
    });
    const got: number[] = [];
    const h = d.request((t) => got.push(t));
    cb?.(16);
    d.cancel(h);
    expect(got).toEqual([16]);
    expect(calls).toEqual(["req", "cancel7"]);
  });
});
