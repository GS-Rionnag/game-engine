/**
 * Burrow crowd simulation. Pure and deterministic: no DOM, no clock, no Math.random. `step` takes the agents, the
 * world and a seeded rng and returns the next agents; `useCrowdLoop` runs it in one rAF loop.
 *
 * Units are CSS px and seconds (`step` takes milliseconds). Positions are the agent's centre. Every agent stays
 * inside `world.bounds` and out of every `world.avoid` rect (hard constraints, applied last in every step), and
 * agents do not overlap (soft velocity push first, then a hard positional pass).
 */

export type Vec = { x: number; y: number };
export type Rect = { x: number; y: number; w: number; h: number };
export type Behaviour =
  | { kind: "wander" }
  | { kind: "work"; target: Vec }
  | { kind: "queue"; spot: Vec }
  | { kind: "sleep" }
  | { kind: "gather"; around: Rect }
  | { kind: "hold"; at: Vec };

/** Per-agent simulation state. Created by `step`; callers never write it. */
type Mind = {
  /** The behaviour this state was built for. A different behaviour resets the transient fields. */
  b: Behaviour;
  phase: number; // sway (work) and pace (queue) phase, rad
  heading: number; // wander heading, rad
  speed: number; // wander cruise speed, px/s
  timer: number; // seconds left in the current wander walk or pause
  walking: boolean;
  settled: boolean; // sleep / hold / gather: parked on its spot and still
  arrived: boolean; // work: on its target and swaying
  clock: number; // seconds since arriving (eases the sway in)
  calm: number; // seconds spent nearly there and nearly still (a crowded spot never gets exact)
  slot: number; // sleep: claimed nap-pile slot, -1 for none
  via: Vec | null; // committed detour corner around an avoid rect
  skip: Vec | null; // the corner just rounded: not chosen again until the way is clear
};

export type Agent = {
  id: string;
  /** Bot type: same-type agents huddle in a pod. */
  group: string;
  pos: Vec;
  vel: Vec;
  behaviour: Behaviour;
  radius: number;
  mind?: Mind;
};

export type World = {
  bounds: Rect;
  /** Board, chat, drawer: agents never enter and steer clear of these. */
  avoid: Rect[];
  napArea: Rect;
  seed: number;
};

// --- Tuning ------------------------------------------------------------------------------------------------------

/** A backgrounded tab hands us one huge dt; never integrate more than this. */
const MAX_DT_MS = 50;
/** Velocity smoothing time constant. With ARRIVE_K it keeps arrival critically damped (no overshoot). */
const TAU_V = 0.1;
const ARRIVE_K = 2; // 1/s: arrive speed = ARRIVE_K * distance, so the final approach is an exponential ease-in
const SNAP = 0.35; // px: within this of the aim point an agent has arrived

const WANDER_MIN = 12; // px/s
const WANDER_SPREAD = 8; // cruise speed is 12..20
const WANDER_CAP = 32; // steering and cohesion may push a bit past cruise, never past this
const WANDER_TURN = 1.6; // rad/s^0.5 of random heading drift
const WORK_SPEED = 60;
const SLEEP_SPEED = 38;
const GATHER_SPEED = 55;
const HOLD_SPEED = 50;
const QUEUE_SPEED = 40;

const AVOID_MARGIN = 44; // px: wanderers start steering away from a rect this far out
const AVOID_PUSH = 34; // px/s at the rect's edge
const BOUNDS_MARGIN = 40;
const BOUNDS_PUSH = 34;
const SEP_RANGE = 10; // px of free space at which the soft separation push starts
const SEP_PUSH = 26; // px/s when touching
const POD_R = 36; // wanderers of one group within this of their pod's centre feel no pull
const POD_PULL = 8; // px/s, the weak cohesion pull at most

const GAP = 1; // px of clearance beyond the radius that the hard constraints keep from an avoid rect
const REACH_PAD = 3; // extra clearance for goals, so a swaying agent never grazes the hard clearance
const CORNER_PAD = 4; // waypoint corners sit this far outside the clearance
const SWAY_X = 2;
const SWAY_Y = 1.2;
const SWAY_W = 1.7; // rad/s
const PACE_AMP = 26; // px
const PACE_W = 0.9; // rad/s
const RING_PAD = 4;
const PAIR_ITERATIONS = 3;

// --- Small helpers -----------------------------------------------------------------------------------------------

/** mulberry32: tiny, fast, good enough for ambient motion, and identical on every platform. */
export function createRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
/** Like clamp but a range that has collapsed (box smaller than the agent) resolves to its middle. */
const clampAxis = (v: number, lo: number, hi: number) =>
  lo > hi ? (lo + hi) / 2 : clamp(v, lo, hi);
