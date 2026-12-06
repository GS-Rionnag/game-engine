/* Pure maths for the Burrow's flights: a curved path between two points (arc height, point and tangent at t, length)
   and, for each kind of flight, the pose of the flying thing at normalised time p. No React, no DOM, so it is unit
   tested and the renderer only has to read poses. Screen space: +y is down, so an "upward" arc has a negative y. */

export interface Point {
  x: number;
  y: number;
}

/** A cubic Bézier from `from` to `to` that bulges by `arc` px at its middle. */
export interface FlightPath {
  from: Point;
  to: Point;
  c1: Point;
  c2: Point;
  /** Arc length in px (polyline estimate, within a fraction of a percent). */
  length: number;
}

export type FlightKind = "note" | "plane" | "envelope";

const LENGTH_STEPS = 32;
const EPS = 1e-6;

export const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
/** 0 below `a`, 1 above `b`, a smooth S between. */
export function smoothstep(a: number, b: number, v: number): number {
  const t = clamp01((v - a) / (b - a));
  return t * t * (3 - 2 * t);
}
/** How far through the window [start, start + dur] `v` is, 0..1. */
export const windowed = (v: number, start: number, dur: number): number =>
  clamp01((v - start) / dur);
export const easeInQuad = (t: number): number => t * t;
export const easeInCubic = (t: number): number => t * t * t;
export const easeOutCubic = (t: number): number => 1 - (1 - t) ** 3;
export const easeInOutQuad = (t: number): number =>
  t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
export const easeInOutCubic = (t: number): number =>
  t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;

/**
 * Step response of a damped spring, 0 → 1 with overshoot when under-damped (`damping` < 1). `freq` is the natural
 * frequency in rad/s. Closed form, so it is deterministic and can be sampled at any time (and scaled in time).
 */
export function springStep(t: number, freq: number, damping: number): number {
  if (t <= 0) return 0;
  const z = Math.min(damping, 0.999);
  const decay = Math.exp(-z * freq * t);
  const wd = freq * Math.sqrt(1 - z * z);
  return 1 - decay * (Math.cos(wd * t) + ((z * freq) / wd) * Math.sin(wd * t));
}

/** A sensible arc height for a flight of this length: shallow for short hops, capped for long ones. */
export const defaultArc = (distance: number): number => Math.min(96, Math.max(14, distance * 0.25));

export function createFlightPath(
  from: Point,
  to: Point,
  options: { arc?: number } = {},
): FlightPath {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dist = Math.hypot(dx, dy);
  const arc = options.arc ?? defaultArc(dist);
  // Unit normal that points "up" the screen for a positive arc, whichever way the flight goes.
  let nx = dist < EPS ? 0 : dy / dist;
  let ny = dist < EPS ? -1 : -dx / dist;
  if (ny > EPS || (Math.abs(ny) <= EPS && nx < 0)) {
    nx = -nx;
    ny = -ny;
  }
  // A cubic whose control points sit 4/3 of the arc off the chord peaks exactly `arc` off it at t = 0.5.
  const off = (arc * 4) / 3;
  const c1 = { x: from.x + dx * 0.25 + nx * off, y: from.y + dy * 0.25 + ny * off };
  const c2 = { x: from.x + dx * 0.75 + nx * off, y: from.y + dy * 0.75 + ny * off };
  const path: FlightPath = { from, to, c1, c2, length: 0 };
  let len = 0;
  let prev = from;
  for (let i = 1; i <= LENGTH_STEPS; i++) {
    const p = pointAt(path, i / LENGTH_STEPS);
    len += Math.hypot(p.x - prev.x, p.y - prev.y);
    prev = p;
  }
  path.length = len;
  return path;
}

export function pointAt(path: FlightPath, t: number): Point {
  const u = clamp01(t);
  const m = 1 - u;
  const a = m * m * m;
  const b = 3 * m * m * u;
  const c = 3 * m * u * u;
  const d = u * u * u;
  return {
    x: a * path.from.x + b * path.c1.x + c * path.c2.x + d * path.to.x,
    y: a * path.from.y + b * path.c1.y + c * path.c2.y + d * path.to.y,
  };
}

