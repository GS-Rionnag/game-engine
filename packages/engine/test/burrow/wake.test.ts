import { describe, expect, it } from "vitest";
import {
  DIRECTOR_DEBOUNCE_MS,
  due,
  onTrigger,
  onTurnEnd,
  onTurnStart,
  WAKE_IDLE,
  type WakeState,
} from "../../src/burrow";

/** Drives a wake state like the engine would: returns how many turns started over the run. */
function countTurns(triggers: number[], until: number, turnMs = 0): number {
  let s: WakeState = WAKE_IDLE;
  let turns = 0;
  let endAt: number | undefined;
  const pending = [...triggers].sort((a, b) => a - b);
  for (let t = 0; t <= until; t += 10) {
    if (endAt !== undefined && t >= endAt) {
      s = onTurnEnd(s, t);
      endAt = undefined;
    }
    while (pending.length > 0 && (pending[0] as number) <= t) {
      pending.shift();
      s = onTrigger(s, t);
    }
    if (due(s, t)) {
      s = onTurnStart(s, t);
      turns++;
      endAt = t + turnMs;
      if (turnMs === 0) {
        s = onTurnEnd(s, t);
        endAt = undefined;
      }
    }
  }
  return turns;
}

describe("wake", () => {
  it("starts idle and is never due without a trigger", () => {
    expect(WAKE_IDLE).toEqual({ running: false, pending: false });
    expect(due(WAKE_IDLE, 1e9)).toBe(false);
  });

  it("a trigger makes a turn due after the debounce", () => {
    const s = onTrigger(WAKE_IDLE, 1000);
    expect(s).toEqual({ running: false, pending: true, dueAt: 1000 + DIRECTOR_DEBOUNCE_MS });
    expect(due(s, 1000 + DIRECTOR_DEBOUNCE_MS - 1)).toBe(false);
    expect(due(s, 1000 + DIRECTOR_DEBOUNCE_MS)).toBe(true);
  });

  it("10 triggers within the debounce coalesce into 1 due turn at the earliest dueAt", () => {
    let s = WAKE_IDLE;
    for (let i = 0; i < 10; i++) s = onTrigger(s, 100 + i * 150);
    expect(s.dueAt).toBe(100 + DIRECTOR_DEBOUNCE_MS);
    expect(countTurns([0, 100, 200, 300, 400, 500, 600, 700, 800, 900], 10_000)).toBe(1);
  });

  it("honours a custom debounce", () => {
    expect(onTrigger(WAKE_IDLE, 50, 500).dueAt).toBe(550);
  });

  it("a trigger during a running turn queues exactly one follow-up", () => {
    let s = onTurnStart(onTrigger(WAKE_IDLE, 0), DIRECTOR_DEBOUNCE_MS);
    expect(s).toEqual({ running: true, pending: false });
    for (let i = 0; i < 5; i++) s = onTrigger(s, 3000 + i);
    expect(s).toEqual({ running: true, pending: true });
    expect(due(s, 1e9)).toBe(false); // never due while a turn runs
    s = onTurnEnd(s, 5000);
    expect(s).toEqual({ running: false, pending: true, dueAt: 5000 + DIRECTOR_DEBOUNCE_MS });
    expect(due(s, 5000 + DIRECTOR_DEBOUNCE_MS)).toBe(true);
    s = onTurnEnd(onTurnStart(s, 7000), 8000);
    expect(s).toEqual(WAKE_IDLE); // the follow-up ran; nothing more is queued
    expect(countTurns([0, 2500, 2600, 2700], 20_000, 1000)).toBe(2);
  });

  it("a turn that ends with nothing queued goes idle", () => {
    const s = onTurnEnd(onTurnStart(onTrigger(WAKE_IDLE, 0), 2000), 3000);
    expect(s).toEqual(WAKE_IDLE);
    expect(due(s, 1e9)).toBe(false);
  });

  it("is pure: inputs are never mutated", () => {
    const s: WakeState = Object.freeze({ running: false, pending: false });
    expect(() => onTurnEnd(onTurnStart(onTrigger(s, 0), 2000), 2500)).not.toThrow();
    expect(s).toEqual({ running: false, pending: false });
  });
});