const inflate = (r: Rect, p: number): Rect => ({
  x: r.x - p,
  y: r.y - p,
  w: r.w + 2 * p,
  h: r.h + 2 * p,
});
const insideStrict = (p: Vec, r: Rect) =>
  p.x > r.x && p.x < r.x + r.w && p.y > r.y && p.y < r.y + r.h;

function hashStr(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

const byId = (a: Agent, b: Agent) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

function sameBehaviour(a: Behaviour, b: Behaviour): boolean {
  if (a === b) return true;
  if (a.kind !== b.kind) return false;
  switch (a.kind) {
    case "work":
      return b.kind === "work" && a.target.x === b.target.x && a.target.y === b.target.y;
    case "queue":
      return b.kind === "queue" && a.spot.x === b.spot.x && a.spot.y === b.spot.y;
    case "hold":
      return b.kind === "hold" && a.at.x === b.at.x && a.at.y === b.at.y;
    case "gather":
      return (
        b.kind === "gather" &&
        a.around.x === b.around.x &&
        a.around.y === b.around.y &&
        a.around.w === b.around.w &&
        a.around.h === b.around.h
      );
    default:
      return true;
  }
}

/** Parked on its spot and still: a sleep, hold or gather agent with nothing left to simulate. */
const parks = (k: Behaviour["kind"]) => k === "sleep" || k === "hold" || k === "gather";

/**
 * True when nothing will ever move again unless the caller changes a behaviour: every agent is parked (sleep, hold
 * or gather, arrived and still). The loop stops here, so an all-asleep Burrow costs nothing. Working agents sway and
 * queued agents pace, so they are never at rest.
 */
export function atRest(agents: readonly Agent[]): boolean {
  return agents.every(
    (a) =>
      a.mind?.settled === true && parks(a.behaviour.kind) && sameBehaviour(a.mind.b, a.behaviour),
  );
}

/** The transform written for an agent: translate3d only, rounded to 0.5 px so tiny drifts do not dirty the style. */
export function transformFor(pos: Vec): string {
  const r = (v: number) => Math.round(v * 2) / 2;
  return `translate3d(${r(pos.x)}px, ${r(pos.y)}px, 0)`;
}

// --- Geometry ----------------------------------------------------------------------------------------------------

/** Push `p` out of `rect` (inflated by `pad`) through the nearest side that stays inside the bounds. */
function pushOut(p: Vec, rect: Rect, pad: number, bounds: Rect, r: number): void {
  const lo = { x: bounds.x + r, y: bounds.y + r };
  const hi = { x: bounds.x + bounds.w - r, y: bounds.y + bounds.h - r };
  const cands: Vec[] = [
    { x: rect.x - pad, y: p.y },
    { x: rect.x + rect.w + pad, y: p.y },
    { x: p.x, y: rect.y - pad },
    { x: p.x, y: rect.y + rect.h + pad },
  ];
  let best: Vec | undefined;
  let bestD = Number.POSITIVE_INFINITY;
  let bestAny: Vec | undefined;
  let bestAnyD = Number.POSITIVE_INFINITY;
  for (const c of cands) {
    const d = (c.x - p.x) ** 2 + (c.y - p.y) ** 2;
    if (d < bestAnyD) {
      bestAnyD = d;
      bestAny = c;
    }
    const fits =
      c.x >= lo.x - 0.01 && c.x <= hi.x + 0.01 && c.y >= lo.y - 0.01 && c.y <= hi.y + 0.01;
    if (fits && d < bestD) {
      bestD = d;
      best = c;
    }
  }
  const pick = best ?? bestAny;
  if (pick) {
    p.x = pick.x;
    p.y = pick.y;
  }
}

/** Hard constraints on a centre: inside the bounds, outside every avoid rect (+ radius + gap + `extra`). */
function constrain(p: Vec, r: number, world: World, extra = 0): void {
  const b = world.bounds;
  const pad = r + GAP + extra;
  for (let pass = 0; pass < 2; pass++) {
    p.x = clampAxis(p.x, b.x + r, b.x + b.w - r);
    p.y = clampAxis(p.y, b.y + r, b.y + b.h - r);
    for (const rect of world.avoid) {
      if (
        p.x > rect.x - pad &&
        p.x < rect.x + rect.w + pad &&
        p.y > rect.y - pad &&
        p.y < rect.y + rect.h + pad
      )
        pushOut(p, rect, pad, b, r);
    }
  }
}

/** The point an agent of this radius can actually stand on nearest to `goal`. */
function reachable(goal: Vec, r: number, world: World): Vec {
  const p = { x: goal.x, y: goal.y };
  constrain(p, r, world, REACH_PAD);
  return p;
}

/** Entry parameter (0..1) where segment a->b enters `r`, or -1 when it crosses less than 1 px of it. */
function segmentEntry(a: Vec, b: Vec, r: Rect): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  let t0 = 0;
  let t1 = 1;
  const clip = (p: number, q: number): boolean => {
    if (p === 0) return q >= 0;
    const t = q / p;
    if (p < 0) {
      if (t > t1) return false;
      if (t > t0) t0 = t;
    } else {
      if (t < t0) return false;
      if (t < t1) t1 = t;
    }
    return true;
  };
  const hit =
    clip(-dx, a.x - r.x) &&
    clip(dx, r.x + r.w - a.x) &&
    clip(-dy, a.y - r.y) &&
    clip(dy, r.y + r.h - a.y);
  return hit && (t1 - t0) * Math.hypot(dx, dy) > 1 ? t0 : -1;
}

