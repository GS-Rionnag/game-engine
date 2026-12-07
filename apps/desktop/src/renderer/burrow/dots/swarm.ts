/* The Dot swarm simulation. Pure TypeScript (no DOM, no three.js), seeded, unit-tested in Node.

   Every Dot is a few hundred particles. Each particle chases a target point on a damped spring; the targets come
   from shapes (dot-shapes.ts) placed around the Dot's centre and turned for depth (head yaw and pitch), so:
   - a moving Dot trails its slower particles (a comet) and re-forms when it stops;
   - a change of state re-targets particles in a left-to-right wave, so the swarm pours from one shape to the next;
   - working, a share of the body peels off above the head and builds the role symbol ("projector"), or the whole
     swarm becomes the symbol ("morph").

   Output: flat arrays for every particle of every Dot (position, colour, size, alpha, grain) in draw order (floor
   shadow, body, traits, eyes, couriers). The renderer uploads them as they are; `version` changes when they are
   reallocated. The hot loop allocates nothing. */
import type { BotType } from "@ce/contracts";
import {
  type DotState,
  dotLookOf,
  dotVariantOf,
  GRAIN_ID,
  hexRgb,
  type Rgb,
  SIGNAL_COLOURS,
  shiftRgb,
  type Trait,
} from "./dot-look";
import {
  bodyShape,
  EYE_AT,
  eyeShape,
  type GlyphId,
  glyphShape,
  moveGlyphPoint,
  type Shape,
  seeded,
} from "./dot-shapes";

export interface SwarmStyle {
  /** Body particles of a scale-1 Dot. */
  bodyCount: number;
  /** Particles per eye. */
  eyeCount: number;
  /** Particle core diameter, px. */
  size: number;
  /** Dark theme halo strength, 0..1. */
  glow: number;
  working: "projector" | "morph";
  /** Body radius of a scale-1 Dot, px. */
  radius: number;
}

export const SWARM_STYLES = {
  /** Fine glowing dust: many small particles (the default). */
  dust: { bodyCount: 520, eyeCount: 16, size: 1.7, glow: 0.9, working: "projector", radius: 20 },
  /** Medium grain. */
  grain: { bodyCount: 320, eyeCount: 11, size: 2.3, glow: 0.75, working: "projector", radius: 20 },
  /** Countable beads: few, larger particles, closest to micro-robots. */
  beads: { bodyCount: 170, eyeCount: 7, size: 3.4, glow: 0.6, working: "projector", radius: 20 },
} as const satisfies Record<string, SwarmStyle>;

export interface DotInput {
  id: string;
  type: BotType;
  variant: number;
  state: DotState;
  lead?: boolean;
  /** Centre, px. The swarm eases its centre here (a spring), so a jump reads as a flight. */
  x: number;
  y: number;
  /** -1..1 look direction; null rests per state (or follows the pointer when it is near). */
  gaze?: { x: number; y: number } | null;
}

/* Particle kinds, in draw order within a Dot. */
const SHADOW = 0;
const BODY = 1;
const TRAIT = 2;
const ORBIT = 3;
const EYE = 4;
const COURIER = 5;

/** A message is a paper plane of particles that draws a dotted trail ("........") behind it. */
const PLANE = 7;
const TRAIL = 10;
const COURIERS_PER_FLIGHT = PLANE + TRAIL;
/** The plane's shape (nose to the right, units of R), turned along its flight. */
const PLANE_PTS: readonly (readonly [number, number])[] = [
  [0.55, 0],
  [0.12, -0.17],
  [0.12, 0.17],
  [-0.32, -0.38],
  [-0.32, 0.38],
  [-0.22, 0],
  [-0.02, 0],
];
const LAND_S = 0.45;
const FLIGHT_END = 0.6 + 0.55;
/** Done: happy (check, ^ ^ eyes, two hops) for this long, then home into the Director. */
const HAPPY_S = 1.6;
const MAX_FLIGHTS = 3;
const FLIGHT_S = 0.6;

const BODY_K = 150;
const GLYPH_K = 190;
const ZETA = 0.62;

type Flight = { to: string; t: number; bend: number };
type Placement = { share: number; ox: number; oy: number; scale: number };

type DotRt = {
  input: DotInput;
  seed: string;
  R: number;
  rgb: Rgb;
  grain: number;
  icon: GlyphId;
  work: GlyphId;
  /** The glyph is playing its animation (working, a click), since `animT0`. Still otherwise. */
  animOn: boolean;
  animT0: number;
  /** Per-particle glyph visibility (typed text hides untyped characters). */
  gv: Float32Array;
  n: number;
  nBody: number;
  nOrbit: number;
  kind: Uint8Array;
  px: Float32Array;
  py: Float32Array;
  pz: Float32Array;
  vx: Float32Array;
  vy: Float32Array;
  k: Float32Array;
  ph: Float32Array;
  shade: Float32Array;
  sz: Float32Array;
  lag: Float32Array;
  slot: Int16Array;
  inGlyph: Uint8Array;
  delay: Float32Array;
  /** Retiring: scatter offsets. Failed: heap offsets. (x, y) per particle, units of R. */
  aside: Float32Array;
  /** Head-local position after the head turn (units of R): carves the eye sockets. */
  lx: Float32Array;
  ly: Float32Array;
  /** Eye centres after the head turn: left x, y, right x, y (units of R). */
  eyeC: Float32Array;
  body: Shape;
  reduced: Shape | null;
  eyes: Shape;
  traitPts: Shape | null;
  glyph: Shape | null;
  glyphId: GlyphId | null;
  glyphPlace: Placement;
  glyphKey: string;
  glyphTone: "role" | "needs" | "go";
  morphT: number;
  cx: number;
  cy: number;
  cvx: number;
  cvy: number;
  yaw: number;
  pitch: number;
  stateT: number;
  blinkAt: number;
  blinkT: number;
  hover: number;
  hoverOn: boolean;
  pokeT: number;
  flourishUntil: number;
  flights: Flight[];
  /** Done: the Director this Dot is flying home into (null otherwise). */
  home: DotRt | null;
  homeT: number;
  /** 1 far from home, 0 merged. */
  absorbK: number;
  absorbed: boolean;
  /** Happy eyes until this time (a Director that just took a Dot back). */
  happyUntil: number;
  rng: () => number;
};

/** Per-Dot values for one frame, shared by all its particles (reused, never reallocated). */
type Frame = {
  quiet: boolean;
  t: number;
  R: number;
  cx: number;
  cy: number;
  sx: number;
  sy: number;
  stretch: number;
  ux: number;
  uy: number;
  noise: number;
  cyaw: number;
  syaw: number;
  cp: number;
  sp: number;
  eyeOpen: number;
  eyeWide: number;
  eyesHidden: boolean;
  eyeHappy: boolean;
};

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const ease = (t: number) => t * t * (3 - 2 * t);
const easeInOut = (p: number) => (p < 0.5 ? 2 * p * p : 1 - (-2 * p + 2) ** 2 / 2);
const f32 = (a: Float32Array, i: number) => a[i] as number;

