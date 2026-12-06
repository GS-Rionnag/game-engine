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

interface Box {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

export interface LabelItem {
  key: string;
  /** Piece centre, in the label's own units (the board pane draws labels at a screen-constant size). */
  x: number;
  y: number;
  /** Half the piece's size (a token's radius, half a furniture square). */
  half: number;
  text: string;
  /** The room it stands in: labels stay inside. */
  room?: Rect;
  /** Other marks around the piece a label should not cover (dialogue bubble, knots), relative to its centre. */
  marks?: Box[];
}

type LabelSide = "below" | "right" | "left" | "above";

export interface PlacedLabel {
  side: LabelSide;
  /** Text position relative to the piece centre, and its anchor. */
  x: number;
  y: number;
  anchor: "middle" | "start" | "end";
  text: string;
  /** The full name (a tooltip when the label had to be shortened). */
  full: string;
  /** Where the label sits, in absolute units. */
  box: Box;
}

const LABEL_H = 12;
/** A placement this clear counts as free (a graze of a mark). */
const GOOD_ENOUGH = 12;
const SIDES: LabelSide[] = ["below", "right", "left", "above"];

function candidate(side: LabelSide, half: number, w: number) {
  switch (side) {
    case "below":
      return {
        x: 0,
        y: half + 13,
        anchor: "middle" as const,
        box: { x0: -w / 2, x1: w / 2, y0: half + 3, y1: half + 3 + LABEL_H },
      };
    case "above":
      return {
        x: 0,
        y: -(half + 6),
        anchor: "middle" as const,
        box: { x0: -w / 2, x1: w / 2, y0: -(half + 4 + LABEL_H), y1: -(half + 4) },
      };
    case "right":
      return {
        x: half + 5,
        y: 3.5,
        anchor: "start" as const,
        box: { x0: half + 4, x1: half + 5 + w, y0: -LABEL_H / 2, y1: LABEL_H / 2 },
      };
    case "left":
      return {
        x: -(half + 5),
        y: 3.5,
        anchor: "end" as const,
        box: { x0: -(half + 5 + w), x1: -(half + 4), y0: -LABEL_H / 2, y1: LABEL_H / 2 },
      };
  }
}

const area = (a: Box, b: Box) =>
  Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) *
  Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));

/** A shorter label: the first word, marked as cut. */
function shorten(text: string): string | null {
  const first = text.split(/\s+/)[0] ?? text;
  if (first !== text) return `${first.replace(/[,;:]$/, "")}…`;
  return text.length > 8 ? `${text.slice(0, 6)}…` : null;
}

/**
 * Board label placement: each piece's name goes below it, or to the right, left or above when that collides with a
 * label already placed, another piece, a mark beside a piece, or its room's walls. When no side is free the name is
 * shortened (the full name stays as its tooltip) and goes where it collides least. Greedy, in the order given.
 */
export function placeLabels(
  items: readonly LabelItem[],
  {
    measure,
    obstacles = [],
  }: {
    measure: (text: string) => number;
    /** Other things on the plan to keep clear of (room names), in the same units. */
    obstacles?: readonly Box[];
  },
): Map<string, PlacedLabel> {
  const pieces: Box[] = items.map((p) => ({
    x0: p.x - p.half,
    x1: p.x + p.half,
    y0: p.y - p.half,
    y1: p.y + p.half,
  }));
  const marks: Box[] = items.flatMap((p) =>
    (p.marks ?? []).map((m) => ({
      x0: p.x + m.x0,
      x1: p.x + m.x1,
      y0: p.y + m.y0,
      y1: p.y + m.y1,
    })),
  );
  const placed: Box[] = [...obstacles];
  const out = new Map<string, PlacedLabel>();
  items.forEach((p, i) => {
    const cost = (box: Box) => {
      let c = 0;
      for (const b of placed) c += area(box, b) * 4;
      pieces.forEach((b, j) => {
        if (j !== i) c += area(box, b) * 2;
      });
      // Marks (knots, badges, bubbles) are small and approximate: grazing one is fine.
      for (const b of marks) c += area(box, b) * 0.25;
      if (p.room) {
        const inner = {
          x0: p.room.x + 3,
          x1: p.room.x + p.room.w - 3,
          y0: p.room.y + 3,
          y1: p.room.y + p.room.h - 3,
        };
        c += (box.x1 - box.x0) * (box.y1 - box.y0) - area(box, inner);
      }
      return c;
    };
    const texts = [p.text, shorten(p.text)].filter((t): t is string => t !== null);
    let best: (PlacedLabel & { cost: number }) | null = null;
    for (const text of texts) {
      const w = measure(text);
      for (const side of SIDES) {
        const c = candidate(side, p.half, w);
        const box = {
          x0: p.x + c.box.x0,
          x1: p.x + c.box.x1,
          y0: p.y + c.box.y0,
          y1: p.y + c.box.y1,
        };
        const k = cost(box);
        // A shorter text must do strictly better to be chosen over the full name.
        if (!best || k < best.cost - (text === p.text ? 0 : 0.5))
          best = { side, x: c.x, y: c.y, anchor: c.anchor, text, full: p.text, box, cost: k };
        if (k <= GOOD_ENOUGH) break;
      }
      if (best && best.cost <= GOOD_ENOUGH) break;
    }
    if (!best) return;
    const { cost: _, ...label } = best;
    placed.push(label.box);
    out.set(p.key, label);
  });
  return out;
}