/** When the straight walk to `t` is blocked by an avoid rect, the rect corner to head for first (else null). */
function waypoint(p: Vec, t: Vec, r: number, world: World, skip: Vec | null): Vec | null {
  let blocker: Rect | undefined;
  let entry = 2;
  for (const rect of world.avoid) {
    const e = segmentEntry(p, t, inflate(rect, r + GAP - 0.5));
    if (e >= 0 && e < entry) {
      entry = e;
      blocker = rect;
    }
  }
  if (!blocker) return null;
  const c = inflate(blocker, r + GAP + CORNER_PAD);
  const b = world.bounds;
  let best: Vec | null = null;
  let bestCost = Number.POSITIVE_INFINITY;
  for (const corner of [
    { x: c.x, y: c.y },
    { x: c.x + c.w, y: c.y },
    { x: c.x, y: c.y + c.h },
    { x: c.x + c.w, y: c.y + c.h },
  ]) {
    if (
      corner.x < b.x + r ||
      corner.x > b.x + b.w - r ||
      corner.y < b.y + r ||
      corner.y > b.y + b.h - r
    )
      continue;
    const d1 = Math.hypot(corner.x - p.x, corner.y - p.y);
    if (d1 < 3 || (skip && Math.hypot(corner.x - skip.x, corner.y - skip.y) < 1)) continue;
    const cost = d1 + Math.hypot(t.x - corner.x, t.y - corner.y);
    if (cost < bestCost) {
      bestCost = cost;
      best = corner;
    }
  }
  return best;
}

// --- Behaviour state ---------------------------------------------------------------------------------------------

function freshMind(a: Agent, rng: () => number): Mind {
  const moving = Math.hypot(a.vel.x, a.vel.y) > 0.5;
  return {
    b: a.behaviour,
    phase: rng() * Math.PI * 2,
    heading: moving ? Math.atan2(a.vel.y, a.vel.x) : rng() * Math.PI * 2,
    speed: WANDER_MIN + rng() * WANDER_SPREAD,
    timer: rng() * 3,
    walking: rng() < 0.7,
    settled: false,
    arrived: false,
    clock: 0,
    calm: 0,
    slot: -1,
    via: null,
    skip: null,
  };
}

/** The agent's mind for this step: kept while its behaviour is unchanged, reset when it changes. */
function syncMind(a: Agent, rng: () => number): Mind {
  const prev = a.mind;
  if (!prev) return freshMind(a, rng);
  if (sameBehaviour(prev.b, a.behaviour)) return { ...prev, b: a.behaviour };
  const moving = Math.hypot(a.vel.x, a.vel.y) > 0.5;
  return {
    ...prev,
    b: a.behaviour,
    heading: moving ? Math.atan2(a.vel.y, a.vel.x) : prev.heading,
    timer: 0,
    walking: true,
    settled: false,
    arrived: false,
    clock: 0,
    calm: 0,
    slot: -1,
    via: null,
    skip: null,
  };
}

// --- Spots: where each behaviour wants its agents to stand --------------------------------------------------------

/** Offset of the `rank`-th agent that shares a spot: the spot itself, then hex rings around it. */
function spiralOffset(rank: number, spacing: number): Vec {
  if (rank === 0) return { x: 0, y: 0 };
  let k = 1;
  let rest = rank - 1;
  while (rest >= 6 * k) {
    rest -= 6 * k;
    k++;
  }
  const angle = (rest / (6 * k)) * Math.PI * 2 + (k % 2 ? 0 : Math.PI / 6);
  return { x: Math.cos(angle) * k * spacing, y: Math.sin(angle) * k * spacing };
}