/** Unit tangent (direction of travel) at t. A zero-length flight points right. */
export function tangentAt(path: FlightPath, t: number): Point {
  const u = clamp01(t);
  const m = 1 - u;
  const { from, c1, c2, to } = path;
  const dx = 3 * m * m * (c1.x - from.x) + 6 * m * u * (c2.x - c1.x) + 3 * u * u * (to.x - c2.x);
  const dy = 3 * m * m * (c1.y - from.y) + 6 * m * u * (c2.y - c1.y) + 3 * u * u * (to.y - c2.y);
  const len = Math.hypot(dx, dy);
  if (len < EPS) {
    // A degenerate end (control point on the endpoint): fall back to the chord.
    const cx = to.x - from.x;
    const cy = to.y - from.y;
    const cl = Math.hypot(cx, cy);
    return cl < EPS ? { x: 1, y: 0 } : { x: cx / cl, y: cy / cl };
  }
  return { x: dx / len, y: dy / len };
}

/** Heading in degrees, clockwise from +x (screen space). */
export function angleAt(path: FlightPath, t: number): number {
  const v = tangentAt(path, t);
  return (Math.atan2(v.y, v.x) * 180) / Math.PI;
}

/** Slope of the path in -90..90 degrees whichever way it travels, so a note leans instead of turning upside down. */
export function leanAt(path: FlightPath, t: number): number {
  const v = tangentAt(path, t);
  return (Math.atan2(v.y, Math.abs(v.x)) * 180) / Math.PI;
}

export function toSvgPath(path: FlightPath): string {
  const f = (n: number) => Math.round(n * 100) / 100;
  const { from, c1, c2, to } = path;
  return `M${f(from.x)} ${f(from.y)}C${f(c1.x)} ${f(c1.y)} ${f(c2.x)} ${f(c2.y)} ${f(to.x)} ${f(to.y)}`;
}

/* ---------- poses ---------- */

export interface FlightPose {
  x: number;
  y: number;
  /** Degrees. */
  rotate: number;
  scaleX: number;
  scaleY: number;
  /** 0 = sheet open, 1 = folded small (notes only). */
  fold: number;
  opacity: number;
  /** How much of the dashed thread is drawn, 0..1 (planes). */
  thread: number;
  threadOpacity: number;
  /** Progress of the "shh" puff, 0 = not there, then 0..1. */
  puff: number;
  /** Soft ground shadow under a landing envelope. */
  shadow: number;
}

/** Normalised-time landmarks per kind: `total` seconds, and the share of it at which the thing arrives. */
export const FLIGHT_TIMING = {
  // Arrives at 0.56 s (≤ 600 ms), then the sheet lingers a beat and goes.
  note: { total: 0.74, arriveAt: 0.76 },
  plane: { total: 0.95, arriveAt: 0.8 },
  envelope: { total: 1.1, arriveAt: 0.5 },
} as const satisfies Record<FlightKind, { total: number; arriveAt: number }>;
export const MUTED_TIMING = { total: 0.9 } as const;
export const REDUCED_TIMING = { total: 0.28, arriveAt: 0.4 } as const;
/** Where along the path a muted thread stops (t on the curve). */
export const MUTE_AT = 0.5;
/** Share of the muted timeline spent flying before the plane drops. */
const MUTE_SPLIT = 0.5;

const wobble = (q: number, cycles: number): number => Math.sin(q * Math.PI * 2 * cycles);

function base(path: FlightPath): FlightPose {
  return {
    x: path.from.x,
    y: path.from.y,
    rotate: 0,
    scaleX: 1,
    scaleY: 1,
    fold: 0,
    opacity: 0,
    thread: 0,
    threadOpacity: 0,
    puff: 0,
    shadow: 0,
  };
}

const dirOf = (path: FlightPath): 1 | -1 => (path.to.x < path.from.x ? -1 : 1);

function notePose(path: FlightPath, p: number): FlightPose {
  const a = FLIGHT_TIMING.note.arriveAt;
  const q = clamp01(p / a);
  const tail = clamp01((p - a) / (1 - a));
  const m = easeInOutCubic(q);
  const pt = pointAt(path, m);
  // Fold up as it leaves the sender, fly folded, unfold as it lands.
  const fold = smoothstep(0, 0.2, q) * (1 - smoothstep(0.78, 1, q));
  const s = 1 + 0.16 * Math.sin(Math.PI * q) + 0.05 * tail;
  return {
    ...base(path),
    x: pt.x,
    y: pt.y - 5 * tail,
    rotate: leanAt(path, m) * 0.35 * Math.sin(Math.PI * q) + 14 * wobble(q, 1),
    scaleX: s,
    scaleY: s,
    fold,
    opacity: smoothstep(0, 0.08, q) * (1 - smoothstep(0.25, 1, tail)),
  };
}

