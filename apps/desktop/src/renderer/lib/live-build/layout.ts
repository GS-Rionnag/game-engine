/**
 * The abstract board plan (as in the Red Thread mockup): rooms as walled rectangles laid out by their exits, pieces
 * on tile centres. Units are tiles; the board pane scales the plan to fit (`fitViewBox`). Pure, so the thread
 * overlay can compute anchors (`boardAnchor`) without reading the DOM per frame.
 */
import type { BoardElement, Side, Tile } from "./model";

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface Point {
  x: number;
  y: number;
}
interface Door extends Point {
  roomKey: string;
  side: Side;
}
export interface BoardLayout {
  rooms: Map<string, Rect>;
  /** Centre of every piece, clue and dialogue mark, by element key. Rooms anchor at their top-centre wall. */
  points: Map<string, Point>;
  doors: Door[];
  corridors: [Point, Point][];
  bounds: Rect;
}

/** Tiles between neighbouring rooms (room for the corridor). */
const GAP = 1.5;
const PAD = 1;

const overlaps = (a: Rect, b: Rect) =>
  a.x < b.x + b.w + 0.5 && b.x < a.x + a.w + 0.5 && a.y < b.y + b.h + 0.5 && b.y < a.y + a.h + 0.5;

function beside(r: Rect, size: { w: number; h: number }, side: Side): Rect {
  const { w, h } = size;
  switch (side) {
    case "east":
      return { x: r.x + r.w + GAP, y: r.y + Math.round((r.h - h) / 2), w, h };
    case "west":
      return { x: r.x - GAP - w, y: r.y + Math.round((r.h - h) / 2), w, h };
    case "north":
      return { x: r.x + Math.round((r.w - w) / 2), y: r.y - GAP - h, w, h };
    case "south":
      return { x: r.x + Math.round((r.w - w) / 2), y: r.y + r.h + GAP, w, h };
  }
}

function doorTile(size: { w: number; h: number }, side: Side, at?: Tile): Tile {
  if (at) return at;
  switch (side) {
    case "east":
      return { x: size.w - 1, y: Math.floor(size.h / 2) };
    case "west":
      return { x: 0, y: Math.floor(size.h / 2) };
    case "north":
      return { x: Math.floor(size.w / 2), y: 0 };
    case "south":
      return { x: Math.floor(size.w / 2), y: size.h - 1 };
  }
}

function doorPoint(r: Rect, side: Side, t: Tile): Point {
  switch (side) {
    case "east":
      return { x: r.x + r.w, y: r.y + t.y + 0.5 };
    case "west":
      return { x: r.x, y: r.y + t.y + 0.5 };
    case "north":
      return { x: r.x + t.x + 0.5, y: r.y };
    case "south":
      return { x: r.x + t.x + 0.5, y: r.y + r.h };
  }
}

