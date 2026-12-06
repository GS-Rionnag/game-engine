import { describe, expect, it } from "vitest";
import {
  easeOutStrong,
  lerpPoint,
  MOVE_MS,
  prefersReducedMotion,
  setReducedMotionOverride,
  tweenStep,
} from "../src/view/motion";

describe("easeOutStrong", () => {
  it("runs from 0 to 1 and is front-loaded", () => {
    expect(easeOutStrong(0)).toBe(0);
    expect(easeOutStrong(1)).toBe(1);
    expect(easeOutStrong(0.3)).toBeGreaterThan(0.6);
  });
  it("never decreases and clamps outside [0, 1]", () => {
    let prev = -1;
    for (let i = 0; i <= 20; i++) {
      const v = easeOutStrong(i / 20);
      expect(v).toBeGreaterThanOrEqual(prev);
      prev = v;
    }
    expect(easeOutStrong(-1)).toBe(0);
    expect(easeOutStrong(5)).toBe(1);
  });
});

describe("tweenStep", () => {
  it("is eased progress over the duration", () => {
    expect(tweenStep(0, MOVE_MS)).toBe(0);
    expect(tweenStep(MOVE_MS, MOVE_MS)).toBe(1);
    expect(tweenStep(MOVE_MS / 2, MOVE_MS)).toBe(easeOutStrong(0.5));
  });
  it("is instant for a zero duration (reduced motion)", () => {
    expect(tweenStep(0, 0)).toBe(1);
  });
});

describe("lerpPoint", () => {
  it("interpolates both axes", () => {
    expect(lerpPoint({ x: 0, y: 10 }, { x: 10, y: 20 }, 0.5)).toEqual({ x: 5, y: 15 });
  });
});

describe("reduced-motion override", () => {
  it("the host setting wins over the OS query, and undefined clears it", () => {
    setReducedMotionOverride(true);
    expect(prefersReducedMotion()).toBe(true);
    setReducedMotionOverride(false);
    expect(prefersReducedMotion()).toBe(false);
    setReducedMotionOverride(undefined);
    expect(prefersReducedMotion()).toBe(false); // no matchMedia in node
  });
});