let slotMemo: { key: string; slots: Vec[] } | undefined;

/** Hex-packed nap-pile slots inside the nap area, fullest at the middle so the pile grows outwards. */
function napSlots(nap: Rect, rmax: number): Vec[] {
  const key = `${nap.x},${nap.y},${nap.w},${nap.h},${rmax}`;
  if (slotMemo?.key === key) return slotMemo.slots;
  const sp = 2 * rmax + 2;
  const rowH = sp * 0.866;
  const x0 = nap.x + rmax;
  const x1 = nap.x + nap.w - rmax;
  const y0 = nap.y + rmax;
  const y1 = nap.y + nap.h - rmax;
  const cx = nap.x + nap.w / 2;
  const cy = nap.y + nap.h / 2;
  const slots: Vec[] = [];
  if (x1 < x0 || y1 < y0) {
    slots.push({ x: cx, y: cy });
  } else {
    const cols = Math.floor((x1 - x0) / sp) + 1;
    for (let row = 0; y0 + row * rowH <= y1 + 1e-6; row++) {
      const count = row % 2 === 0 || cols === 1 ? cols : cols - 1;
      for (let k = 0; k < count; k++)
        slots.push({ x: cx + (k - (count - 1) / 2) * sp, y: y0 + row * rowH });
    }
    const dist2 = (s: Vec) => (s.x - cx) ** 2 + (s.y - cy) ** 2;
    slots.sort((p, q) => dist2(p) - dist2(q) || p.x - q.x || p.y - q.y);
  }
  slotMemo = { key, slots };
  return slots;
}

/** The point `d` px along a rect's perimeter, clockwise from its top-left corner. */
function onPerimeter(r: Rect, d: number): Vec {
  if (d < r.w) return { x: r.x + d, y: r.y };
  if (d < r.w + r.h) return { x: r.x + r.w, y: r.y + (d - r.w) };
  if (d < 2 * r.w + r.h) return { x: r.x + r.w - (d - r.w - r.h), y: r.y + r.h };
  return { x: r.x, y: r.y + r.h - (d - 2 * r.w - r.h) };
}

/** Evenly spaced stand points on the ring around `rect`, skipping ring parts outside bounds or inside another rect. */
function ringPoints(rect: Rect, rmax: number, count: number, world: World): Vec[] {
  const ring = inflate(rect, rmax + GAP + RING_PAD);
  const perimeter = 2 * (ring.w + ring.h);
  const samples = Math.max(96, count * 6);
  const b = world.bounds;
  const valid: Vec[] = [];
  for (let k = 0; k < samples; k++) {
    const p = onPerimeter(ring, ((k + 0.5) / samples) * perimeter);
    if (p.x < b.x + rmax || p.x > b.x + b.w - rmax || p.y < b.y + rmax || p.y > b.y + b.h - rmax)
      continue;
    const pad = rmax + GAP - 0.5;
    if (world.avoid.some((o) => o !== rect && insideStrict(p, inflate(o, pad)))) continue;
    valid.push(p);
  }
  if (valid.length === 0) return [{ x: ring.x + ring.w / 2, y: ring.y + ring.h }];
  const picked: Vec[] = [];
  for (let i = 0; i < count; i++) {
    const p =
      valid.length >= count
        ? valid[Math.floor(((i + 0.5) * valid.length) / count)]
        : valid[i % valid.length];
    if (p) picked.push(p);
  }
  return picked;
}

