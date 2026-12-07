/**
 * Idle wandering for the Dots (U7). Pure and deterministic: no DOM, no clock, no Math.random.
 *
 * The old crowd walked every Dot through shared space, and a parked Dot could wall a walker in. Here nobody ever
 * walks through shared space. The rest places are packed shoulder to shoulder, so first the Dots are SEATED a little
 * apart (a gentle, bounded spreading of their rest places through the free floor); then each Dot gets a PRIVATE CELL:
 * a rect of free floor grown out from its seat until it meets the stage's keep-out rects, the bounds, or another
 * Dot's cell (a gap apart). A Dot only ever moves inside its own cell, and cells never overlap, so:
 *
 *   - a Dot never enters a keep-out rect (board, status line, bubbles, chat, header strip), by construction;
 *   - two Dots never overlap or push each other: they cannot meet;
 *   - a parked Dot never blocks a walker: it only occupies its own cell.
 *
 * Inside the cell a Dot glides to a random waypoint (straight, eased in, slow), pauses, and picks another. The range is
 * convex, so a straight glide cannot leave it; as a safety net for a cell that changes under a walking Dot (a bubble
 * appears, a neighbour is assigned), a walker that has moved under `STUCK_PX` in `STUCK_S` seconds picks a new goal
 * toward the middle of its range, and after `STUCK_TRIES` failed goals it rests instead of pushing.
 *
 * Units are CSS px and seconds (`stepWander` takes milliseconds). Positions are a Dot's centre; `Reach` says how far
 * its drawing extends from that centre. Reduced motion never calls any of this: Dots stand at their rest places.
 */
import type { Rect, Vec } from "./crowd-sim";

/** How far a Dot's drawing reaches from its centre (body, shadow and the icon over its head). */
export type Reach = { l: number; r: number; u: number; d: number };
type Mood = "idle" | "nap";

export interface WanderDot {
  id: string;
  /** Its rest place: the centre it stands at when not drifting. */
  home: Vec;
  /** A napping Dot drifts even slower, with longer pauses. */
  mood?: Mood;
}

export interface WanderField {
  /** Where a Dot's drawn box may be (the stage's free area). */
  bounds: Rect;
  /** Rects no Dot's drawn box may touch: the board, the status line, the chat, work spots and bubbles. */
  keepOut: readonly Rect[];
}

export interface WanderCell {
  home: Vec;
  /** Where the Dot's centre may go (always contains `home`), or null: it stands still. */
  range: Rect | null;
}

// --- Tuning ------------------------------------------------------------------------------------------------------

/** A cell grows by this much per side per round. */
const GROW_STEP = 6;
/** Wandering stays near the rest place: a cell grows at most this far beyond the Dot's own box. */
const MAX_GROW_X = 90;
const MAX_GROW_Y = 54;
/** Seating: Dots are nudged apart until each has about this much free space around its box, and never more than
 *  this far from their rest place (they stay in their own part of the stage). */
const SPACE_X = 64;
const SPACE_Y = 44;
const SEAT_SHIFT_X = 150;
const SEAT_SHIFT_Y = 90;
const SPREAD_ITERS = 80;
const SPREAD_STEP = 0.3;
const PULL_HOME = 0.02;
/** A Dot's seat is nudged away from keep-out rects it is closer to than this. */
const WALL_SPACE = 22;
/** Clear space kept between two Dots' cells, and between a cell and a keep-out rect. */
const DOT_GAP = 10;
const KEEP_GAP = 6;
/** Inside its cell a Dot stays this far from the cell's edge (the swarm's spring may lag the target a little). */
const EDGE = 4;
/** An axis with less room than this is not walked at all. */
const MIN_ROOM = 12;

const CRUISE_MIN = 7; // px/s
const CRUISE_SPREAD = 6;
const NAP_CRUISE_MIN = 4;
const NAP_CRUISE_SPREAD = 4;
const ARRIVE_K = 0.9; // 1/s: arrive speed = ARRIVE_K * distance, so a glide eases out
const TAU_V = 0.45; // s: velocity smoothing, so a start and a stop are gentle
const MIN_LEG = 22; // px: a goal is at least this far (when the range allows)
const PAUSE_MIN = 1.8;
const PAUSE_SPREAD = 4.2;
const NAP_PAUSE_MIN = 4;
const NAP_PAUSE_SPREAD = 6;
const ARRIVED = 1; // px