/** Peeled share and placement of a glyph (projector: above the head; small marks use fewer particles). */
function placementOf(id: GlyphId, projector: boolean): Placement {
  if (!projector) return { share: 1, ox: 0, oy: 0, scale: 1.25 };
  if (id === "window") return { share: 0.55, ox: 0, oy: -2.65, scale: 1.45 };
  if (id === "crown") return { share: 0.34, ox: 0, oy: -1.62, scale: 0.74 }; // worn, just above the head
  if (id === "z") return { share: 0.1, ox: 0.95, oy: -1.55, scale: 0.42 };
  if (id === "clock") return { share: 0.26, ox: 0, oy: -2.05, scale: 0.72 };
  if (id === "check") return { share: 0.3, ox: 0, oy: -2.15, scale: 0.85 };
  if (id === "question") return { share: 0.32, ox: 0, oy: -2.3, scale: 0.95 };
  return { share: 0.42, ox: 0, oy: -2.4, scale: 1.08 };
}

function traitShape(trait: Trait, n: number, seed: string): Shape | null {
  if (n === 0 || (trait !== "antenna" && trait !== "tuft")) return null;
  const r = seeded(`trait:${seed}`);
  const s: Shape = {
    n,
    x: new Float32Array(n),
    y: new Float32Array(n),
    z: new Float32Array(n),
    part: new Uint8Array(n),
  };
  for (let i = 0; i < n; i++) {
    const t = n === 1 ? 0 : i / (n - 1);
    let x: number;
    let y: number;
    if (trait === "antenna") {
      if (t < 0.6) {
        const u = t / 0.6;
        x = 0.06 + u * 0.16;
        y = -0.97 - u * 0.42;
      } else {
        const a = (t - 0.6) * 2.5 * Math.PI * 2;
        x = 0.25 + Math.cos(a) * 0.1;
        y = -1.5 + Math.sin(a) * 0.1;
      }
    } else {
      const strand = Math.min(2, Math.floor(t * 3));
      const u = t * 3 - strand;
      const dx = (strand - 1) * 0.16;
      x = dx + dx * u * 0.9;
      y = -0.98 - u * (strand === 1 ? 0.34 : 0.26);
    }
    s.x[i] = x + (r() - 0.5) * 0.03;
    s.y[i] = y + (r() - 0.5) * 0.03;
    s.z[i] = 0.25;
  }
  return s;
}

/** Pair sources with targets in sorted order of a key, so neighbours stay neighbours through a morph. */
function sortedPairs(
  src: number[],
  srcKey: (i: number) => number,
  n: number,
  dstKey: (j: number) => number,
): (readonly [number, number, number])[] {
  const sk = new Map(src.map((i) => [i, srcKey(i)]));
  const a = [...src].sort((p, q) => (sk.get(p) ?? 0) - (sk.get(q) ?? 0));
  const b = Array.from({ length: n }, (_, j) => j).sort((p, q) => dstKey(p) - dstKey(q));
  return a.map((i, rank) => [i, b[rank] ?? 0, rank] as const);
}

export class Swarm {
  readonly style: SwarmStyle;
  dark = false;
  reduced = false;
  time = 0;
  /** Output arrays (draw order), valid up to `count`. */
  pos = new Float32Array(0);
  color = new Float32Array(0);
  size = new Float32Array(0);
  alpha = new Float32Array(0);
  grain = new Float32Array(0);
  count = 0;
  version = 0;
  private dots = new Map<string, DotRt>();
  private order: string[] = [];
  private pointer = { x: 0, y: 0, on: false };
  private out = new Float32Array(3);
  private look = new Float32Array(2);
  private fr: Frame = {
    quiet: true,
    t: 0,
    R: 1,
    cx: 0,
    cy: 0,
    sx: 1,
    sy: 1,
    stretch: 0,
    ux: 0,
    uy: 0,
    noise: 0,
    cyaw: 1,
    syaw: 0,
    cp: 1,
    sp: 0,
    eyeOpen: 1,
    eyeWide: 1,
    eyesHidden: false,
    eyeHappy: false,
  };

  constructor(style: SwarmStyle = SWARM_STYLES.dust) {
    this.style = style;
  }

  private get projector(): boolean {
    return this.style.working === "projector";
  }

  /** Add, update and remove Dots. A Dot first seen in "hatching" assembles from a point. */
  sync(inputs: readonly DotInput[]): void {
    const seen = new Set<string>();
    for (const input of inputs) {
      seen.add(input.id);
      const d = this.dots.get(input.id);
      if (!d) this.dots.set(input.id, this.create(input));
      else this.update(d, input);
    }
    for (const id of [...this.dots.keys()]) if (!seen.has(id)) this.dots.delete(id);
    this.order = inputs.map((i) => i.id);
  }

  setPointer(x: number, y: number, on: boolean): void {
    this.pointer.x = x;
    this.pointer.y = y;
    this.pointer.on = on;
  }

  setHover(id: string, on: boolean): void {
    const d = this.dots.get(id);
    if (d) d.hoverOn = on;
  }

  /** Light/dark switch: recompute colours. */
  setDark(dark: boolean): void {
    if (this.dark === dark) return;
    this.dark = dark;
    for (const d of this.dots.values()) this.recolour(d);
  }

  /** A click: the swarm bursts outward, bounces, and (idle or asleep) flashes its role symbol. */
  poke(id: string): void {
    const d = this.dots.get(id);
    if (!d) return;
    d.pokeT = 0;
    if (this.reduced) return;
    const burst = 3.2 * d.R;
    for (let i = 0; i < d.n; i++) {
      const kd = d.kind[i];
      if (kd !== BODY && kd !== TRAIT && kd !== ORBIT) continue;
      const dx = f32(d.px, i) - d.cx;
      const dy = f32(d.py, i) - d.cy;
      const len = Math.hypot(dx, dy) || 1;
      const kick = burst * (0.7 + 0.6 * d.rng());
      d.vx[i] = f32(d.vx, i) + (dx / len) * kick;
      d.vy[i] = f32(d.vy, i) + (dy / len) * kick;
    }
    const st = d.input.state;
    if (st === "idle" || st === "sleeping") d.flourishUntil = this.time + 1.3;
  }

  /**
   * A message: the sender tosses a paper plane of particles (its colour) that arcs to the receiver in ≤ 600 ms,
   * drawing a dotted trail that fades from the start. Both look at it; on landing it bursts into a ring round the
   * receiver, which bobs. At most 3 in flight per sender.
   */
  send(fromId: string, toId: string): void {
    const d = this.dots.get(fromId);
    if (!d || !this.dots.has(toId) || this.reduced) return;
    if (d.flights.length >= MAX_FLIGHTS) d.flights.shift();
    d.flights.push({ to: toId, t: 0, bend: d.rng() < 0.5 ? -1 : 1 });
    d.pokeT = Math.min(d.pokeT, 0.3);
  }