/** Where each agent wants to stand before reachability and pacing (null for wanderers). */
function planSpots(agents: Agent[], world: World): (Vec | null)[] {
  const spots: (Vec | null)[] = new Array(agents.length).fill(null);

  // Work, hold and queue: agents that share a spot take offsets around it so they never fight over one point.
  const shared = new Map<string, number[]>();
  const gathered = new Map<string, number[]>();
  const sleepers: number[] = [];
  agents.forEach((a, i) => {
    const b = a.behaviour;
    if (b.kind === "work" || b.kind === "hold" || b.kind === "queue") {
      const at = b.kind === "work" ? b.target : b.kind === "hold" ? b.at : b.spot;
      const key = `${b.kind}|${at.x}|${at.y}`;
      const list = shared.get(key);
      if (list) list.push(i);
      else shared.set(key, [i]);
    } else if (b.kind === "gather") {
      const key = `${b.around.x}|${b.around.y}|${b.around.w}|${b.around.h}`;
      const list = gathered.get(key);
      if (list) list.push(i);
      else gathered.set(key, [i]);
    } else if (b.kind === "sleep") sleepers.push(i);
  });

  const ranked = (idx: number[]) =>
    [...idx].sort((p, q) => byId(agents[p] as Agent, agents[q] as Agent));

  for (const idx of shared.values()) {
    const order = ranked(idx);
    const rmax = Math.max(...order.map((i) => (agents[i] as Agent).radius));
    order.forEach((i, rank) => {
      const b = (agents[i] as Agent).behaviour;
      const at =
        b.kind === "work"
          ? b.target
          : b.kind === "hold"
            ? b.at
            : b.kind === "queue"
              ? b.spot
              : null;
      if (!at) return;
      const off = spiralOffset(rank, 2 * rmax + 4);
      spots[i] = { x: at.x + off.x, y: at.y + off.y };
    });
  }

  for (const idx of gathered.values()) {
    const order = ranked(idx);
    const first = agents[order[0] ?? 0]?.behaviour;
    if (first?.kind !== "gather") continue;
    const rmax = Math.max(...order.map((i) => (agents[i] as Agent).radius));
    const points = ringPoints(first.around, rmax, order.length, world);
    order.forEach((i, rank) => {
      spots[i] = points[rank] ?? points[0] ?? null;
    });
  }

  if (sleepers.length > 0) {
    const rmax = Math.max(...sleepers.map((i) => (agents[i] as Agent).radius));
    const slots = napSlots(world.napArea, rmax);
    const claimed = new Set<number>();
    const pending: number[] = [];
    for (const i of sleepers) {
      const m = (agents[i] as Agent).mind as Mind;
      if (m.slot >= 0 && m.slot < slots.length && !claimed.has(m.slot)) claimed.add(m.slot);
      else {
        m.slot = -1;
        pending.push(i);
      }
    }
    for (let s = 0; s < slots.length && pending.length > 0; s++) {
      if (claimed.has(s)) continue;
      const slot = slots[s] as Vec;
      let bestAt = 0;
      let bestD = Number.POSITIVE_INFINITY;
      pending.forEach((i, at) => {
        const p = (agents[i] as Agent).pos;
        const d = (p.x - slot.x) ** 2 + (p.y - slot.y) ** 2;
        if (d < bestD) {
          bestD = d;
          bestAt = at;
        }
      });
      const [i] = pending.splice(bestAt, 1);
      if (i === undefined) break;
      ((agents[i] as Agent).mind as Mind).slot = s;
      claimed.add(s);
    }
    const centre = {
      x: world.napArea.x + world.napArea.w / 2,
      y: world.napArea.y + world.napArea.h / 2,
    };
    for (const i of sleepers) {
      const m = (agents[i] as Agent).mind as Mind;
      spots[i] = m.slot >= 0 ? (slots[m.slot] ?? centre) : centre;
    }
  }
  return spots;
}

// --- Steering ----------------------------------------------------------------------------------------------------

/** Velocity that pushes a wanderer away from avoid rects and bounds edges, growing as it gets closer. */
function steer(a: Agent, world: World, out: Vec): void {
  out.x = 0;
  out.y = 0;
  const p = a.pos;
  const r = a.radius;
  for (const rect of world.avoid) {
    const cx = clamp(p.x, rect.x, rect.x + rect.w);
    const cy = clamp(p.y, rect.y, rect.y + rect.h);
    let dx = p.x - cx;
    let dy = p.y - cy;
    let d = Math.hypot(dx, dy);
    if (d < 1e-6) {
      // Inside the rect: head for the nearest side.
      const l = p.x - rect.x;
      const rt = rect.x + rect.w - p.x;
      const t = p.y - rect.y;
      const bt = rect.y + rect.h - p.y;
      const m = Math.min(l, rt, t, bt);
      dx = m === l ? -1 : m === rt ? 1 : 0;
      dy = m === t ? -1 : m === bt ? 1 : 0;
      if (dx !== 0) dy = 0;
      d = 1;
    }
    const free = d - r;
    if (free < AVOID_MARGIN) {
      const k = 1 - Math.max(0, free) / AVOID_MARGIN;
      const f = AVOID_PUSH * k * k;
      out.x += (dx / d) * f;
      out.y += (dy / d) * f;
    }
  }
  const b = world.bounds;
  const edge = (dist: number) => {
    if (dist >= BOUNDS_MARGIN) return 0;
    const k = 1 - Math.max(0, dist) / BOUNDS_MARGIN;
    return BOUNDS_PUSH * k * k;
  };
  out.x += edge(p.x - (b.x + r)) - edge(b.x + b.w - r - p.x);
  out.y += edge(p.y - (b.y + r)) - edge(b.y + b.h - r - p.y);
}

