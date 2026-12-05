import { describe, expect, it } from "vitest";
import { chunkSteps, clampLabelX, easeToward, fitScale, labelSide } from "../src/sim";

describe("chunkSteps", () => {
  it("sums exactly to ms with chunks no larger than the max step", () => {
    const c = chunkSteps(1000, 16);
    expect(c.reduce((a, b) => a + b, 0)).toBeCloseTo(1000, 9);
    expect(Math.max(...c)).toBeLessThanOrEqual(16);
  });
  it("returns nothing for zero, negative or NaN", () => {
    expect(chunkSteps(0)).toEqual([]);
    expect(chunkSteps(-5)).toEqual([]);
    expect(chunkSteps(Number.NaN)).toEqual([]);
  });
  it("is independent of call history (deterministic)", () => {
    expect(chunkSteps(250)).toEqual(chunkSteps(250));
  });
});

describe("easeToward", () => {
  it("is deterministic when applied chunk by chunk", () => {
    const run = () => chunkSteps(1000).reduce((p, dt) => easeToward(p, 100, dt), 0);
    expect(run()).toBe(run());
    expect(run()).toBeGreaterThan(99);
  });
  it("never overshoots", () => {
    expect(easeToward(0, 10, 1e6)).toBe(10);
  });
});

describe("labelSide", () => {
  it("puts the label below when it would clip the top", () => {
    expect(labelSide(16, 32, 13)).toBe("below");
  });
  it("puts it above otherwise", () => {
    expect(labelSide(48, 32, 13)).toBe("above");
  });
});

describe("clampLabelX", () => {
  it("keeps the label inside the world", () => {
    expect(clampLabelX(2, 25, 0, 200)).toBe(25);
    expect(clampLabelX(199, 25, 0, 200)).toBe(175);
    expect(clampLabelX(100, 25, 0, 200)).toBe(100);
  });
});

describe("fitScale", () => {
  it("fits keeping aspect", () => {
    expect(fitScale(100, 50, 200, 200)).toBe(2);
    expect(fitScale(100, 50, 400, 50)).toBe(1);
  });
  it("falls back to width when height is unknown, and 1 when both are", () => {
    expect(fitScale(100, 50, 300, 0)).toBe(3);
    expect(fitScale(100, 50, 0, 0)).toBe(1);
  });
});