/** The stuck rule (U7): under `STUCK_PX` of progress in `STUCK_S` while walking is "pushing". */
const STUCK_S = 2;
const STUCK_PX = 6;
const STUCK_TRIES = 3;
const REST_MIN = 6;
const REST_SPREAD = 4;

/** A backgrounded tab hands us one huge dt; never integrate more than this. */
const MAX_DT_MS = 50;

// --- Helpers -----------------------------------------------------------------------------------------------------

const hits = (a: Rect, b: Rect, gap: number) =>
  a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;

const within = (r: Rect, bounds: Rect) =>
  r.x >= bounds.x &&
  r.y >= bounds.y &&
  r.x + r.w <= bounds.x + bounds.w &&
  r.y + r.h <= bounds.y + bounds.h;

/** The box a Dot of `reach` drawn at centre `p` covers. */
export const boxAround = (p: Vec, reach: Reach): Rect => ({
  x: p.x - reach.l,
  y: p.y - reach.u,
  w: reach.l + reach.r,
  h: reach.u + reach.d,
});

const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

// --- Cells -------------------------------------------------------------------------------------------------------

/** Overlap of two boxes along each axis (both positive: they overlap), with `gap` of extra reach on `b`. */
function overlapXY(a: Rect, b: Rect, gap: number): [number, number] {
  return [
    Math.min(a.x + a.w, b.x + b.w + gap) - Math.max(a.x, b.x - gap),
    Math.min(a.y + a.h, b.y + b.h + gap) - Math.max(a.y, b.y - gap),
  ];
}

/**
 * Seats for the Dots: their rest places nudged apart (and off the walls) so each has room to drift. Rest places are
 * packed shoulder to shoulder, so grown cells alone would leave most Dots standing still. A seat never moves more than
 * `SEAT_SHIFT_*` from its rest place, stays inside the bounds and clear of every keep-out rect; a seat that ends up
 * in conflict with a keep-out rect or another seat goes back to its rest place. Pure relaxation, no randomness.
 */
function seatDots(dots: readonly WanderDot[], field: WanderField, reach: Reach): Vec[] {
  const n = dots.length;
  const { bounds: b } = field;
  const bw = reach.l + reach.r;
  const bh = reach.u + reach.d;
  const pos = dots.map((d) => ({ x: d.home.x, y: d.home.y }));
  const loX = b.x + reach.l;
  const hiX = b.x + b.w - reach.r;
  const loY = b.y + reach.u;
  const hiY = b.y + b.h - reach.d;
  const sx = bw + SPACE_X;
  const sy = bh + SPACE_Y;
  for (let it = 0; it < SPREAD_ITERS; it++) {
    const fx = new Float64Array(n);
    const fy = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const p = pos[i] as Vec;
      for (let j = i + 1; j < n; j++) {
        const q = pos[j] as Vec;
        const nx = (p.x - q.x) / sx;
        const ny = (p.y - q.y) / sy;
        const d = Math.hypot(nx, ny);
        if (d >= 1) continue;
        const ux = d < 1e-6 ? (i % 2 ? 1 : -1) : nx / d;
        const uy = d < 1e-6 ? 0 : ny / d;
        const push = (1 - d) * SPREAD_STEP * 0.5;
        fx[i] = (fx[i] ?? 0) + ux * push * sx;
        fy[i] = (fy[i] ?? 0) + uy * push * sy;
        fx[j] = (fx[j] ?? 0) - ux * push * sx;
        fy[j] = (fy[j] ?? 0) - uy * push * sy;
      }
      // Soft wall: away from keep-out rects it is closer to than WALL_SPACE.
      const box = boxAround(p, reach);
      for (const k of field.keepOut) {
        const [ox, oy] = overlapXY(box, k, WALL_SPACE);
        if (ox <= 0 || oy <= 0) continue;
        if (ox < oy) fx[i] = (fx[i] ?? 0) + (p.x < k.x + k.w / 2 ? -ox : ox) * SPREAD_STEP;
        else fy[i] = (fy[i] ?? 0) + (p.y < k.y + k.h / 2 ? -oy : oy) * SPREAD_STEP;
      }
      const home = (dots[i] as WanderDot).home;
      fx[i] = (fx[i] ?? 0) + (home.x - p.x) * PULL_HOME;
      fy[i] = (fy[i] ?? 0) + (home.y - p.y) * PULL_HOME;
    }
    for (let i = 0; i < n; i++) {
      const p = pos[i] as Vec;
      const home = (dots[i] as WanderDot).home;
      p.x = clamp(
        p.x + (fx[i] ?? 0),
        Math.max(loX, home.x - SEAT_SHIFT_X),
        Math.min(hiX, home.x + SEAT_SHIFT_X),
      );
      p.y = clamp(
        p.y + (fy[i] ?? 0),
        Math.max(loY, home.y - SEAT_SHIFT_Y),
        Math.min(hiY, home.y + SEAT_SHIFT_Y),
      );
    }
  }
  // A seat in conflict goes back to its rest place; that can free or (rarely) cause another conflict, so repeat.
  const seat = pos.map((p) => ({ x: p.x, y: p.y }));
  const clash = (i: number): boolean => {
    const box = boxAround(seat[i] as Vec, reach);
    return (
      !within(box, b) ||
      field.keepOut.some((k) => hits(box, k, KEEP_GAP)) ||
      seat.some((o, j) => j !== i && hits(box, boxAround(o, reach), DOT_GAP))
    );
  };
  for (let pass = 0; pass < n; pass++) {
    let changed = false;
    for (let i = 0; i < n; i++) {
      const home = (dots[i] as WanderDot).home;
      const at = seat[i] as Vec;
      if ((at.x !== home.x || at.y !== home.y) && clash(i)) {
        seat[i] = { x: home.x, y: home.y };
        changed = true;
      }
    }
    if (!changed) break;
  }
  return seat;
}