const wrapAngle = (a: number) => {
  let v = a;
  while (v > Math.PI) v -= Math.PI * 2;
  while (v < -Math.PI) v += Math.PI * 2;
  return v;
};

// --- Step --------------------------------------------------------------------------------------------------------

/** Share of a pair's overlap an agent moves out of the way: parked agents are immovable, arrived ones heavy. */
function giveWay(a: Agent): number {
  const m = a.mind;
  if (!m) return 1;
  if (m.settled && (a.behaviour.kind === "sleep" || a.behaviour.kind === "hold")) return 0;
  return m.settled || m.arrived ? 0.25 : 1;
}

/**
 * A bot walking to its bed may cross a pile that is already asleep: a parked pile would otherwise wall off the slots
 * behind it and the late sleepers would press against it forever. Final slots never overlap, so the pass is brief.
 */
function bedTime(a: Agent, b: Agent): boolean {
  return (
    a.behaviour.kind === "sleep" &&
    b.behaviour.kind === "sleep" &&
    !(a.mind?.settled && b.mind?.settled)
  );
}

function pairDirection(a: Agent, b: Agent): Vec {
  const angle = ((hashStr(a.id) ^ hashStr(b.id)) % 3600) * ((Math.PI * 2) / 3600);
  return { x: Math.cos(angle), y: Math.sin(angle) };
}

/**
 * Advance the crowd by `dtMs`. Pure: the input agents are not mutated; the result is a new array in the same order.
 * The same agents, world and seeded rng always give the same result. `dtMs` is clamped to 50 ms.
 */
