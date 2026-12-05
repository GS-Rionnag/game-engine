import type { BlueprintPlace } from "@ce/contracts";

export type Dir = "up" | "down" | "left" | "right";
export type Layout = {
  tiles: { x: number; y: number; kind: number }[];
  size: { w: number; h: number };
};

/** Converts a place's tile grid to pixel-positioned tiles. Throws if the grid is not rectangular. */
export function layoutPlace(place: Pick<BlueprintPlace, "tiles">, tileSize: number): Layout {
  const rows = place.tiles;
  const cols = rows[0]?.length ?? 0;
  const tiles: Layout["tiles"] = [];
  rows.forEach((row, y) => {
    if (row.length !== cols) {
      throw new Error(
        `non-rectangular tiles: row ${y} has ${row.length} columns, expected ${cols}`,
      );
    }
    row.forEach((kind, x) => {
      tiles.push({ x: x * tileSize, y: y * tileSize, kind });
    });
  });
  return { tiles, size: { w: cols * tileSize, h: rows.length * tileSize } };
}

const DELTAS: Record<Dir, { x: number; y: number }> = {
  up: { x: 0, y: -1 },
  down: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
};

/** Moves one tile in `dir`; returns the original position if out of bounds or blocked. */
export function tryMove(
  place: Pick<BlueprintPlace, "tiles" | "collision">,
  pos: { x: number; y: number },
  dir: Dir,
): { x: number; y: number } {
  const d = DELTAS[dir];
  const nx = pos.x + d.x;
  const ny = pos.y + d.y;
  const row = place.collision[ny];
  if (ny < 0 || ny >= place.tiles.length || nx < 0 || nx >= (place.tiles[0]?.length ?? 0) || !row) {
    return pos;
  }
  if (row[nx] !== false) return pos;
  return { x: nx, y: ny };
}