/**
 * Private cells for `dots`: each is its home box grown outwards, round-robin (so neighbours share contested space
 * evenly), until it would touch a keep-out rect, leave the bounds, touch another Dot's cell, or pass the growth cap.
 * A Dot whose own home box is already in conflict (it overlaps a keep-out rect or another Dot, or leaves the bounds)
 * gets no range: it stands at home and never walks, and its box stays an obstacle for the others.
 */
export function planWanderCells(
  dots: readonly WanderDot[],
  field: WanderField,
  reach: Reach,
): Map<string, WanderCell> {
  const sorted = [...dots].sort(byId);
  const seats = seatDots(sorted, field, reach);
  const homes = seats.map((p) => boxAround(p, reach));
  const grown = homes.map((h) => ({ ...h }));
  const live = sorted.map((_, i) => {
    const h = homes[i] as Rect;
    if (!within(h, field.bounds)) return false;
    if (field.keepOut.some((k) => hits(h, k, KEEP_GAP))) return false;
    return !homes.some((o, j) => j !== i && hits(h, o, DOT_GAP));
  });

  const blocked = (i: number, c: Rect): boolean =>
    !within(c, field.bounds) ||
    field.keepOut.some((k) => hits(c, k, KEEP_GAP)) ||
    grown.some((o, j) => j !== i && hits(c, o, DOT_GAP));

  const rounds = Math.ceil(Math.max(MAX_GROW_X, MAX_GROW_Y) / GROW_STEP);
  for (let round = 0; round < rounds; round++) {
    let any = false;
    for (let k = 0; k < sorted.length; k++) {
      const i = (k + round) % sorted.length;
      if (!live[i]) continue;
      const h = homes[i] as Rect;
      for (let side = 0; side < 4; side++) {
        const g = grown[i] as Rect;
        const c: Rect =
          side === 0
            ? { x: g.x - GROW_STEP, y: g.y, w: g.w + GROW_STEP, h: g.h }
            : side === 1
              ? { x: g.x, y: g.y, w: g.w + GROW_STEP, h: g.h }
              : side === 2
                ? { x: g.x, y: g.y - GROW_STEP, w: g.w, h: g.h + GROW_STEP }
                : { x: g.x, y: g.y, w: g.w, h: g.h + GROW_STEP };
        const over =
          side === 0
            ? h.x - c.x > MAX_GROW_X
            : side === 1
              ? c.x + c.w - (h.x + h.w) > MAX_GROW_X
              : side === 2
                ? h.y - c.y > MAX_GROW_Y
                : c.y + c.h - (h.y + h.h) > MAX_GROW_Y;
        if (over || blocked(i, c)) continue;
        grown[i] = c;
        any = true;
      }
    }
    if (!any) break;
  }

  const out = new Map<string, WanderCell>();
  sorted.forEach((d, i) => {
    const h = homes[i] as Rect;
    const g = grown[i] as Rect;
    const seat = seats[i] as Vec;
    if (!live[i]) {
      out.set(d.id, { home: seat, range: null });
      return;
    }
    // Room on each side of the home box, less the edge margin; an axis with too little room is not walked.
    const axis = (neg: number, pos: number): [number, number] =>
      neg + pos - 2 * EDGE >= MIN_ROOM
        ? [Math.max(0, neg - EDGE), Math.max(0, pos - EDGE)]
        : [0, 0];
    const [left, right] = axis(h.x - g.x, g.x + g.w - (h.x + h.w));
    const [up, down] = axis(h.y - g.y, g.y + g.h - (h.y + h.h));
    out.set(d.id, {
      home: seat,
      range:
        left + right + up + down === 0
          ? null
          : { x: seat.x - left, y: seat.y - up, w: left + right, h: up + down },
    });
  });
  return out;
}