export function step(agents: Agent[], world: World, dtMs: number, rng: () => number): Agent[] {
  const n = agents.length;
  const dt = clamp(dtMs, 0, MAX_DT_MS) / 1000;
  const out: Agent[] = agents.map((a) => ({
    ...a,
    pos: { x: a.pos.x, y: a.pos.y },
    vel: { x: a.vel.x, y: a.vel.y },
    mind: syncMind(a, rng),
  }));
  if (n === 0) return out;

  const spots = planSpots(out, world);

  // Aim points: a reachable stand point per agent, with the queue's pacing swing added.
  const aims: (Vec | null)[] = out.map((a, i) => {
    const spot = spots[i];
    const m = a.mind as Mind;
    if (!spot) return null;
    if (a.behaviour.kind === "queue") {
      m.phase += PACE_W * dt;
      return reachable({ x: spot.x + PACE_AMP * Math.sin(m.phase), y: spot.y }, a.radius, world);
    }
    return reachable(spot, a.radius, world);
  });

  // Soft separation and pod centres, shared by everyone who wanders or paces.
  const sepX = new Float64Array(n);
  const sepY = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = out[i] as Agent;
    for (let j = i + 1; j < n; j++) {
      const b = out[j] as Agent;
      const dx = a.pos.x - b.pos.x;
      const dy = a.pos.y - b.pos.y;
      const d = Math.hypot(dx, dy);
      const minD = a.radius + b.radius;
      if (d >= minD + SEP_RANGE) continue;
      const dir = d < 1e-6 ? pairDirection(a, b) : { x: dx / d, y: dy / d };
      const f = SEP_PUSH * Math.min(2, 1 - (d - minD) / SEP_RANGE);
      sepX[i] = (sepX[i] ?? 0) + dir.x * f;
      sepY[i] = (sepY[i] ?? 0) + dir.y * f;
      sepX[j] = (sepX[j] ?? 0) - dir.x * f;
      sepY[j] = (sepY[j] ?? 0) - dir.y * f;
    }
  }
  const pods = new Map<string, { x: number; y: number; n: number }>();
  for (const a of out) {
    if (a.behaviour.kind !== "wander") continue;
    const pod = pods.get(a.group);
    if (pod) {
      pod.x += a.pos.x;
      pod.y += a.pos.y;
      pod.n++;
    } else pods.set(a.group, { x: a.pos.x, y: a.pos.y, n: 1 });
  }

  const alpha = 1 - Math.exp(-dt / TAU_V);
  const push = { x: 0, y: 0 };

  for (let i = 0; i < n; i++) {
    const a = out[i] as Agent;
    const m = a.mind as Mind;
    const kind = a.behaviour.kind;
    const aim = aims[i];

    if (kind === "wander" || !aim) {
      // --- wander: slow walks and pauses, drifting heading, gentle steering, weak pod cohesion.
      m.timer -= dt;
      if (m.timer <= 0) {
        m.walking = !m.walking;
        if (m.walking) {
          m.timer = 2 + rng() * 4;
          m.speed = WANDER_MIN + rng() * WANDER_SPREAD;
          m.heading += (rng() - 0.5) * 1.2;
        } else m.timer = 1 + rng() * 3;
      }
      if (m.walking) m.heading += (rng() - 0.5) * WANDER_TURN * Math.sqrt(dt);
      let wx = m.walking ? Math.cos(m.heading) * m.speed : 0;
      let wy = m.walking ? Math.sin(m.heading) * m.speed : 0;
      steer(a, world, push);
      if (m.walking && (push.x !== 0 || push.y !== 0)) {
        const want = Math.atan2(wy + push.y, wx + push.x);
        m.heading += wrapAngle(want - m.heading) * (1 - Math.exp(-dt * 3));
        wx = Math.cos(m.heading) * m.speed;
        wy = Math.sin(m.heading) * m.speed;
      }
      let vx = wx + push.x + (sepX[i] ?? 0);
      let vy = wy + push.y + (sepY[i] ?? 0);
      const pod = pods.get(a.group);
      if (pod && pod.n > 1) {
        const cx = pod.x / pod.n;
        const cy = pod.y / pod.n;
        const d = Math.hypot(cx - a.pos.x, cy - a.pos.y);
        const radius = POD_R + 6 * Math.sqrt(pod.n);
        if (d > radius) {
          const pull = POD_PULL * Math.min(1, (d - radius) / radius);
          vx += ((cx - a.pos.x) / d) * pull;
          vy += ((cy - a.pos.y) / d) * pull;
        }
      }
      const sp = Math.hypot(vx, vy);
      if (sp > WANDER_CAP) {
        vx = (vx / sp) * WANDER_CAP;
        vy = (vy / sp) * WANDER_CAP;
      }
      a.vel.x += (vx - a.vel.x) * alpha;
      a.vel.y += (vy - a.vel.y) * alpha;
      a.pos.x += a.vel.x * dt;
      a.pos.y += a.vel.y * dt;
      continue;
    }

    // --- parked: hold on its spot until something pushes it away.
    if (m.settled) {
      if (Math.hypot(a.pos.x - aim.x, a.pos.y - aim.y) > 1.5) m.settled = false;
      else {
        a.vel.x = 0;
        a.vel.y = 0;
        if (giveWay(a) === 0) {
          a.pos.x = aim.x;
          a.pos.y = aim.y;
        }
        continue;
      }
    }

    // --- work, arrived: sway in place around the target.
    if (kind === "work" && m.arrived) {
      const ramp = (c: number) => Math.min(1, c / 1.2);
      const sway = (phase: number, c: number): Vec => ({
        x: aim.x + SWAY_X * ramp(c) * Math.sin(phase),
        y: aim.y + SWAY_Y * ramp(c) * Math.sin(phase * 2 + 1),
      });
      const was = sway(m.phase, m.clock);
      if (Math.hypot(a.pos.x - was.x, a.pos.y - was.y) > 3.5) m.arrived = false;
      else {
        m.phase += SWAY_W * dt;
        m.clock += dt;
        const now = sway(m.phase, m.clock);
        a.vel.x = dt > 0 ? (now.x - a.pos.x) / dt : 0;
        a.vel.y = dt > 0 ? (now.y - a.pos.y) / dt : 0;
        a.pos.x = now.x;
        a.pos.y = now.y;
        continue;
      }
    }

    // --- seek the aim point (work, queue, sleep, gather, hold): walk, ease in, never overshoot.
    // Detours are committed: walk to the chosen corner, remember it, then re-plan from there.
    if (m.via && Math.hypot(m.via.x - a.pos.x, m.via.y - a.pos.y) < 3) {
      m.skip = m.via;
      m.via = null;
    }
    if (!m.via) {
      m.via = waypoint(a.pos, aim, a.radius, world, m.skip);
      if (!m.via) m.skip = null;
    }
    const via = m.via;
    const to = via ?? aim;
    const gx = to.x - a.pos.x;
    const gy = to.y - a.pos.y;
    const gd = Math.hypot(gx, gy);
    const vmax =
      kind === "work"
        ? WORK_SPEED
        : kind === "sleep"
          ? SLEEP_SPEED
          : kind === "gather"
            ? GATHER_SPEED
            : kind === "hold"
              ? HOLD_SPEED
              : QUEUE_SPEED;
    const sp = via ? vmax : Math.min(vmax, ARRIVE_K * gd);
    let vx = gd > 1e-6 ? (gx / gd) * sp : 0;
    let vy = gd > 1e-6 ? (gy / gd) * sp : 0;
    if (kind === "queue") {
      vx += sepX[i] ?? 0;
      vy += sepY[i] ?? 0;
    }
    a.vel.x += (vx - a.vel.x) * alpha;
    a.vel.y += (vy - a.vel.y) * alpha;
    const sx = a.vel.x * dt;
    const sy = a.vel.y * dt;
    if (!via && Math.hypot(sx, sy) >= gd) {
      a.pos.x = aim.x;
      a.pos.y = aim.y;
      a.vel.x = 0;
      a.vel.y = 0;
    } else {
      a.pos.x += sx;
      a.pos.y += sy;
    }
  }

  // Hard pass: positional separation, then bounds and avoid rects. Constraints go last, so they always hold.
  for (let it = 0; it < PAIR_ITERATIONS; it++) {
    for (let i = 0; i < n; i++) {
      const a = out[i] as Agent;
      for (let j = i + 1; j < n; j++) {
        const b = out[j] as Agent;
        const dx = a.pos.x - b.pos.x;
        const dy = a.pos.y - b.pos.y;
        const d = Math.hypot(dx, dy);
        const minD = a.radius + b.radius;
        if (d >= minD) continue;
        if (bedTime(a, b)) continue;
        const wa = giveWay(a);
        const wb = giveWay(b);
        if (wa + wb === 0) continue;
        const dir = d < 1e-6 ? pairDirection(a, b) : { x: dx / d, y: dy / d };
        const overlap = minD - d;
        const ma = (overlap * wa) / (wa + wb);
        const mb = (overlap * wb) / (wa + wb);
        a.pos.x += dir.x * ma;
        a.pos.y += dir.y * ma;
        b.pos.x -= dir.x * mb;
        b.pos.y -= dir.y * mb;
      }
    }
    for (const a of out) constrain(a.pos, a.radius, world);
  }

  // Arrival: nearly on the aim point (or crowded out of the last pixel and calm) snaps on and parks.
  for (let i = 0; i < n; i++) {
    const a = out[i] as Agent;
    const m = a.mind as Mind;
    const aim = aims[i];
    const kind = a.behaviour.kind;
    if (!aim || kind === "queue" || m.settled || m.arrived) continue;
    const d = Math.hypot(a.pos.x - aim.x, a.pos.y - aim.y);
    const calm = d <= 2.5 && Math.hypot(a.vel.x, a.vel.y) < 4;
    m.calm = calm ? m.calm + dt : 0;
    if (d > SNAP && m.calm <= 0.8) continue;
    a.pos.x = aim.x;
    a.pos.y = aim.y;
    a.vel.x = 0;
    a.vel.y = 0;
    m.calm = 0;
    if (kind === "work") {
      m.arrived = true;
      m.clock = 0;
    } else m.settled = true;
  }
  return out;
}