  /** True once a hatching Dot has assembled or a retiring one has scattered (at once under reduced motion). */
  settled(id: string): boolean {
    const d = this.dots.get(id);
    if (!d || this.reduced) return true;
    if (d.input.state === "hatching") return d.stateT > 1.1;
    if (d.input.state === "retiring") return d.stateT > 1.25;
    // Done: once it has flown home into the Director (or, with no Director, after its happy moment).
    if (d.input.state === "done") return d.absorbed || (!d.home && d.stateT > HAPPY_S + 0.3);
    return true;
  }

  /**
   * Moves a Dot's input point (the crowd simulation calls this every frame; `sync` keeps whatever was placed last
   * unless the caller passes new coordinates). The centre follows on its spring. False for an unknown id.
   */
  moveTo(id: string, x: number, y: number): boolean {
    const d = this.dots.get(id);
    if (!d) return false;
    if (d.input.x !== x || d.input.y !== y) d.input = { ...d.input, x, y };
    return true;
  }

  /**
   * The box a Dot's drawing covers as last written (body, trait, eyes and icon; not its floor shadow or its flying
   * couriers), in px, or undefined. For layout checks: O(particles of that Dot).
   */
  extent(id: string): { x: number; y: number; w: number; h: number } | undefined {
    let o = 0;
    for (const other of this.order) {
      const d = this.dots.get(other);
      if (!d) continue;
      if (other !== id) {
        o += d.n;
        continue;
      }
      let x0 = Number.POSITIVE_INFINITY;
      let y0 = Number.POSITIVE_INFINITY;
      let x1 = Number.NEGATIVE_INFINITY;
      let y1 = Number.NEGATIVE_INFINITY;
      for (let i = 0; i < d.n && o + i < this.count; i++) {
        const kd = d.kind[i];
        if (kd === SHADOW || kd === COURIER || (this.alpha[o + i] ?? 0) < 0.05) continue;
        const r = (this.size[o + i] ?? 0) / 2;
        const x = this.pos[(o + i) * 3] ?? 0;
        const y = this.pos[(o + i) * 3 + 1] ?? 0;
        x0 = Math.min(x0, x - r);
        y0 = Math.min(y0, y - r);
        x1 = Math.max(x1, x + r);
        y1 = Math.max(y1, y + r);
      }
      return x1 >= x0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : undefined;
    }
    return undefined;
  }

  /** Centre of a Dot as drawn now (it lags its input while travelling), or undefined. */
  centre(id: string): { x: number; y: number; r: number } | undefined {
    const d = this.dots.get(id);
    return d ? { x: d.cx, y: d.cy, r: d.R } : undefined;
  }

  private create(input: DotInput): DotRt {
    const look = dotLookOf(input.type);
    const variant = dotVariantOf(input.variant);
    const st = this.style;
    const R = st.radius * look.scale;
    const seed = `${input.id}:${input.type}:${input.variant}`;
    const rng = seeded(seed);
    const density = st.bodyCount / 320;
    const nBody = Math.round(st.bodyCount * look.scale * look.scale);
    const trait: Trait = input.type === "director" ? "none" : variant.trait; // the Director has its crown
    const nTrait =
      trait === "antenna" || trait === "tuft" ? Math.max(5, Math.round(14 * density)) : 0;
    const nOrbit =
      (trait === "orbit" ? Math.max(5, Math.round(18 * density)) : 0) + (input.lead ? 3 : 0);
    const nEye = st.eyeCount * 2;
    const nCourier = COURIERS_PER_FLIGHT * MAX_FLIGHTS;
    const n = 1 + nBody + nTrait + nOrbit + nEye + nCourier;
    const kind = new Uint8Array(n);
    const slot = new Int16Array(n);
    let o = 0;
    const put = (k: number, count: number) => {
      for (let j = 0; j < count; j++, o++) {
        kind[o] = k;
        slot[o] = j;
      }
    };
    put(SHADOW, 1);
    put(BODY, nBody);
    put(TRAIT, nTrait);
    put(ORBIT, nOrbit);
    put(EYE, nEye);
    put(COURIER, nCourier);

    const d: DotRt = {
      input,
      seed,
      R,
      rgb: [0, 0, 0],
      grain: GRAIN_ID[look.grain],
      icon: look.icon,
      work: look.work,
      animOn: false,
      animT0: 0,
      gv: new Float32Array(n).fill(1),
      n,
      nBody,
      nOrbit,
      kind,
      px: new Float32Array(n),
      py: new Float32Array(n),
      pz: new Float32Array(n),
      vx: new Float32Array(n),
      vy: new Float32Array(n),
      k: new Float32Array(n),
      ph: new Float32Array(n),
      shade: new Float32Array(n),
      sz: new Float32Array(n),
      lag: new Float32Array(n),
      slot,
      inGlyph: new Uint8Array(n),
      delay: new Float32Array(n),
      aside: new Float32Array(n * 2),
      lx: new Float32Array(n),
      ly: new Float32Array(n),
      eyeC: new Float32Array(4),
      body: bodyShape(nBody, seed),
      reduced: null,
      eyes: eyeShape(st.eyeCount, seed),
      traitPts: traitShape(trait, nTrait, seed),
      glyph: null,
      glyphId: null,
      glyphPlace: placementOf("ellipsis", true),
      glyphKey: "",
      glyphTone: "role",
      morphT: 99,
      cx: input.x,
      cy: input.y,
      cvx: 0,
      cvy: 0,
      yaw: 0,
      pitch: 0,
      stateT: 0,
      blinkAt: 1 + rng() * 4,
      blinkT: 99,
      hover: 0,
      hoverOn: false,
      pokeT: 99,
      flourishUntil: -1,
      flights: [],
      home: null,
      homeT: 0,
      absorbK: 1,
      absorbed: false,
      happyUntil: -1,
      rng,
    };
    for (let i = 0; i < n; i++) {
      d.k[i] = (kind[i] === EYE ? 1.6 : 0.72 + 0.56 * rng()) * BODY_K;
      d.ph[i] = rng() * Math.PI * 2;
      d.shade[i] = 0.86 + 0.28 * rng();
      d.sz[i] = 0.85 + 0.35 * rng();
      d.lag[i] = 0.015 + 0.07 * rng() ** 2;
      d.px[i] = input.x;
      d.py[i] = input.y;
    }
    this.recolour(d);
    if (input.state === "failed") this.fillHeap(d);
    this.retarget(d, true);
    if (input.state === "hatching" && !this.reduced) {
      // Hatched by the Director: the particles stream out of it (or, with no Director, burst from the spot) and
      // join in a staggered pour.
      const from = this.directorFor(d);
      const ox = from ? from.cx : input.x;
      const oy = from ? from.cy : input.y;
      for (let i = 0; i < n; i++) {
        d.px[i] = ox + (rng() - 0.5) * 2;
        d.py[i] = oy + (rng() - 0.5) * 2;
        const a = rng() * Math.PI * 2;
        const sp = R * (2 + rng() * 4);
        d.vx[i] = Math.cos(a) * sp;
        d.vy[i] = Math.sin(a) * sp - R * 2;
        d.delay[i] = rng() * 0.45;
      }
      d.morphT = 0;
    } else this.snapToTargets(d);
    return d;
  }