// --- Walking -----------------------------------------------------------------------------------------------------

/** Per-Dot walking state. Created by `syncWanderers`; callers read `pos` and never write. */
export interface Wanderer {
  id: string;
  pos: Vec;
  vel: Vec;
  mood: Mood;
  /** The waypoint being glided to (null while resting). */
  goal: Vec | null;
  walking: boolean;
  /** Seconds left in the current pause. */
  timer: number;
  /** Cruise speed of the current leg, px/s. */
  speed: number;
  /** The stuck watch: where this window started, how long it has run, and goals failed in a row. */
  anchor: Vec;
  anchorT: number;
  fails: number;
}

const pause = (mood: Mood, rng: () => number) =>
  mood === "nap" ? NAP_PAUSE_MIN + rng() * NAP_PAUSE_SPREAD : PAUSE_MIN + rng() * PAUSE_SPREAD;

const cruise = (mood: Mood, rng: () => number) =>
  mood === "nap" ? NAP_CRUISE_MIN + rng() * NAP_CRUISE_SPREAD : CRUISE_MIN + rng() * CRUISE_SPREAD;

/**
 * The walkers for `dots`: a Dot already walking keeps its state (clamped into its range), a new one starts at its
 * home with a staggered first pause so a crowd never sets off together.
 */
export function syncWanderers(
  prev: readonly Wanderer[],
  dots: readonly WanderDot[],
  cells: ReadonlyMap<string, WanderCell>,
  rng: () => number,
): Wanderer[] {
  const known = new Map(prev.map((w) => [w.id, w]));
  return dots.map((d) => {
    const mood = d.mood ?? "idle";
    const cell = cells.get(d.id);
    const old = known.get(d.id);
    if (old) return { ...old, mood, pos: inRange(old.pos, cell), vel: { ...old.vel } };
    const seat = cell?.home ?? d.home;
    return {
      id: d.id,
      pos: { x: seat.x, y: seat.y },
      vel: { x: 0, y: 0 },
      mood,
      goal: null,
      walking: false,
      timer: rng() * 4,
      speed: cruise(mood, rng),
      anchor: { x: seat.x, y: seat.y },
      anchorT: 0,
      fails: 0,
    };
  });
}

/** `p` held inside the cell's range; a Dot with no range stands at home. */
function inRange(p: Vec, cell: WanderCell | undefined): Vec {
  if (!cell) return { x: p.x, y: p.y };
  const r = cell.range;
  if (!r) return { x: cell.home.x, y: cell.home.y };
  return { x: clamp(p.x, r.x, r.x + r.w), y: clamp(p.y, r.y, r.y + r.h) };
}

