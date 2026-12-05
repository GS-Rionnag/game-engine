import { describe, expect, it } from "vitest";
import { LABEL_RANGE, labelVisible } from "../src/view/labels";

describe("labelVisible", () => {
  it("shows tokens within range, including diagonals", () => {
    expect(labelVisible({ x: 3, y: 3 }, { x: 3, y: 3 })).toBe(true);
    expect(labelVisible({ x: 5, y: 5 }, { x: 3, y: 3 })).toBe(true);
  });
  it("hides tokens beyond range", () => {
    expect(labelVisible({ x: 3 + LABEL_RANGE + 1, y: 3 }, { x: 3, y: 3 })).toBe(false);
    expect(labelVisible({ x: 0, y: 9 }, { x: 3, y: 3 })).toBe(false);
  });
});