  private update(d: DotRt, input: DotInput): void {
    const prev = d.input;
    if (prev.type !== input.type || prev.variant !== input.variant || prev.lead !== input.lead) {
      const fresh = this.create(input);
      fresh.cx = d.cx;
      fresh.cy = d.cy;
      this.dots.set(input.id, fresh);
      return;
    }
    d.input = input;
    if (prev.state !== input.state) {
      d.stateT = 0;
      if (input.state === "retiring") this.fillScatter(d);
      if (input.state === "failed") this.fillHeap(d);
      this.retarget(d, false);
      if (this.reduced) this.snapToTargets(d);
    }
  }

  private recolour(d: DotRt): void {
    const look = dotLookOf(d.input.type);
    const v = dotVariantOf(d.input.variant);
    d.rgb = shiftRgb(hexRgb(this.dark ? look.dark : look.light), v.dh, v.dl);
  }

  private fillScatter(d: DotRt): void {
    for (let i = 0; i < d.n; i++) {
      const dx = f32(d.px, i) - d.cx;
      const dy = f32(d.py, i) - d.cy;
      const len = Math.hypot(dx, dy) || 1;
      const dist = 2.5 + d.rng() * 3;
      d.aside[i * 2] = (dx / len) * dist + (d.rng() - 0.5);
      d.aside[i * 2 + 1] = (dy / len) * dist - 1.6 - d.rng() * 1.5;
      d.delay[i] = d.rng() * 0.3;
    }
  }

  /** A slumped heap on the floor (failed). */
  private fillHeap(d: DotRt): void {
    for (let i = 0; i < d.n; i++) {
      const u = d.rng() * 2 - 1;
      d.aside[i * 2] = u * 1.35;
      d.aside[i * 2 + 1] = 0.98 - 0.62 * (1 - u * u) * d.rng() ** 0.7;
    }
  }

  /** The glyph the Dot shows now, and in which tone. */
  /**
   * The glyph above the Dot now, its tone, and whether it plays. Every Dot wears its role icon, held still; working,
   * the icon (or its working form: the coder's window) plays its animation. A click plays the icon for a moment.
   * Queued, needs-you, asleep and done swap the icon for their own sign; hatching and failed show none.
   */
  private wantedGlyph(d: DotRt): {
    id: GlyphId | null;
    tone: DotRt["glyphTone"];
    anim: boolean;
  } {
    const s = d.input.state;
    const poked = this.time < d.flourishUntil;
    if (s === "working") return { id: d.work, tone: "role", anim: true };
    if (s === "idle") return { id: d.icon, tone: "role", anim: poked };
    if (s === "needs-you") return { id: "question", tone: "needs", anim: true };
    if (s === "queued") return { id: "clock", tone: "role", anim: true };
    if (s === "sleeping")
      return poked
        ? { id: d.icon, tone: "role", anim: true }
        : { id: "z", tone: "role", anim: true };
    if (s === "done") {
      if (d.stateT < HAPPY_S) return { id: "check", tone: "go", anim: true };
      return d.home
        ? { id: null, tone: "role", anim: false }
        : { id: "z", tone: "role", anim: true };
    }
    if (s === "retiring") return { id: d.glyphId, tone: d.glyphTone, anim: false };
    return { id: null, tone: "role", anim: false };
  }

  /** The crew's Director (not `d` itself), if one is on stage and staying. */
  private directorFor(d: DotRt): DotRt | undefined {
    for (const o of this.dots.values())
      if (
        o !== d &&
        o.input.type === "director" &&
        o.input.state !== "retiring" &&
        o.input.state !== "done"
      )
        return o;
    return undefined;
  }

  private keyOf(d: DotRt): string {
    const w = this.wantedGlyph(d);
    return `${w.id ?? "-"}|${w.tone}|${this.projector ? "p" : "m"}|${d.input.state === "failed" ? "f" : ""}`;
  }

  /** Re-assign particles to shapes after a state or glyph change. `init` keeps the identity mapping. */
  private retarget(d: DotRt, init: boolean): void {
    const key = this.keyOf(d);
    if (!init && key === d.glyphKey) return;
    d.glyphKey = key;
    const want = this.wantedGlyph(d);
    d.glyphTone = want.tone;
    d.morphT = 0;
    const morph = !!want.id && !this.projector;
    const members: number[] = [];
    for (let i = 0; i < d.n; i++) {
      d.inGlyph[i] = 0;
      const kd = d.kind[i];
      if (kd === BODY || (morph && (kd === TRAIT || kd === ORBIT))) members.push(i);
    }
    const relX = (i: number) => f32(d.px, i) - d.cx;
    const relY = (i: number) => f32(d.py, i) - d.cy;
    let rest = members;
    if (want.id) {
      const pl = placementOf(want.id, this.projector);
      const ng = Math.max(6, Math.round(members.length * pl.share));
      // The top of the head peels off first: the shortest flight to a symbol above it.
      const byTop = [...members].sort((p, q) => relY(p) - relY(q));
      const peeled = byTop.slice(0, ng);
      rest = byTop.slice(ng);
      const g = glyphShape(want.id, ng, d.seed);
      d.glyph = g;
      d.glyphId = want.id;
      d.glyphPlace = pl;
      for (const [i, j, rank] of sortedPairs(peeled, relX, ng, (j) => f32(g.x, j))) {
        d.inGlyph[i] = 1;
        d.slot[i] = j;
        d.delay[i] = init ? 0 : 0.32 * (rank / ng) + d.rng() * 0.05;
        d.k[i] = GLYPH_K * (0.85 + 0.3 * d.rng());
      }
    } else {
      d.glyph = null;
      d.glyphId = null;
    }
    // The rest re-forms the body (smaller while part of it is away), matched by angle round the centre.
    const nb = rest.length;
    if (nb === 0) return;
    d.reduced = nb === d.nBody ? null : bodyShape(nb, `${d.seed}:${nb}`);
    const shape = d.reduced ?? d.body;
    if (init && !want.id) {
      for (const i of rest) d.slot[i] = (d.slot[i] ?? 0) % nb;
    } else
      for (const [i, j] of sortedPairs(
        rest,
        (i) => Math.atan2(relY(i), relX(i)),
        nb,
        (j) => Math.atan2(f32(shape.y, j), f32(shape.x, j)),
      )) {
        d.slot[i] = j;
        d.delay[i] = init ? 0 : d.rng() * 0.12;
        d.k[i] = BODY_K * (0.72 + 0.56 * d.rng());
      }
    if (!morph) {
      // Traits and orbits keep their own slots.
      let ti = 0;
      let oi = 0;
      for (let i = 0; i < d.n; i++) {
        if (d.kind[i] === TRAIT) d.slot[i] = ti++;
        else if (d.kind[i] === ORBIT) d.slot[i] = oi++;
      }
    }
  }