/** A new goal inside `r`, at least `MIN_LEG` from `from` when the range allows it. */
function pickGoal(r: Rect, from: Vec, rng: () => number, central: boolean): Vec {
  // Pushed off a wall: aim for the middle half of the range, away from whatever it was leaning on.
  const lo = central ? 0.25 : 0;
  const span = central ? 0.5 : 1;
  let best: Vec = { x: r.x + r.w / 2, y: r.y + r.h / 2 };
  let bestD = -1;
  for (let k = 0; k < 6; k++) {
    const g = { x: r.x + (lo + rng() * span) * r.w, y: r.y + (lo + rng() * span) * r.h };
    const d = Math.hypot(g.x - from.x, g.y - from.y);
    if (d >= MIN_LEG) return g;
    if (d > bestD) {
      best = g;
      bestD = d;
    }
  }
  return best;
}

/**
 * Advance the walkers by `dtMs` (clamped to 50 ms). Pure: the result is a new array in the same order. A Dot never
 * leaves its cell's range (a hard clamp ends every step), so what it does can never reach a keep-out rect or another
 * Dot. The same walkers, cells and seeded rng always give the same result.
 */
export function stepWander(
  walkers: readonly Wanderer[],
  cells: ReadonlyMap<string, WanderCell>,
  dtMs: number,
  rng: () => number,
): Wanderer[] {
  const dt = clamp(dtMs, 0, MAX_DT_MS) / 1000;
  const alpha = 1 - Math.exp(-dt / TAU_V);
  return walkers.map((old) => {
    const w: Wanderer = {
      ...old,
      pos: { ...old.pos },
      vel: { ...old.vel },
      goal: old.goal ? { ...old.goal } : null,
      anchor: { ...old.anchor },
    };
    const cell = cells.get(w.id);
    const range = cell?.range ?? null;
    if (!cell || !range) {
      // Nowhere to go: stand at the rest place.
      w.pos = inRange(w.pos, cell);
      w.vel = { x: 0, y: 0 };
      w.goal = null;
      w.walking = false;
      w.fails = 0;
      return w;
    }

    if (!w.walking) {
      w.timer -= dt;
      w.vel.x += (0 - w.vel.x) * alpha;
      w.vel.y += (0 - w.vel.y) * alpha;
      if (w.timer <= 0) {
        w.goal = pickGoal(range, w.pos, rng, false);
        w.walking = true;
        w.speed = cruise(w.mood, rng);
        w.anchor = { ...w.pos };
        w.anchorT = 0;
      }
    } else {
      const goal = w.goal ?? pickGoal(range, w.pos, rng, false);
      // The cell may have shrunk since the goal was picked.
      w.goal = {
        x: clamp(goal.x, range.x, range.x + range.w),
        y: clamp(goal.y, range.y, range.y + range.h),
      };
      const gx = w.goal.x - w.pos.x;
      const gy = w.goal.y - w.pos.y;
      const gd = Math.hypot(gx, gy);
      if (gd <= ARRIVED) {
        w.walking = false;
        w.goal = null;
        w.timer = pause(w.mood, rng);
        w.fails = 0;
      } else {
        const sp = Math.min(w.speed, ARRIVE_K * gd + 1.5);
        w.vel.x += ((gx / gd) * sp - w.vel.x) * alpha;
        w.vel.y += ((gy / gd) * sp - w.vel.y) * alpha;
        w.anchorT += dt;
        if (w.anchorT >= STUCK_S) {
          const moved = Math.hypot(w.pos.x - w.anchor.x, w.pos.y - w.anchor.y);
          w.anchor = { ...w.pos };
          w.anchorT = 0;
          if (moved >= STUCK_PX) w.fails = 0;
          else if (++w.fails >= STUCK_TRIES) {
            // Three goals in a row went nowhere: rest instead of pushing.
            w.walking = false;
            w.goal = null;
            w.vel = { x: 0, y: 0 };
            w.timer = REST_MIN + rng() * REST_SPREAD;
            w.fails = 0;
          } else w.goal = pickGoal(range, w.pos, rng, true);
        }
      }
    }

    w.pos.x += w.vel.x * dt;
    w.pos.y += w.vel.y * dt;
    // Hard constraint, applied last: the Dot is always inside its own cell's range.
    w.pos = inRange(w.pos, cell);
    return w;
  });
}

/** True when nobody can move: no walker has a range. The loop then just keeps the Dots at home. */
export function allStill(cells: ReadonlyMap<string, WanderCell>): boolean {
  for (const c of cells.values()) if (c.range) return false;
  return true;
}
