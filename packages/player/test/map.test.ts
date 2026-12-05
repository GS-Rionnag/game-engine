import { describe, expect, it } from "vitest";
import { layoutPlace, tryMove } from "../src/map";

const place = {
  tiles: [
    [0, 0, 0],
    [0, 1, 0],
  ],
  collision: [
    [false, false, false],
    [false, true, false],
  ],
};

describe("layoutPlace", () => {
  it("lays out a 3x2 place in pixels", () => {
    const l = layoutPlace(place, 32);
    expect(l.tiles).toHaveLength(6);
    expect(l.size).toEqual({ w: 96, h: 64 });
    expect(l.tiles[4]).toEqual({ x: 32, y: 32, kind: 1 });
  });
  it("throws on non-rectangular tiles", () => {
    expect(() => layoutPlace({ tiles: [[0, 0], [0]] }, 32)).toThrow(/non-rectangular/);
  });
});

describe("tryMove", () => {
  it("moves into free tiles", () => {
    expect(tryMove(place, { x: 0, y: 0 }, "right")).toEqual({ x: 1, y: 0 });
  });
  it("blocks on collision", () => {
    expect(tryMove(place, { x: 1, y: 0 }, "down")).toEqual({ x: 1, y: 0 });
  });
  it("blocks on bounds", () => {
    expect(tryMove(place, { x: 0, y: 0 }, "up")).toEqual({ x: 0, y: 0 });
    expect(tryMove(place, { x: 2, y: 1 }, "right")).toEqual({ x: 2, y: 1 });
  });
});