  private snapToTargets(d: DotRt): void {
    this.prepare(d, true);
    const out = this.out;
    for (let i = 0; i < d.n; i++) {
      this.target(d, i, out);
      d.px[i] = out[0] as number;
      d.py[i] = out[1] as number;
      d.vx[i] = 0;
      d.vy[i] = 0;
    }
  }

  /** Advance by `dtMs` (clamped to 50 ms) and write the output arrays. */
  step(dtMs: number): void {
    const dt = clamp(dtMs, 0, 50) / 1000;
    this.time += dt;
    for (const id of this.order) {
      const d = this.dots.get(id);
      if (d) this.stepDot(d, dt);
    }
    this.write();
  }

  private stepDot(d: DotRt, dt: number): void {
    const reduced = this.reduced;
    d.stateT += dt;
    d.morphT += dt;
    d.pokeT += dt;
    // Done: after its happy moment the Dot flies home into the Director.
    d.home =
      d.input.state === "done" && d.stateT >= HAPPY_S && !reduced && !d.absorbed
        ? (this.directorFor(d) ?? null)
        : null;
    if (d.home) d.homeT += dt;
    // A glyph can change without a state change (a click flourish ending, done going home or sleepy).
    if (this.keyOf(d) !== d.glyphKey) {
      this.retarget(d, false);
      if (reduced) this.snapToTargets(d);
    }
    // The icon starts playing from its first frame when work begins, and settles back to still when it ends.
    const anim = this.wantedGlyph(d).anim && !reduced;
    if (anim && !d.animOn) d.animT0 = this.time;
    d.animOn = anim;

    if (d.absorbed) {
      // Merged into the Director: it stays there (invisible) until the caller removes it.
      d.cvx = 0;
      d.cvy = 0;
    } else if (reduced) {
      d.cx = d.input.x;
      d.cy = d.input.y;
      d.cvx = 0;
      d.cvy = 0;
    } else {
      // Centre: a critically damped spring to the input point (or, going home, to the Director).
      const home = d.home;
      const w = home ? 6.5 : 5.5;
      const hx = home ? home.cx : d.input.x;
      const hy = home ? home.cy - home.R * 0.1 : d.input.y;
      d.cvx += (w * w * (hx - d.cx) - 2 * w * d.cvx) * dt;
      d.cvy += (w * w * (hy - d.cy) - 2 * w * d.cvy) * dt;
      d.cx += d.cvx * dt;
      d.cy += d.cvy * dt;
      if (home) {
        const dist = Math.sqrt((d.cx - home.cx) ** 2 + (d.cy - home.cy) ** 2);
        d.absorbK = clamp((dist - 0.35 * home.R) / (2.2 * home.R), 0, 1);
        if (d.absorbK <= 0.02 || d.homeT > 2.6) {
          // Merged: the Director bobs and smiles.
          d.absorbed = true;
          d.home = null;
          home.pokeT = 0;
          home.happyUntil = this.time + 0.9;
        }
      }
    }

    // Head: the input gaze, else the pointer when near, else a per-state rest pose; plus a slow look-around.
    const s = d.input.state;
    let gx = 0;
    let gy = 0;
    const look = this.flightLook(d);
    if (d.input.gaze) {
      gx = d.input.gaze.x;
      gy = d.input.gaze.y;
    } else if (look) {
      // A message in the air: the sender watches it go, the receiver watches it come.
      gx = ((look[0] as number) - d.cx) / 120;
      gy = ((look[1] as number) - d.cy) / 120;
    } else if (s === "failed") gy = 0.7;
    else if (this.pointer.on && Math.hypot(this.pointer.x - d.cx, this.pointer.y - d.cy) < 280) {
      gx = (this.pointer.x - d.cx) / 140;
      gy = (this.pointer.y - d.cy) / 140;
    } else if (s === "working") gy = this.projector ? -0.9 : 0;
    else if (s === "queued") {
      gx = -0.3;
      gy = -0.8;
    } else if (s === "needs-you") gy = 0.2;
    const gl = Math.hypot(gx, gy);
    if (gl > 1) {
      gx /= gl;
      gy /= gl;
    }
    const sway = reduced || s === "failed" ? 0 : 0.16 * Math.sin(this.time * 0.55 + f32(d.ph, 0));
    const kH = reduced ? 1 : 1 - Math.exp(-dt * 7);
    d.yaw += (gx * 0.55 + sway - d.yaw) * kH;
    d.pitch += (-gy * 0.38 - d.pitch) * kH;

    d.hover += ((d.hoverOn ? 1 : 0) - d.hover) * (reduced ? 1 : 1 - Math.exp(-dt * 12));
    if (!reduced) {
      d.blinkAt -= dt;
      d.blinkT += dt;
      if (d.blinkAt <= 0) {
        d.blinkT = 0;
        d.blinkAt = 2.4 + d.rng() * 4.2;
      }
    }

    // Message flights: when a plane lands the receiver bobs; the flight ends once its trail has faded.
    for (const fl of d.flights) {
      const before = fl.t;
      fl.t += dt;
      if (before < FLIGHT_S && fl.t >= FLIGHT_S) {
        const to = this.dots.get(fl.to);
        if (to) to.pokeT = Math.min(to.pokeT, 0.12);
      }
    }
    while (d.flights.length > 0 && (d.flights[0]?.t ?? 0) > FLIGHT_END) d.flights.shift();

    this.prepare(d, false);
    const out = this.out;
    const sub = reduced ? 1 : Math.max(1, Math.ceil(dt / (1 / 60)));
    const h = dt / sub;
    const soft = s === "failed" ? 0.45 : 1;
    for (let i = 0; i < d.n; i++) {
      this.target(d, i, out);
      const tx = out[0] as number;
      const ty = out[1] as number;
      const kd = d.kind[i];
      if (reduced || kd === SHADOW || kd === COURIER) {
        d.px[i] = tx;
        d.py[i] = ty;
        d.vx[i] = 0;
        d.vy[i] = 0;
        continue;
      }
      const ramp = clamp((d.morphT - f32(d.delay, i)) / 0.14, 0, 1);
      const k = f32(d.k, i) * (kd === EYE ? 1 : soft);
      const kr = k * ramp;
      const c = 2 * ZETA * Math.sqrt(k);
      let x = f32(d.px, i);
      let y = f32(d.py, i);
      let vx = f32(d.vx, i);
      let vy = f32(d.vy, i);
      for (let j = 0; j < sub; j++) {
        vx += (kr * (tx - x) - c * vx) * h;
        vy += (kr * (ty - y) - c * vy) * h;
        x += vx * h;
        y += vy * h;
      }
      d.px[i] = x;
      d.py[i] = y;
      d.vx[i] = vx;
      d.vy[i] = vy;
    }
  }

