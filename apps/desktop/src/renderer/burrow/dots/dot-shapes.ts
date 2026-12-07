/* Target shapes for Dot swarms. Pure and deterministic (seeded): no DOM, no three.js, unit-tested in Node.

   Units: 1 = the Dot's body radius R. y points down (screen space). A shape is a set of target points the particles
   fly to; `part` tags points that a glyph's motion moves on their own (a hammer head, a clock hand, a typed line).

   - bodyShape: a 3D sphere (surface-heavy, so the projected disc has a soft rim) that the swarm rotates for depth.
   - eyeShape: two small discs, left then right, each centred on its own origin.
   - glyphShape: a role symbol drawn as strokes and fills (a drone-show picture), in a box of about −1..1.
   - moveGlyphPoint: a glyph's animation, applied per point each frame. */

export type Shape = {
  n: number;
  x: Float32Array;
  y: Float32Array;
  z: Float32Array;
  /** 0 = static; 1..3 = a moving part of a glyph, or the eye side (1 left, 2 right). */
  part: Uint8Array;
};

export const GLYPHS = [
  "code",
  "wave",
  "hammer",
  "brush",
  "magnifier",
  "gamepad",
  "book",
  "layout",
  "lines",
  "crown",
  "star",
  "question",
  "check",
  "clock",
  "z",
  "ellipsis",
  "window",
] as const;
export type GlyphId = (typeof GLYPHS)[number];

type P = readonly [number, number];
type Stroke = { kind: "stroke"; pts: P[]; part: number; w: number };
type Fill = {
  kind: "disc" | "rect";
  x: number;
  y: number;
  a: number;
  b: number;
  part: number;
};
/** A row of exactly `count` evenly spaced dots (typed text): allocated before the weighted pieces. */
type Row = { kind: "row"; x: number; y: number; step: number; count: number; part: number };
type Piece = Stroke | Fill | Row;