export function layoutBoard(elements: readonly BoardElement[]): BoardLayout {
  const roomEls = elements.filter((e) => e.kind === "room" && e.size);
  const byPlace = new Map(roomEls.map((e) => [e.placeId ?? e.id, e]));
  const placed = new Map<string, Rect>();
  const free = (r: Rect) => [...placed.values()].every((o) => !overlaps(o, r));

  for (const start of roomEls) {
    const startId = start.placeId ?? start.id;
    if (placed.has(startId) || !start.size) continue;
    if (placed.size === 0) placed.set(startId, { x: 0, y: 0, ...start.size });
    else {
      const all = [...placed.values()];
      const right = Math.max(...all.map((r) => r.x + r.w));
      placed.set(startId, { x: right + GAP, y: Math.min(...all.map((r) => r.y)), ...start.size });
    }
    const queue = [startId];
    while (queue.length > 0) {
      const id = queue.shift() as string;
      const from = placed.get(id) as Rect;
      for (const exit of byPlace.get(id)?.exits ?? []) {
        const target = byPlace.get(exit.to);
        if (!target?.size || placed.has(exit.to)) continue;
        let r = beside(from, target.size, exit.side);
        // Slide along the wall until it no longer overlaps a placed room.
        const along = exit.side === "east" || exit.side === "west" ? "y" : "x";
        for (let step = 1; !free(r) && step < 40; step++)
          r = { ...r, [along]: r[along] + (step % 2 ? step : -step) };
        placed.set(exit.to, r);
        queue.push(exit.to);
      }
    }
  }

  const rooms = new Map<string, Rect>();
  const points = new Map<string, Point>();
  const doors: Door[] = [];
  const doorAt = new Map<string, Point>();
  for (const e of roomEls) {
    const r = placed.get(e.placeId ?? e.id);
    if (!r || !e.size) continue;
    rooms.set(e.key, r);
    points.set(e.key, { x: r.x + r.w / 2, y: r.y });
    for (const exit of e.exits ?? []) {
      const p = doorPoint(r, exit.side, doorTile(e.size, exit.side, exit.at));
      doors.push({ ...p, roomKey: e.key, side: exit.side });
      doorAt.set(`${e.placeId ?? e.id}>${exit.to}`, p);
    }
  }
  const corridors: [Point, Point][] = [];
  for (const [pair, a] of doorAt) {
    const [from, to] = pair.split(">") as [string, string];
    const b = doorAt.get(`${to}>${from}`);
    if (b && from < to) corridors.push([a, b]);
  }

  for (const e of elements) {
    if ((e.kind === "cast" || e.kind === "object") && e.placeId && e.tile) {
      const room = byPlace.get(e.placeId);
      const r = room && rooms.get(room.key);
      if (r) points.set(e.key, { x: r.x + e.tile.x + 0.5, y: r.y + e.tile.y + 0.5 });
    }
  }
  for (const e of elements) {
    if ((e.kind === "clue" || e.kind === "dialogue") && e.hostKey) {
      const host = points.get(e.hostKey);
      if (host) points.set(e.key, host);
    }
  }

  const all = [...rooms.values()];
  const bounds =
    all.length === 0
      ? { x: 0, y: 0, w: 1, h: 1 }
      : (() => {
          const x0 = Math.min(...all.map((r) => r.x)) - PAD;
          const y0 = Math.min(...all.map((r) => r.y)) - PAD;
          const x1 = Math.max(...all.map((r) => r.x + r.w)) + PAD;
          const y1 = Math.max(...all.map((r) => r.y + r.h)) + PAD;
          return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
        })();
  return { rooms, points, doors, corridors, bounds };
}

/** Like `preserveAspectRatio="xMidYMid meet"`: plan units → pane pixels is `p * scale + o`. */
export function fitViewBox(
  pane: { width: number; height: number },
  vb: Rect,
): { scale: number; ox: number; oy: number } {
  const scale = Math.min(pane.width / vb.w, pane.height / vb.h);
  return {
    scale,
    ox: (pane.width - vb.w * scale) / 2 - vb.x * scale,
    oy: (pane.height - vb.h * scale) / 2 - vb.y * scale,
  };
}

const MINOR = new Set(["the", "a", "an"]);

/** Token initials: the first letter of the first real word; a later clash takes two letters ("K", "Kn"). */
export function castInitials(names: readonly string[]): string[] {
  const out: string[] = [];
  for (const name of names) {
    const word = name.split(/\s+/).find((w) => w && !MINOR.has(w.toLowerCase())) ?? name;
    const one = word.charAt(0).toUpperCase();
    out.push(out.includes(one) ? one + word.charAt(1).toLowerCase() : one);
  }
  return out;
}

const LABEL_MAX = 20;

/** A short name for a piece on the plan: no leading "The", no "and …" tail, a cast member without "of Hearts". */
export function boardLabel(name: string, kind: "cast" | "object"): string {
  let s = name.replace(/^The\s+/, "").split(" and ")[0] ?? name;
  if (kind === "cast") s = s.replace(/\s+of\s+[A-Z][\w-]*$/, "");
  return s.length > LABEL_MAX ? `${s.slice(0, LABEL_MAX - 1).trimEnd()}…` : s;
}