  /** Per-Dot frame values: breathing, hop, click bounce, sleep slump, travel stretch, head turn, eyes. */
  private prepare(d: DotRt, still: boolean): void {
    const f = this.fr;
    const quiet = still || this.reduced;
    const t = this.time;
    const s = d.input.state;
    let breath = 1;
    let hop = 0;
    if (!quiet) {
      const period = s === "working" ? 1.1 : s === "sleeping" || s === "done" ? 4.2 : 3.2;
      breath =
        1 +
        (s === "sleeping" ? 0.035 : 0.022) * Math.sin((t / period) * Math.PI * 2 + f32(d.ph, 1));
      if (s === "needs-you") {
        const p = (t / 1.6) % 1;
        hop = p < 0.2 ? ease(p / 0.2) : p < 0.4 ? 1 - ease((p - 0.2) / 0.2) : 0;
      }
      // Done: two happy hops.
      if (s === "done" && d.stateT < 1.1)
        hop = 0.8 * Math.abs(Math.sin((d.stateT / 0.55) * Math.PI));
    }
    const bounce = quiet ? 0 : 0.2 * Math.exp(-d.pokeT * 6) * Math.sin(d.pokeT * 15);
    const sleepy = s === "sleeping" || (s === "done" && d.stateT > HAPPY_S && !d.home);
    const slump = sleepy ? 1 : 0;
    // Failed: deflated, squashed and sunk. Going home: shrinking into the Director.
    const fk = s === "failed" ? 1 : 0;
    const shrink = d.home ? 0.3 + 0.7 * d.absorbK : 1;
    f.quiet = quiet;
    f.t = t;
    f.R = d.R;
    f.sx =
      breath * (1 + bounce) * (1 + 0.06 * d.hover) * (1 + 0.06 * slump) * (1 + 0.12 * fk) * shrink;
    f.sy =
      breath * (1 - bounce) * (1 + 0.06 * d.hover) * (1 - 0.12 * slump) * (1 - 0.22 * fk) * shrink;
    f.cx = d.cx;
    f.cy = d.cy - hop * 0.38 * d.R + slump * 0.12 * d.R + fk * 0.24 * d.R;
    const speed = Math.hypot(d.cvx, d.cvy);
    f.stretch = quiet ? 0 : Math.min(0.45, speed / (d.R * 26));
    f.ux = speed > 1e-3 ? d.cvx / speed : 0;
    f.uy = speed > 1e-3 ? d.cvy / speed : 0;
    f.noise = quiet ? 0 : 0.035;
    f.cyaw = Math.cos(d.yaw);
    f.syaw = Math.sin(d.yaw);
    f.cp = Math.cos(d.pitch);
    f.sp = Math.sin(d.pitch);
    let open = 1;
    if (sleepy && !f.eyeHappy) open = 0.1;
    else if (s === "working") open = 0.78;
    else if (s === "needs-you") open = 1.15;
    if (!quiet && d.blinkT < 0.16) open *= 1 - 0.9 * Math.sin((d.blinkT / 0.16) * Math.PI);
    f.eyeOpen = open;
    f.eyeWide = 1 + 0.22 * d.hover;
    f.eyesHidden = !!d.glyph && !this.projector;
    f.eyeHappy = (s === "done" && !sleepy) || t < d.happyUntil;
    const zf = Math.sqrt(1 - EYE_AT.dx * EYE_AT.dx - EYE_AT.y * EYE_AT.y);
    for (let e = 0; e < 2; e++) {
      const x = (e === 0 ? -1 : 1) * EYE_AT.dx;
      const z1 = -x * f.syaw + zf * f.cyaw;
      d.eyeC[e * 2] = x * f.cyaw + zf * f.syaw;
      d.eyeC[e * 2 + 1] = EYE_AT.y * f.cp - z1 * f.sp;
    }
  }

  /** Unit point on the head → world px, through the head turn and the travel stretch. Writes `out` and z. */
  private place(
    d: DotRt,
    i: number,
    lx: number,
    ly: number,
    lz: number,
    turn: boolean,
    lagS: number,
    out: Float32Array,
  ): void {
    const f = this.fr;
    let x = lx;
    let y = ly;
    let z = lz;
    if (turn) {
      const x1 = x * f.cyaw + z * f.syaw;
      const z1 = -x * f.syaw + z * f.cyaw;
      const y2 = y * f.cp - z1 * f.sp;
      z = y * f.sp + z1 * f.cp;
      x = x1;
      y = y2;
    }
    d.lx[i] = x;
    d.ly[i] = y;
    x *= f.sx;
    y *= f.sy;
    if (f.stretch > 0) {
      // The trailing side stretches back (a comet); the leading side a little forward; thinner across.
      const along = x * f.ux + y * f.uy;
      const k = along * f.stretch * (along > 0 ? 0.35 : 1.5);
      const thin = 1 / Math.sqrt(1 + f.stretch) - 1;
      const across = -x * f.uy + y * f.ux;
      x += f.ux * k - f.uy * across * thin;
      y += f.uy * k + f.ux * across * thin;
    }
    d.pz[i] = z;
    const ph = f32(d.ph, i);
    // Eyes hold still (crisp); everything else drifts a little.
    const nz = d.kind[i] === EYE ? 0 : f.noise * f.R;
    out[0] = f.cx + x * f.R - d.cvx * lagS + (nz ? Math.sin(f.t * 1.3 + ph) * nz : 0);
    out[1] = f.cy + y * f.R - d.cvy * lagS + (nz ? Math.cos(f.t * 1.7 + ph * 1.3) * nz : 0);
  }

