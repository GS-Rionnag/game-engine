import { describe, expect, it } from "vitest";
import { LABEL_RANGE, labelVisible, layoutLabels } from "../src/view/labels";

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

describe("layoutLabels", () => {
  const bounds = { w: 400, h: 200 };
  const at = (cx: number, cy = 100) => ({ cx, cy, w: 60, h: 12 });
  it("puts a label below its token by default", () => {
    const [l] = layoutLabels([at(100)], 13, bounds);
    expect(l).toEqual({ cx: 100, top: 100 + 13 + 3, side: "below" });
  });
  it("moves a label above when one already sits where it would go", () => {
    const [a, b] = layoutLabels([at(100), at(120)], 13, bounds);
    expect(a?.side).toBe("below");
    expect(b?.side).toBe("above");
    expect(b?.top).toBe(100 - 13 - 3 - 12);
  });
  it("keeps distant labels on the same side", () => {
    const out = layoutLabels([at(60), at(300)], 13, bounds);
    expect(out.map((l) => l.side)).toEqual(["below", "below"]);
  });
  it("flips above rather than clip the bottom edge, and clamps sideways", () => {
    const [l] = layoutLabels([at(5, 190)], 13, bounds);
    expect(l?.side).toBe("above");
    expect(l?.cx).toBe(30);
  });
});