/** Deterministic random (mulberry32) from a string seed. */
export function seeded(seed: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  let s = h >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function empty(n: number): Shape {
  return {
    n,
    x: new Float32Array(n),
    y: new Float32Array(n),
    z: new Float32Array(n),
    part: new Uint8Array(n),
  };
}

/* ---------- body and eyes ---------- */

const GOLDEN = Math.PI * (3 - Math.sqrt(5));

/** A sphere of radius 1: 72% on the surface (Fibonacci spiral), 28% inside, so the projected disc reads as a ball. */
export function bodyShape(n: number, seed: string): Shape {
  const s = empty(n);
  const r = seeded(`body:${seed}`);
  const surface = Math.round(n * 0.72);
  for (let i = 0; i < n; i++) {
    let x: number;
    let y: number;
    let z: number;
    if (i < surface) {
      const yy = 1 - ((i + 0.5) / surface) * 2;
      const rad = Math.sqrt(1 - yy * yy);
      const th = GOLDEN * i;
      x = Math.cos(th) * rad;
      y = yy;
      z = Math.sin(th) * rad;
    } else {
      // Uniform in the ball's volume, a little short of the surface.
      const u = r() * 2 - 1;
      const th = r() * Math.PI * 2;
      const rr = 0.92 * Math.cbrt(r());
      const q = Math.sqrt(1 - u * u);
      x = Math.cos(th) * q * rr;
      y = u * rr;
      z = Math.sin(th) * q * rr;
    }
    const j = 1 + (r() - 0.5) * 0.04;
    s.x[i] = x * j;
    s.y[i] = y * j;
    s.z[i] = z * j;
  }
  return s;
}

/** Two eyes, `perEye` points each, as filled ellipses (rx 0.15, ry 0.19) around their own centres. */
export function eyeShape(perEye: number, seed: string): Shape {
  const n = perEye * 2;
  const s = empty(n);
  const r = seeded(`eyes:${seed}`);
  for (let i = 0; i < n; i++) {
    const k = i % perEye;
    // Sunflower fill: even, no clumps, the centre always covered.
    const rad = Math.sqrt((k + 0.5) / perEye);
    const th = k * GOLDEN + r() * 0.2;
    s.x[i] = Math.cos(th) * rad * 0.15;
    s.y[i] = Math.sin(th) * rad * 0.19;
    s.part[i] = i < perEye ? 1 : 2;
  }
  return s;
}

/** Eye centres on the face before the head turns (x, y; z follows from the sphere). */
export const EYE_AT = { dx: 0.36, y: -0.1 } as const;

/* ---------- glyph pieces ---------- */

const st = (pts: P[], part = 0, w = 0.05): Stroke => ({ kind: "stroke", pts, part, w });
const disc = (x: number, y: number, rx: number, ry = rx, part = 0): Fill => ({
  kind: "disc",
  x,
  y,
  a: rx,
  b: ry,
  part,
});
const rect = (x: number, y: number, w: number, h: number, part = 0): Fill => ({
  kind: "rect",
  x,
  y,
  a: w,
  b: h,
  part,
});
const row = (x: number, y: number, step: number, count: number, part: number): Row => ({
  kind: "row",
  x,
  y,
  step,
  count,
  part,
});
/** The coder's window: dotted rows typed in a loop (characters per row, like "........." / "....."). */
const WINDOW_ROWS = [9, 5, 15, 8] as const;
const WIN_X0 = -0.8;
const WIN_Y0 = -0.24;
const WIN_DY = 0.22;
const WIN_STEP = 0.11;
const TYPE_RATE = 14; // characters per second
const LINE_PAUSE = 0.14;
const TYPED_HOLD = 0.9;
const CLEARED = 0.35;
/** When each row starts typing within a cycle; the last entry is when typing ends. */
const LINE_START: number[] = [0];
for (const n of WINDOW_ROWS) LINE_START.push((LINE_START.at(-1) ?? 0) + n / TYPE_RATE + LINE_PAUSE);
const TYPE_CYCLE = (LINE_START[WINDOW_ROWS.length] ?? 0) + TYPED_HOLD + CLEARED;

/** A sound-wave polyline, louder in the middle (matches the "wave" motion at t = 0). */
function sine(x0: number, x1: number, amp: number, phase: number): P[] {
  return Array.from({ length: 33 }, (_, i) => {
    const x = x0 + ((x1 - x0) * i) / 32;
    return [x, amp * (1 - x ** 4) * Math.sin(x * 8 + phase)] as const;
  });
}

function arc(cx: number, cy: number, rx: number, ry: number, a0: number, a1: number, steps = 16) {
  const pts: P[] = [];
  for (let i = 0; i <= steps; i++) {
    const a = a0 + ((a1 - a0) * i) / steps;
    pts.push([cx + Math.cos(a) * rx, cy + Math.sin(a) * ry]);
  }
  return pts;
}
const TAU = Math.PI * 2;

function roundedRect(x0: number, y0: number, x1: number, y1: number, r: number): P[] {
  return [
    ...arc(x0 + r, y0 + r, r, r, Math.PI, Math.PI * 1.5, 5),
    ...arc(x1 - r, y0 + r, r, r, Math.PI * 1.5, TAU, 5),
    ...arc(x1 - r, y1 - r, r, r, 0, Math.PI / 2, 5),
    ...arc(x0 + r, y1 - r, r, r, Math.PI / 2, Math.PI, 5),
    [x0, y0 + r],
  ];
}

function starPts(cx: number, cy: number, ro: number, ri: number): P[] {
  const pts: P[] = [];
  for (let i = 0; i <= 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const rr = i % 2 === 0 ? ro : ri;
    pts.push([cx + Math.cos(a) * rr, cy + Math.sin(a) * rr]);
  }
  return pts;
}

const PIECES: Record<GlyphId, Piece[]> = {
  code: [
    st(
      [
        [-0.38, -0.55],
        [-0.95, 0],
        [-0.38, 0.55],
      ],
      1,
    ),
    st(
      [
        [0.18, -0.72],
        [-0.18, 0.72],
      ],
      0,
    ),
    st(
      [
        [0.38, -0.55],
        [0.95, 0],
        [0.38, 0.55],
      ],
      2,
    ),
  ],
  // At rest: a frozen wave (the still icon). Working, the motion rolls it along x.
  wave: [st(sine(-1, 1, 0.48, 0), 1, 0.03), st(sine(-0.8, 0.8, 0.2, 1.1), 2, 0.03)],
  hammer: [
    rect(-0.55, -0.82, 1.1, 0.38, 1),
    st(
      [
        [0, -0.44],
        [0, 0.88],
      ],
      1,
      0.07,
    ),
  ],
  brush: [
    st(
      [
        [0.55, -0.85],
        [0.12, -0.25],
      ],
      1,
      0.06,
    ),
    disc(0.02, -0.08, 0.16, 0.2, 1),
    st(
      [
        [-0.04, 0.02],
        [-0.22, 0.3],
      ],
      1,
      0.08,
    ),
    st(
      [
        [-0.95, 0.78],
        [-0.5, 0.62],
        [0, 0.78],
        [0.5, 0.62],
        [0.95, 0.74],
      ],
      2,
      0.06,
    ),
  ],
  magnifier: [
    st(arc(-0.15, -0.2, 0.52, 0.52, 0, TAU, 24), 0),
    st(
      [
        [0.22, 0.17],
        [0.78, 0.74],
      ],
      0,
      0.08,
    ),
    st(arc(-0.15, -0.2, 0.3, 0.3, Math.PI * 1.1, Math.PI * 1.45, 4), 1, 0.03),
  ],
  gamepad: [
    st(
      [
        ...arc(-0.55, 0.05, 0.42, 0.45, Math.PI * 0.5, Math.PI * 1.5, 10),
        ...arc(0.55, 0.05, 0.42, 0.45, Math.PI * 1.5, Math.PI * 2.5, 10),
        [-0.55, 0.5],
      ],
      0,
    ),
    st(
      [
        [-0.75, 0.02],
        [-0.35, 0.02],
      ],
      0,
    ),
    st(
      [
        [-0.55, -0.18],
        [-0.55, 0.22],
      ],
      0,
    ),
    disc(0.48, -0.06, 0.09, 0.09, 1),
    disc(0.72, 0.16, 0.09, 0.09, 2),
  ],
  book: [
    st(
      [
        [0, -0.45],
        [-0.45, -0.6],
        [-0.95, -0.5],
        [-0.95, 0.55],
        [-0.45, 0.45],
        [0, 0.6],
      ],
      0,
    ),
    st(
      [
        [0, -0.45],
        [0.45, -0.6],
        [0.95, -0.5],
        [0.95, 0.55],
        [0.45, 0.45],
        [0, 0.6],
      ],
      0,
    ),
    st(
      [
        [0, -0.45],
        [0.4, -0.55],
        [0.82, -0.45],
        [0.82, 0.48],
        [0.4, 0.4],
        [0, 0.5],
      ],
      1,
      0.03,
    ),
  ],
  layout: [
    st(roundedRect(-0.95, -0.7, 0.95, 0.7, 0.1), 0),
    st(
      [
        [-0.95, -0.32],
        [0.95, -0.32],
      ],
      0,
      0.03,
    ),
    st(
      [
        [-0.3, -0.32],
        [-0.3, 0.7],
      ],
      0,
      0.03,
    ),
    rect(-0.05, -0.12, 0.35, 0.3, 1),
  ],
  lines: [
    st(
      [
        [-0.95, -0.5],
        [0.95, -0.5],
      ],
      1,
      0.05,
    ),
    st(
      [
        [-0.95, 0],
        [0.65, 0],
      ],
      2,
      0.05,
    ),
    st(
      [
        [-0.95, 0.5],
        [0.25, 0.5],
      ],
      3,
      0.05,
    ),
  ],
  window: [
    st(roundedRect(-1, -0.74, 1, 0.74, 0.12), 0, 0.015),
    st(
      [
        [-1, -0.44],
        [1, -0.44],
      ],
      0,
      0.01,
    ),
    disc(-0.83, -0.59, 0.055, 0.055, 0),
    disc(-0.68, -0.59, 0.055, 0.055, 0),
    disc(-0.53, -0.59, 0.055, 0.055, 0),
    ...WINDOW_ROWS.map((n, i) => row(WIN_X0, WIN_Y0 + i * WIN_DY, WIN_STEP, n, i + 1)),
    st(
      [
        [0, -0.08],
        [0, 0.08],
      ],
      WINDOW_ROWS.length + 1,
      0,
    ),
  ],
  // Three jewelled points on a band. Unrolled flat it is the still icon; working, it wraps into a ring (the points
  // a third of the way round from each other) and turns.
  crown: [
    rect(-0.95, 0.18, 1.9, 0.26, 0),
    st(
      [
        [-0.95, 0.18],
        [-0.95, 0],
        [-0.633, -0.6],
        [-0.317, 0],
        [0, -0.76],
        [0.317, 0],
        [0.633, -0.6],
        [0.95, 0],
        [0.95, 0.18],
      ],
      1,
      0.055,
    ),
    disc(0, -0.87, 0.11, 0.11, 2),
    disc(-0.633, -0.7, 0.085, 0.085, 2),
    disc(0.633, -0.7, 0.085, 0.085, 2),
  ],
  star: [st(starPts(0, 0.04, 0.95, 0.4), 1)],
  question: [
    st(
      [...arc(0, -0.38, 0.46, 0.42, Math.PI * 1.05, Math.PI * 2.35, 14), [0, 0.12], [0, 0.32]],
      0,
      0.06,
    ),
    disc(0, 0.72, 0.13, 0.13, 0),
  ],
  check: [
    st(
      [
        [-0.75, 0.02],
        [-0.22, 0.55],
        [0.8, -0.6],
      ],
      0,
      0.07,
    ),
  ],
  clock: [
    st(arc(0, 0, 0.78, 0.78, 0, TAU, 28), 0),
    st(
      [
        [0, 0],
        [0, -0.58],
      ],
      1,
      0.04,
    ),
    st(
      [
        [0, 0],
        [0.32, 0.12],
      ],
      0,
      0.04,
    ),
  ],
  z: [
    st(
      [
        [-0.42, -0.42],
        [0.42, -0.42],
        [-0.42, 0.42],
        [0.42, 0.42],
      ],
      0,
      0.05,
    ),
  ],
  ellipsis: [disc(-0.6, 0, 0.17, 0.17, 1), disc(0, 0, 0.17, 0.17, 2), disc(0.6, 0, 0.17, 0.17, 3)],
};

/* ---------- sampling ---------- */

function strokeLength(s: Stroke): number {
  let len = 0;
  for (let i = 1; i < s.pts.length; i++) {
    const a = s.pts[i - 1] as P;
    const b = s.pts[i] as P;
    len += Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  return len;
}
/** A fill's "weight" for sharing points: area mapped to an equivalent stroke length at the default width. */
function weight(p: Piece): number {
  if (p.kind === "row") return 0;
  if (p.kind === "stroke") return strokeLength(p) * (0.6 + p.w * 8);
  const area = p.kind === "disc" ? Math.PI * p.a * p.b : p.a * p.b;
  return area / 0.08;
}

function pointOnStroke(s: Stroke, t: number): [number, number, number, number] {
  const total = strokeLength(s);
  let d = t * total;
  for (let i = 1; i < s.pts.length; i++) {
    const a = s.pts[i - 1] as P;
    const b = s.pts[i] as P;
    const seg = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (d <= seg || i === s.pts.length - 1) {
      const k = seg > 0 ? Math.min(1, d / seg) : 0;
      // Point, then the unit normal (for stroke thickness).
      const nx = seg > 0 ? -(b[1] - a[1]) / seg : 0;
      const ny = seg > 0 ? (b[0] - a[0]) / seg : 1;
      return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, nx, ny];
    }
    d -= seg;
  }
  const last = s.pts[s.pts.length - 1] as P;
  return [last[0], last[1], 0, 1];
}

/** A role symbol sampled into `n` points (strokes evenly spaced, fills sunflower-packed), with a little jitter. */
export function glyphShape(id: GlyphId, n: number, seed: string): Shape {
  const pieces = PIECES[id];
  const s = empty(n);
  const r = seeded(`glyph:${id}:${seed}`);
  const weights = pieces.map(weight);
  const total = weights.reduce((a, b) => a + b, 0);
  // Rows get exactly their dots first (when they fit); the rest is split by weight, largest remainder first, so the
  // counts add up to exactly n.
  const fixed = pieces.reduce((a, p) => a + (p.kind === "row" ? p.count : 0), 0);
  const rows = fixed <= n * 0.6;
  const free = rows ? n - fixed : n;
  const raw = pieces.map((p, i) =>
    p.kind === "row" ? (rows ? p.count : 0) : ((weights[i] ?? 0) / total) * free,
  );
  const counts = raw.map(Math.floor);
  let left = n - counts.reduce((a, b) => a + b, 0);
  const order = raw.map((v, i) => [v - Math.floor(v), i] as const).sort((a, b) => b[0] - a[0]);
  for (let k = 0; left > 0; k = (k + 1) % order.length, left--) {
    const i = order[k]?.[1] ?? 0;
    counts[i] = (counts[i] ?? 0) + 1;
  }
  let o = 0;
  pieces.forEach((p, pi) => {
    const c = counts[pi] ?? 0;
    for (let k = 0; k < c; k++, o++) {
      let x: number;
      let y: number;
      if (p.kind === "row") {
        x = p.x + k * p.step;
        y = p.y;
      } else if (p.kind === "stroke") {
        const t = c === 1 ? 0.5 : k / (c - 1);
        const [px, py, nx, ny] = pointOnStroke(p, t);
        const off = (r() - 0.5) * 2 * p.w;
        x = px + nx * off;
        y = py + ny * off;
      } else if (p.kind === "disc") {
        const rad = Math.sqrt((k + 0.5) / c);
        const th = k * GOLDEN;
        x = p.x + Math.cos(th) * rad * p.a;
        y = p.y + Math.sin(th) * rad * p.b;
      } else {
        x = p.x + r() * p.a;
        y = p.y + r() * p.b;
      }
      const j = p.kind === "row" ? 0 : 0.02;
      s.x[o] = x + (r() - 0.5) * j;
      s.y[o] = y + (r() - 0.5) * j;
      s.z[o] = (r() - 0.5) * 0.1;
      s.part[o] = p.part;
    }
  });
  return s;
}

/* ---------- glyph motion ---------- */

const ease = (t: number) => t * t * (3 - 2 * t);
const fract = (v: number) => v - Math.floor(v);
/** Half the crown's flat width: x = ±CROWN_HALF meet at the back of the ring. */
const CROWN_HALF = 0.95;
const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
function rotateAbout(out: Float32Array, x: number, y: number, px: number, py: number, a: number) {
  const c = Math.cos(a);
  const s = Math.sin(a);
  out[0] = px + (x - px) * c - (y - py) * s;
  out[1] = py + (x - px) * s + (y - py) * c;
}

/**
 * Where a glyph point sits at time `t` (seconds since its animation started): its rest point moved by the glyph's
 * animation. Writes (x, y, visibility 0..1) into `out` (length ≥ 3); typed text hides its untyped characters at the
 * caret. Cheap (a few flops); called per point per frame. The rest point itself is the still icon.
 */
export function moveGlyphPoint(
  id: GlyphId,
  part: number,
  x: number,
  y: number,
  t: number,
  out: Float32Array,
): void {
  out[0] = x;
  out[1] = y;
  out[2] = 1;
  switch (id) {
    case "code": {
      // The brackets breathe apart, like a cursor blinking between them.
      const k = 0.09 * Math.sin(t * 3.2);
      if (part === 1) out[0] = x - k;
      else if (part === 2) out[0] = x + k;
      return;
    }
    case "wave": {
      // A travelling sound wave: louder in the middle, two and a half cycles wide; the second strand echoes it.
      const env = 1 - x ** 4;
      out[1] =
        part === 2
          ? 0.2 * env * Math.sin(x * 8 - t * 7 + 1.1)
          : 0.48 * env * Math.sin(x * 8 - t * 7);
      return;
    }
    case "hammer": {
      // Raise slowly, strike fast, rest a beat.
      const p = fract(t / 0.8);
      const a = p < 0.62 ? -0.62 * ease(p / 0.62) : -0.62 * (1 - ((p - 0.62) / 0.38) ** 2);
      rotateAbout(out, x, y, 0, 0.88, a);
      return;
    }
    case "brush": {
      // The brush sweeps right painting a stroke; the stroke holds, then the next one starts.
      const p = fract(t / 2.4);
      const reveal = clamp01(p / 0.75);
      const tip = -0.95 + reveal * 1.9;
      if (part === 1) {
        out[0] = x - 0.02 - 0.85 + reveal * 1.8;
        out[1] = y + 0.08 * Math.sin(reveal * Math.PI * 4);
      } else if (part === 2 && x > tip) {
        out[0] = tip;
        out[2] = 0;
      }
      return;
    }
    case "magnifier": {
      out[0] = x + 0.16 * Math.cos(t * 1.9);
      out[1] = y + 0.1 * Math.sin(t * 3.8);
      return;
    }
    case "gamepad": {
      const tilt = 0.08 * Math.sin(t * 5.3) * Math.sin(t * 1.1);
      rotateAbout(out, x, y, 0, 0.1, tilt);
      if (part > 0) {
        const press = Math.max(0, Math.sin(t * 7 + part * 2.1)) ** 6;
        out[1] = (out[1] as number) + press * 0.08;
      }
      return;
    }
    case "book": {
      if (part !== 1) return;
      // One page turns over the spine, then snaps back under the right-hand page.
      const p = fract(t / 2.2);
      const a = p < 0.7 ? ease(p / 0.7) * Math.PI : Math.PI;
      out[0] = x * Math.cos(a);
      out[1] = y - Math.sin(a) * 0.12 * (Math.abs(x) / 0.82);
      return;
    }
    case "layout": {
      if (part !== 1) return;
      const cells: P[] = [
        [0, 0],
        [0.48, 0],
        [0.48, 0.42],
        [-0.62, 0.42],
        [-0.62, 0],
      ];
      const p = fract(t / 4) * cells.length;
      const i = Math.floor(p);
      const a = cells[i] as P;
      const b = cells[(i + 1) % cells.length] as P;
      const k = ease(clamp01((p - i) * 2.2));
      out[0] = x + a[0] + (b[0] - a[0]) * k;
      out[1] = y + a[1] + (b[1] - a[1]) * k;
      return;
    }
    case "lines": {
      if (part === 0) return;
      // Writing: each line grows from the left in turn (untyped ink waits at the pen), then the page clears.
      const p = fract(t / 3.9) * 3.9;
      const grow = p > 3.5 ? 0 : clamp01(p * 1.1 - (part - 1));
      const ends = [0.95, 0.65, 0.25];
      const pen = -0.95 + ((ends[part - 1] ?? 0.95) + 0.95) * grow;
      if (x > pen) {
        out[0] = pen;
        out[2] = 0;
      }
      return;
    }
    case "window": {
      // Typing in a loop: rows of dots type one character at a time behind a caret, hold, clear, start over.
      const tc = fract(t / TYPE_CYCLE) * TYPE_CYCLE;
      const typing = tc < (LINE_START[WINDOW_ROWS.length] ?? 0);
      const cleared = tc > TYPE_CYCLE - CLEARED;
      let line = 0;
      while (line < WINDOW_ROWS.length - 1 && tc >= (LINE_START[line + 1] ?? 0)) line++;
      const typedOn = (i: number) => {
        if (cleared) return 0;
        const n = WINDOW_ROWS[i] ?? 0;
        return Math.max(0, Math.min(n, Math.floor((tc - (LINE_START[i] ?? 0)) * TYPE_RATE) + 1));
      };
      if (part === WINDOW_ROWS.length + 1) {
        // The caret: at the typing position, steady while typing, blinking while it waits.
        const at = typedOn(line);
        out[0] = WIN_X0 + at * WIN_STEP - WIN_STEP * 0.4;
        out[1] = WIN_Y0 + line * WIN_DY + y;
        out[2] = typing || fract(t * 1.8) < 0.55 ? 1 : 0;
        return;
      }
      if (part === 0) return;
      const row = part - 1;
      const k = Math.round((x - WIN_X0) / WIN_STEP);
      const shown = typedOn(row);
      if (k >= shown) {
        out[0] = WIN_X0 + shown * WIN_STEP;
        out[2] = 0;
      }
      return;
    }
    case "crown": {
      // The flat crown curls into a ring (its width is the whole way round) and turns, seen from a little above:
      // the front sits lower, the back is dimmed.
      const e = Math.min(1, t / 0.6);
      const k = e * e * (3 - 2 * e);
      const a = (x * Math.PI) / CROWN_HALF + t * 1.25;
      const z = Math.cos(a);
      out[0] = x + (0.82 * Math.sin(a) - x) * k;
      out[1] = y + 0.15 * z * k;
      out[2] = 1 - 0.78 * k * Math.min(1, Math.max(0, (0.3 - z) / 0.6));
      return;
    }
    case "star": {
      const s = 1 + 0.08 * Math.sin(t * 4);
      rotateAbout(out, x * s, y * s, 0, 0.04, 0.12 * Math.sin(t * 1.3));
      return;
    }
    case "question": {
      const s = 1 + 0.06 * Math.max(0, Math.sin(t * 4.2));
      out[0] = x * s;
      out[1] = y * s - 0.06 * Math.abs(Math.sin(t * 4.2));
      return;
    }
    case "clock": {
      if (part === 1) rotateAbout(out, x, y, 0, 0, t * 2.1);
      return;
    }
    case "z": {
      const p = fract(t / 2.6);
      out[0] = x + 0.25 * p + 0.06 * Math.sin(t * 2);
      out[1] = y - 0.55 * p;
      return;
    }
    case "ellipsis": {
      if (part === 0) return;
      out[1] = y - 0.22 * Math.max(0, Math.sin(t * 6 - part * 0.9)) ** 2;
      return;
    }
  }
}
