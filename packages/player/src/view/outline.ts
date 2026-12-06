import type { BlueprintPlace } from "@ce/contracts";

type Pt = { x: number; y: number };

/** A closed boundary of the open floor, in tile-grid corner coordinates (not pixels). */
export interface Loop {
  points: Pt[];
  /** `door[i]` marks the edge from `points[i]` to the next point as the gap at an exit. */
  door: boolean[];
  /** An island of wall inside the floor rather than the room's outer edge. */
  hole: boolean;
}

export interface RoomShape {
  loops: Loop[];
}

const WALL = 1;

type TileGrid = Pick<BlueprintPlace, "tiles" | "exits">;

const kindAt = (place: TileGrid, x: number, y: number): number | undefined => place.tiles[y]?.[x];

/** Floor, rug and door tiles are open; walls, unknown kinds and the world's edge are not. */
export const isOpenKind = (kind: number | undefined): boolean =>
  kind === 0 || kind === 2 || kind === 3;

/** An exit tile with solid or edge on at least one side: the doorway through the room's wall. */
export function doorTiles(place: TileGrid): Set<string> {
  const doors = new Set<string>();
  for (const { at } of place.exits) {
    if (!isOpenKind(kindAt(place, at.x, at.y))) continue;
    const sides = [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const;
    if (sides.some(([dx, dy]) => !isOpenKind(kindAt(place, at.x + dx, at.y + dy)))) {
      doors.add(`${at.x},${at.y}`);
    }
  }
  return doors;
}

type Edge = { from: Pt; to: Pt; door: boolean };
const key = (p: Pt) => `${p.x},${p.y}`;

/**
 * The outline of the room's open floor, as loops of grid corners. Exits that sit in the wall are
 * left out of the floor and their edges flagged, so the outline can leave a gap there.
 */
export function roomShape(place: TileGrid): RoomShape {
  const doors = doorTiles(place);
  const open = (x: number, y: number) => isOpenKind(kindAt(place, x, y)) && !doors.has(`${x},${y}`);
  // Clockwise on screen (y down): the floor is always on the right of an edge.
  const edges: Edge[] = [];
  place.tiles.forEach((row, y) => {
    row.forEach((_, x) => {
      if (!open(x, y)) return;
      const side = (nx: number, ny: number, from: Pt, to: Pt) => {
        if (!open(nx, ny)) edges.push({ from, to, door: doors.has(`${nx},${ny}`) });
      };
      side(x, y - 1, { x, y }, { x: x + 1, y });
      side(x + 1, y, { x: x + 1, y }, { x: x + 1, y: y + 1 });
      side(x, y + 1, { x: x + 1, y: y + 1 }, { x, y: y + 1 });
      side(x - 1, y, { x, y: y + 1 }, { x, y });
    });
  });

  const byStart = new Map<string, Edge[]>();
  for (const e of edges) {
    const list = byStart.get(key(e.from)) ?? [];
    list.push(e);
    byStart.set(key(e.from), list);
  }
  const used = new Set<Edge>();
  const loops: Loop[] = [];
  for (const first of edges) {
    if (used.has(first)) continue;
    const chain: Edge[] = [];
    let cur: Edge | undefined = first;
    while (cur && !used.has(cur)) {
      used.add(cur);
      chain.push(cur);
      cur = byStart.get(key(cur.to))?.find((e) => !used.has(e));
    }
    loops.push(toLoop(chain));
  }
  return { loops };
}

function toLoop(chain: Edge[]): Loop {
  // Drop corners that sit in the middle of a straight run with the same door status on both sides.
  const keep = chain.map((e, i) => {
    const prev = chain[(i + chain.length - 1) % chain.length];
    if (!prev) return true;
    const straight =
      (prev.to.x - prev.from.x) * (e.to.y - e.from.y) ===
      (prev.to.y - prev.from.y) * (e.to.x - e.from.x);
    return !(straight && prev.door === e.door);
  });
  const points: Pt[] = [];
  const door: boolean[] = [];
  chain.forEach((e, i) => {
    if (keep[i]) {
      points.push(e.from);
      door.push(e.door);
    }
  });
  let area = 0;
  points.forEach((p, i) => {
    const q = points[(i + 1) % points.length];
    if (q) area += p.x * q.y - q.x * p.y;
  });
  // Positive shoelace area is clockwise on screen: an outer boundary. Negative is a hole.
  return { points, door, hole: area < 0 };
}

/** The strokes that draw a loop: the whole ring, or its pieces between door gaps. */
export function strokeRuns(loop: Loop): { points: Pt[]; closed: boolean }[] {
  const n = loop.points.length;
  if (!loop.door.some(Boolean)) return [{ points: loop.points, closed: true }];
  // Start just after a door edge so no run wraps around the array end.
  const start = loop.door.findIndex((d, i) => d && !loop.door[(i + 1) % n]);
  if (start < 0) return [];
  const runs: { points: Pt[]; closed: boolean }[] = [];
  let current: Pt[] = [];
  for (let step = 1; step <= n; step++) {
    const i = (start + step) % n;
    const p = loop.points[i];
    const q = loop.points[(i + 1) % n];
    if (!p || !q) continue;
    if (loop.door[i]) {
      if (current.length > 0) {
        current.push(p);
        runs.push({ points: current, closed: false });
        current = [];
      }
    } else {
      current.push(p);
    }
  }
  if (current.length > 0) runs.push({ points: current, closed: false });
  return runs;
}

export type PathOp =
  | { op: "M"; x: number; y: number }
  | { op: "L"; x: number; y: number }
  | { op: "Q"; cx: number; cy: number; x: number; y: number };

const toward = (from: Pt, to: Pt, dist: number): Pt => {
  const len = Math.hypot(to.x - from.x, to.y - from.y) || 1;
  return { x: from.x + ((to.x - from.x) / len) * dist, y: from.y + ((to.y - from.y) / len) * dist };
};

/**
 * A polyline with rounded corners: straight edges joined by a quadratic through each corner.
 * Open runs keep square ends. The radius never exceeds half the shortest edge, so neighbouring
 * corners cannot overlap.
 */
export function roundedPath(points: readonly Pt[], closed: boolean, radius: number): PathOp[] {
  const n = points.length;
  if (n < 2) return [];
  let shortest = Number.POSITIVE_INFINITY;
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const a = points[i];
    const b = points[(i + 1) % n];
    if (a && b) shortest = Math.min(shortest, Math.hypot(b.x - a.x, b.y - a.y));
  }
  const r = Math.min(radius, shortest / 2);
  const ops: PathOp[] = [];
  const first = points[0];
  const last = points[n - 1];
  if (!first || !last) return ops;
  if (closed) {
    const start = toward(first, points[1] ?? first, r);
    ops.push({ op: "M", x: start.x, y: start.y });
  } else {
    ops.push({ op: "M", x: first.x, y: first.y });
  }
  // A closed shape starts on the edge after corner 0, so corner 0 is drawn last and closes it.
  for (let step = 1; step < (closed ? n + 1 : n - 1); step++) {
    const i = step % n;
    const prev = points[(i + n - 1) % n];
    const cur = points[i];
    const next = points[(i + 1) % n];
    if (!prev || !cur || !next) continue;
    const a = toward(cur, prev, r);
    const b = toward(cur, next, r);
    ops.push({ op: "L", x: a.x, y: a.y });
    ops.push({ op: "Q", cx: cur.x, cy: cur.y, x: b.x, y: b.y });
  }
  if (!closed) ops.push({ op: "L", x: last.x, y: last.y });
  return ops;
}

export interface Bounds {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/**
 * The tile rectangle worth showing: the open floor, every exit and any `extra` tiles. The solid
 * margin around it is cropped so the room fills the frame.
 */
export function roomBounds(place: TileGrid, extra: readonly Pt[] = []): Bounds {
  const pts: Pt[] = [...extra, ...place.exits.map((e) => e.at)];
  place.tiles.forEach((row, y) => {
    row.forEach((kind, x) => {
      if (kind !== WALL) pts.push({ x, y });
    });
  });
  if (pts.length === 0) return { x0: 0, y0: 0, x1: 0, y1: 0 };
  return {
    x0: Math.min(...pts.map((p) => p.x)),
    y0: Math.min(...pts.map((p) => p.y)),
    x1: Math.max(...pts.map((p) => p.x)),
    y1: Math.max(...pts.map((p) => p.y)),
  };
}