// --- Reduced motion ----------------------------------------------------------------------------------------------

/**
 * Reduced motion: no roaming, bots sit in tidy rows. Rows fill from the floor up, left to right, one group after
 * another so same-type bots stay together; cells that would touch an avoid rect are skipped. Never overlaps and stays
 * inside the bounds (an over-full crew first tightens the gaps, and only then, as a last resort, stacks the rest).
 */
export function rowsLayout(agents: Agent[], world: World): Record<string, Vec> {
  const out: Record<string, Vec> = {};
  if (agents.length === 0) return out;
  const sorted = [...agents].sort(
    (a, b) => (a.group < b.group ? -1 : a.group > b.group ? 1 : 0) || byId(a, b),
  );
  const rmax = Math.max(...agents.map((a) => a.radius));
  const b = world.bounds;
  const pad = rmax + GAP;
  const blocked = (p: Vec) =>
    world.avoid.some(
      (r) => p.x > r.x - pad && p.x < r.x + r.w + pad && p.y > r.y - pad && p.y < r.y + r.h + pad,
    );

  let placed = 0;
  for (const gap of [10, 4, 0]) {
    placed = 0;
    const pitch = 2 * rmax + gap;
    const left = b.x + rmax;
    const right = b.x + b.w - rmax;
    for (let y = b.y + b.h - rmax; y >= b.y + rmax - 1e-6 && placed < sorted.length; y -= pitch) {
      for (let x = left; x <= right + 1e-6 && placed < sorted.length; x += pitch) {
        if (blocked({ x, y })) continue;
        const a = sorted[placed];
        if (a) out[a.id] = { x, y };
        placed++;
      }
    }
    if (placed === sorted.length) return out;
  }
  // No room even with touching rows: park the rest in the last free spot (overlap is unavoidable here).
  const fallback = Object.values(out).at(-1) ?? { x: b.x + b.w / 2, y: b.y + b.h / 2 };
  for (const a of sorted.slice(placed)) out[a.id] = { ...fallback };
  return out;
}