  /** The target (px) of particle `i` this frame. Needs `prepare(d)` first. Writes `out` (and z into `pz`). */
  private target(d: DotRt, i: number, out: Float32Array): void {
    const f = this.fr;
    const R = f.R;
    const t = f.t;
    const s = d.input.state;
    const kd = d.kind[i];
    const slot = d.slot[i] ?? 0;
    d.pz[i] = 0;

    if (s === "retiring" && !f.quiet && kd !== SHADOW) {
      const p = ease(clamp((d.stateT - f32(d.delay, i)) / 0.9, 0, 1));
      out[0] = f32(d.px, i) * (1 - p) + (d.cx + f32(d.aside, i * 2) * R) * p;
      out[1] = f32(d.py, i) * (1 - p) + (d.cy + f32(d.aside, i * 2 + 1) * R) * p;
      return;
    }

    switch (kd) {
      case SHADOW:
        out[0] = d.cx;
        out[1] = d.cy + R * 1.18;
        return;
      case BODY:
      case TRAIT:
      case ORBIT: {
        const g = d.glyph;
        if (d.inGlyph[i] && g && d.glyphId) {
          const pl = d.glyphPlace;
          if (d.animOn && !f.quiet)
            moveGlyphPoint(
              d.glyphId,
              g.part[slot] ?? 0,
              f32(g.x, slot),
              f32(g.y, slot),
              t - d.animT0,
              out,
            );
          else {
            out[0] = f32(g.x, slot);
            out[1] = f32(g.y, slot);
            out[2] = 1;
          }
          d.gv[i] = out[2] as number;
          const ph = f32(d.ph, i);
          d.pz[i] = f32(g.z, slot);
          const wob = f.noise ? 0.02 * R : 0;
          out[0] =
            f.cx + ((out[0] as number) * pl.scale + pl.ox) * R + Math.sin(t * 2.1 + ph) * wob;
          out[1] =
            d.cy + ((out[1] as number) * pl.scale + pl.oy) * R + Math.cos(t * 2.3 + ph) * wob;
          return;
        }
        if (s === "failed" && i % 9 === 0) {
          // Crumbs that fell off, lying on the floor.
          out[0] = d.cx + f32(d.aside, i * 2) * R * 1.1;
          out[1] = d.cy + (1.02 + 0.08 * f32(d.aside, i * 2 + 1)) * R;
          d.pz[i] = f32(d.shade, i) - 1;
          return;
        }
        if (kd === TRAIT && d.traitPts) {
          const tp = d.traitPts;
          const wob = f.noise ? Math.sin(t * 3 + slot * 0.4) * 0.03 : 0;
          this.place(
            d,
            i,
            f32(tp.x, slot) + wob,
            f32(tp.y, slot),
            f32(tp.z, slot),
            true,
            f32(d.lag, i) * 1.6,
            out,
          );
          return;
        }
        if (kd === ORBIT) {
          // A copy's tilted ring round its middle; a lead's red satellites.
          const lead = d.input.lead ? 3 : 0;
          const isLead = slot >= d.nOrbit - lead;
          const m = isLead ? lead : d.nOrbit - lead;
          const idx = isLead ? slot - (d.nOrbit - lead) : slot;
          const a = (idx / Math.max(1, m)) * Math.PI * 2 + (f.quiet ? 0 : t * (isLead ? 1.6 : 0.7));
          const rx = isLead ? 1.32 : 1.55;
          const ry = isLead ? 0.3 : 0.34;
          const oy = isLead ? -0.15 : 0.1;
          this.place(
            d,
            i,
            Math.cos(a) * rx,
            oy + Math.sin(a) * ry,
            0,
            false,
            f32(d.lag, i) * 2,
            out,
          );
          d.pz[i] = Math.sin(a);
          return;
        }
        const b = d.reduced ?? d.body;
        const bs = slot < b.n ? slot : slot % b.n;
        this.place(d, i, f32(b.x, bs), f32(b.y, bs), f32(b.z, bs), true, f32(d.lag, i), out);
        return;
      }
      case EYE: {
        const e = d.eyes;
        const side = (e.part[slot] ?? 1) === 1 ? -1 : 1;
        let ex = f32(e.x, slot) * f.eyeWide;
        let ey = f32(e.y, slot) * f.eyeOpen * f.eyeWide;
        if (s === "failed" || f.eyeHappy) {
          // Failed: X X (each eye's points split over its two diagonals). Happy: ^ ^ (an upward arc).
          const per = e.n / 2;
          const k = slot % per;
          if (s === "failed") {
            const half = Math.ceil(per / 2);
            const first = k < half;
            const kk = first ? k : k - half;
            const u = (kk / Math.max(1, (first ? half : per - half) - 1)) * 2 - 1;
            ex = u * 0.15;
            ey = u * 0.15 * (first ? 1 : -1);
          } else {
            const u = (k / Math.max(1, per - 1)) * 2 - 1;
            ex = u * 0.15;
            ey = 0.05 - 0.13 * (1 - u * u);
          }
        } else if (f.eyeOpen < 0.3) ey += 0.03 - Math.abs(ex) * 0.9; // closed: a sleepy arc
        if (f.eyesHidden) {
          ex *= 0.2;
          ey *= 0.2;
        }
        const gaze = d.input.gaze;
        const gox = gaze ? gaze.x * 0.05 : d.yaw * 0.05;
        const goy = gaze ? gaze.y * 0.05 : -d.pitch * 0.05;
        const zf = Math.sqrt(1 - EYE_AT.dx * EYE_AT.dx - EYE_AT.y * EYE_AT.y);
        const k = f.eyesHidden ? 0.2 : 1;
        this.place(
          d,
          i,
          (side * EYE_AT.dx + gox) * k + ex,
          (EYE_AT.y + goy) * k + ey,
          zf,
          true,
          0.01,
          out,
        );
        d.pz[i] = f.eyesHidden ? -1 : 1.2;
        return;
      }
      case COURIER: {
        const fl = d.flights[Math.floor(slot / COURIERS_PER_FLIGHT)];
        const to = fl ? this.dots.get(fl.to) : undefined;
        d.gv[i] = 0;
        if (!fl || !to) {
          out[0] = d.cx;
          out[1] = d.cy;
          return;
        }
        const k = slot % COURIERS_PER_FLIGHT;
        const p = clamp(fl.t / FLIGHT_S, 0, 1);
        if (k < PLANE) {
          if (fl.t < FLIGHT_S) {
            // The paper plane, turned along its path, banking a little.
            const tan = this.flightPoint(d, to, fl, easeInOut(p), out);
            const pt = PLANE_PTS[k] ?? [0, 0];
            const bank = 1 + 0.25 * Math.sin(t * 14);
            const sz = R * 0.62;
            const lx = pt[0] * sz;
            const ly = pt[1] * sz * bank;
            const c = Math.cos(tan);
            const sn = Math.sin(tan);
            out[0] = (out[0] as number) + lx * c - ly * sn;
            out[1] = (out[1] as number) + lx * sn + ly * c;
            d.gv[i] = fl.t > 0 ? 1 : 0;
          } else {
            // Landed: it bursts into a ring round the receiver's head and fades.
            const q = clamp((fl.t - FLIGHT_S) / LAND_S, 0, 1);
            const a = (k / PLANE) * Math.PI * 2 + q * 1.2;
            const rad = (0.55 + 1.25 * ease(q)) * to.R;
            out[0] = to.cx + Math.cos(a) * rad;
            out[1] = to.cy - 0.1 * to.R + Math.sin(a) * rad * 0.8;
            d.gv[i] = 1 - q;
          }
          return;
        }
        // The dotted trail: dots drop where the plane passed and fade from the start.
        const j = k - PLANE;
        const u = (j + 1) / (TRAIL + 1);
        this.flightPoint(d, to, fl, easeInOut(u), out);
        d.gv[i] = p >= u ? clamp(1 - (fl.t - u * FLIGHT_S) / 0.55, 0, 1) : 0;
        return;
      }
    }
  }

