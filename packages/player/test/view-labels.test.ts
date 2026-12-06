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
  const R = 13;
  const at = (cx: number, cy = 100) => ({ cx, cy, w: 60, h: 12 });
  it("puts a label below its token by default", () => {
    const [l] = layoutLabels([at(100)], R, bounds);
    expect(l).toEqual({ cx: 100, top: 100 + R + 3, side: "below" });
  });
  it("moves a label above when a neighbour's name sits where it would go", () => {
    // Close enough that the two names collide below, far enough that the discs do not touch.
    const [a, b] = layoutLabels([at(100), at(150)], R, bounds);
    expect(a?.side).toBe("below");
    expect(b?.side).toBe("above");
    expect(b?.top).toBe(100 - R - 3 - 12);
  });
  it("keeps distant labels on the same side", () => {
    const out = layoutLabels([at(60), at(300)], R, bounds);
    expect(out.map((l) => l?.side)).toEqual(["below", "below"]);
  });
  it("flips above rather than clip the bottom edge, and clamps sideways", () => {
    const [l] = layoutLabels([at(35, 190)], R, bounds);
    expect(l?.side).toBe("above");
    const [edge] = layoutLabels([at(5, 190)], R, bounds);
    expect(edge?.cx).toBe(30);
  });
  it("never lands a name on another token, even one with no name shown", () => {
    const [l] = layoutLabels([at(100)], R, bounds, [
      { kind: "circle", cx: 100, cy: 100 + R + 3 + 8, r: R + 6 },
    ]);
    expect(l?.side).toBe("above");
  });
  it("treats the other named tokens as obstacles", () => {
    // Token b's disc sits under a's below-spot, so a goes above rather than across b.
    const [a] = layoutLabels([at(100), { cx: 100, cy: 100 + R + 3 + 6, w: 60, h: 12 }], R, bounds);
    expect(a?.side).toBe("above");
  });
  it("tries the sides when above and below are taken", () => {
    const [l] = layoutLabels([at(200)], R, bounds, [
      { kind: "rect", l: 150, t: 100 + R, w: 100, h: 30 },
      { kind: "rect", l: 150, t: 100 - R - 30, w: 100, h: 30 },
    ]);
    expect(l?.side).toBe("right");
    expect(l?.cx).toBe(200 + R + 3 + 30);
    expect(l?.top).toBe(94);
  });
  it("falls to the left when the right is taken too", () => {
    const [l] = layoutLabels([at(200)], R, bounds, [
      { kind: "rect", l: 150, t: 100 + R, w: 100, h: 30 },
      { kind: "rect", l: 150, t: 100 - R - 30, w: 100, h: 30 },
      { kind: "rect", l: 200 + R, t: 90, w: 80, h: 20 },
    ]);
    expect(l?.side).toBe("left");
  });
  it("hides a name with nowhere clear, unless it is forced", () => {
    const walls = [{ kind: "rect" as const, l: 0, t: 0, w: 400, h: 200 }];
    expect(layoutLabels([at(200)], R, bounds, walls)).toEqual([null]);
    const [forced] = layoutLabels([{ ...at(200), force: true }], R, bounds, walls);
    expect(forced?.side).toBe("below");
  });
  it("never leaves the bounds", () => {
    expect(layoutLabels([at(200, 100)], R, { w: 400, h: 20 })).toEqual([null]);
  });
});
