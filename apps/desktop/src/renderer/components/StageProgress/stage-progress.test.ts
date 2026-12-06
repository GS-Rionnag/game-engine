import { describe, expect, it } from "vitest";
import { INDETERMINATE_FRACTION, progressFraction, progressText } from "./progress";

describe("progressFraction", () => {
  it("is null (indeterminate) until done/total arrive", () => {
    expect(progressFraction(undefined, undefined)).toBeNull();
    expect(progressFraction(3, undefined)).toBeNull();
    expect(progressFraction(undefined, 7)).toBeNull();
    expect(progressFraction(0, 0)).toBeNull();
  });
  it("clamps to 0..1", () => {
    expect(progressFraction(3, 6)).toBe(0.5);
    expect(progressFraction(9, 6)).toBe(1);
    expect(progressFraction(-1, 6)).toBe(0);
  });
  it("draws the indeterminate segment at 30 %", () => {
    expect(INDETERMINATE_FRACTION).toBe(0.3);
  });
});

describe("progressText", () => {
  it("says done of total with the unit", () => {
    expect(progressText(3, 7, "checks")).toBe("3 of 7 checks");
    expect(progressText(3, 7)).toBe("3 of 7");
  });
  it("says it has started when the total is unknown", () => {
    expect(progressText(undefined, undefined, "checks")).toBe("Started");
  });
});