  /** A point on a message's arc at eased progress `e` (into `out`); returns the path's heading (radians). */
  private flightPoint(d: DotRt, to: DotRt, fl: Flight, e: number, out: Float32Array): number {
    const ax = d.cx;
    const ay = d.cy - d.R * 0.6;
    const bx = to.cx;
    const by = to.cy - to.R * 0.5;
    const mx = (ax + bx) / 2 + (by - ay) * 0.25 * fl.bend;
    const my = (ay + by) / 2 - Math.abs(bx - ax) * 0.28 - d.R;
    const q = 1 - e;
    out[0] = q * q * ax + 2 * q * e * mx + e * e * bx;
    out[1] = q * q * ay + 2 * q * e * my + e * e * by;
    return Math.atan2(2 * q * (my - ay) + 2 * e * (by - my), 2 * q * (mx - ax) + 2 * e * (bx - mx));
  }

  /** Where `d` looks because of a message: its own plane just tossed, or one flying in to it. */
  private flightLook(d: DotRt): Float32Array | null {
    const out = this.look;
    for (const fl of d.flights)
      if (fl.t < 0.3) {
        const to = this.dots.get(fl.to);
        if (to) {
          out[0] = to.cx;
          out[1] = to.cy;
          return out;
        }
      }
    for (const o of this.dots.values()) {
      if (o === d) continue;
      for (const fl of o.flights)
        if (fl.to === d.input.id && fl.t < FLIGHT_S) {
          this.flightPoint(o, d, fl, easeInOut(clamp(fl.t / FLIGHT_S, 0, 1)), out);
          return out;
        }
    }
    return null;
  }

  /** Copy every Dot into the output arrays, in draw order. */
  private write(): void {
    let total = 0;
    for (const id of this.order) total += this.dots.get(id)?.n ?? 0;
    if (total > this.alpha.length) {
      const cap = Math.ceil(total * 1.25);
      this.pos = new Float32Array(cap * 3);
      this.color = new Float32Array(cap * 3);
      this.size = new Float32Array(cap);
      this.alpha = new Float32Array(cap);
      this.grain = new Float32Array(cap);
      this.version++;
    }
    const dark = this.dark;
    const st = this.style;
    const pick = (c: { light: string; dark: string }) => hexRgb(dark ? c.dark : c.light);
    const eye = pick(SIGNAL_COLOURS.eye);
    const needs = pick(SIGNAL_COLOURS.needsYou);
    const go = pick(SIGNAL_COLOURS.go);
    const danger = pick(SIGNAL_COLOURS.danger);
    const thread = pick(SIGNAL_COLOURS.thread);
    let o = 0;
    for (const id of this.order) {
      const d = this.dots.get(id);
      if (!d) continue;
      const s = d.input.state;
      const failed = s === "failed";
      const lift = 1 + 0.18 * d.hover;
      const sizeK = Math.sqrt(d.R / st.radius);
      const fade =
        s === "retiring" && !this.reduced ? 1 - clamp((d.stateT - 0.35) / 0.85, 0, 1) : 1;
      const appear = s === "hatching" && !this.reduced ? clamp(d.stateT / 0.35, 0, 1) : 1;
      const lead = d.input.lead ? 3 : 0;
      const eyesShown = !(d.glyph && !this.projector);
      // Going home: the Dot fades as it merges into the Director.
      const merge = d.absorbed ? 0 : d.home ? Math.min(1, d.absorbK * 1.6) : 1;
      for (let i = 0; i < d.n; i++, o++) {
        const kd = d.kind[i];
        const z = f32(d.pz, i);
        let [r, g, b] = d.rgb;
        let a = 1;
        let size = st.size * f32(d.sz, i) * sizeK;
        let grain = d.grain;
        let bright = f32(d.shade, i);
        if (kd === SHADOW) {
          size = d.R * 2.7;
          grain = 5;
          a = dark ? 0.45 : 0.2;
          if (!dark) [r, g, b] = [0.11, 0.13, 0.19];
          bright = 1;
        } else if (kd === EYE) {
          [r, g, b] = eye;
          bright = 1 + 0.1 * d.hover;
          grain = 0;
          size *= 1.12;
          a = z < 0 ? 0 : 1;
        } else if (kd === COURIER) {
          const trail = (d.slot[i] ?? 0) % COURIERS_PER_FLIGHT >= PLANE;
          size *= trail ? 0.85 : 1.2;
          grain = 0;
          a = f32(d.gv, i);
          bright = trail ? 1 : 1.2;
        } else {
          const depth = clamp((z + 1) / 2, 0, 1);
          size *= 0.72 + 0.42 * depth;
          bright *= (0.72 + 0.4 * depth) * lift;
          a = 0.5 + 0.5 * depth;
          if (kd === BODY && z > 0.1 && eyesShown && !d.inGlyph[i]) {
            // Clear the eye sockets so the eyes read crisply against the swarm.
            const lx = f32(d.lx, i);
            const ly = f32(d.ly, i);
            const ax = lx - f32(d.eyeC, 0);
            const ay = (ly - f32(d.eyeC, 1)) * 0.85;
            const bx = lx - f32(d.eyeC, 2);
            const by = (ly - f32(d.eyeC, 3)) * 0.85;
            const m2 = Math.min(ax * ax + ay * ay, bx * bx + by * by);
            if (m2 < 0.09) a *= clamp((Math.sqrt(m2) - 0.2) / 0.1, 0.06, 1);
          }
          if (d.inGlyph[i]) {
            size *= 1.05;
            bright = 1.08 * lift;
            a = f32(d.gv, i);
            if (d.glyphTone === "needs") [r, g, b] = needs;
            else if (d.glyphTone === "go") [r, g, b] = go;
            else if (dark) {
              r += (1 - r) * 0.2;
              g += (1 - g) * 0.2;
              b += (1 - b) * 0.2;
            }
          }
          if (kd === ORBIT && lead && (d.slot[i] ?? 0) >= d.nOrbit - lead) {
            [r, g, b] = thread;
            grain = 0;
            size *= 1.7;
            bright = 1;
            a = 0.55 + 0.45 * clamp((z + 1) / 2, 0, 1);
          }
          if (failed) {
            bright *= 0.55;
            if (i % 13 === 0 && !this.reduced) {
              [r, g, b] = danger;
              a = Math.sin(this.time * 23 + f32(d.ph, i) * 7) > 0.3 ? 1 : 0.15;
              bright = 1.1;
            }
          }
        }
        this.pos[o * 3] = f32(d.px, i);
        this.pos[o * 3 + 1] = f32(d.py, i);
        this.pos[o * 3 + 2] = z;
        this.color[o * 3] = Math.min(1, r * bright);
        this.color[o * 3 + 1] = Math.min(1, g * bright);
        this.color[o * 3 + 2] = Math.min(1, b * bright);
        this.size[o] = size;
        this.alpha[o] = a * fade * appear * merge;
        this.grain[o] = grain;
      }
    }
    this.count = o;
  }
}