function planePose(path: FlightPath, p: number): FlightPose {
  const a = FLIGHT_TIMING.plane.arriveAt;
  const q = clamp01(p / a);
  const tail = clamp01((p - a) / (1 - a));
  const m = easeInOutQuad(q);
  const pt = pointAt(path, m);
  const s = 0.85 + 0.25 * Math.sin(Math.PI * q);
  return {
    ...base(path),
    x: pt.x,
    y: pt.y + 6 * tail,
    // Nose along the path; the glyph is drawn facing right and mirrored for a leftward flight.
    rotate: leanAt(path, m) + 5 * wobble(q, 2.5) * Math.sin(Math.PI * q) + 12 * tail,
    scaleX: s * dirOf(path),
    scaleY: s,
    opacity: smoothstep(0, 0.1, q) * (1 - smoothstep(0.2, 1, tail)),
    thread: m,
    threadOpacity: 1 - smoothstep(0, 1, tail),
  };
}

function envelopePose(path: FlightPath, p: number): FlightPose {
  const a = FLIGHT_TIMING.envelope.arriveAt;
  const settleEnd = 0.82;
  const q = clamp01(p / a);
  const u = clamp01((p - a) / (settleEnd - a));
  const fade = clamp01((p - settleEnd) / (1 - settleEnd));
  const landed = p >= a;
  // Tossed, so it speeds up as it drops towards the feet.
  const m = 0.65 * q + 0.35 * q * q;
  const pt = pointAt(path, m);
  const bounce = landed ? -14 * (1 - u) ** 2 * Math.abs(Math.sin(2 * Math.PI * u)) : 0;
  const contact = landed ? Math.exp(-((u / 0.05) ** 2)) + Math.exp(-(((u - 0.5) / 0.05) ** 2)) : 0;
  return {
    ...base(path),
    x: pt.x,
    y: pt.y + bounce,
    rotate: -6 + 26 * Math.sin(Math.PI * q) * (1 - q),
    scaleX: 1 + 0.12 * contact,
    scaleY: 1 - 0.18 * contact,
    opacity: smoothstep(0, 0.1, q) * (1 - fade),
    shadow: 0.25 * smoothstep(0.2, 1, q) * (1 - fade),
  };
}

/** A muted thread: the flight slows and stops halfway, a "shh" puff blooms, and the thing drops. Never arrives. */
function mutedPose(kind: FlightKind, path: FlightPath, p: number): FlightPose {
  const q = clamp01(p / MUTE_SPLIT);
  const d = clamp01((p - MUTE_SPLIT) / (1 - MUTE_SPLIT));
  const m = MUTE_AT * easeOutCubic(q);
  const pt = pointAt(path, m);
  const dir = dirOf(path);
  const s = 0.9 + 0.15 * Math.sin(Math.PI * q);
  const lean = kind === "plane" ? leanAt(path, m) : leanAt(path, m) * 0.35;
  return {
    ...base(path),
    x: pt.x + dir * 6 * d,
    y: pt.y + 38 * easeInQuad(d),
    rotate: lean + dir * 70 * d,
    scaleX: kind === "plane" ? s * dir : s,
    scaleY: s,
    fold: kind === "plane" ? 0 : smoothstep(0, 0.2, q),
    opacity: smoothstep(0, 0.1, q) * (1 - smoothstep(0.5, 1, d)),
    thread: m,
    threadOpacity: 1 - smoothstep(0, 0.7, d),
    puff: clamp01((p - 0.45) / 0.5),
  };
}

/** Reduced motion: no flight. The thing fades in at its destination and out again; a muted thread just shows "shh". */
function reducedPose(kind: FlightKind, path: FlightPath, p: number, muted: boolean): FlightPose {
  const fade = smoothstep(0, REDUCED_TIMING.arriveAt, p) * (1 - smoothstep(0.6, 1, p));
  if (muted) {
    const mid = pointAt(path, MUTE_AT);
    return { ...base(path), x: mid.x, y: mid.y, puff: p };
  }
  return {
    ...base(path),
    x: path.to.x,
    y: path.to.y,
    scaleX: kind === "plane" ? dirOf(path) : 1,
    opacity: fade,
  };
}

export function flightPose(
  kind: FlightKind,
  path: FlightPath,
  p: number,
  options: { muted?: boolean; reduced?: boolean } = {},
): FlightPose {
  const t = clamp01(p);
  if (options.reduced) return reducedPose(kind, path, t, options.muted ?? false);
  if (options.muted) return mutedPose(kind, path, t);
  if (kind === "note") return notePose(path, t);
  if (kind === "plane") return planePose(path, t);
  return envelopePose(path, t);
}
