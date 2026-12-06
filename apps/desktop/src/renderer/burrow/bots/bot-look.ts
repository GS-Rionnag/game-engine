/* Production bot looks (Burrow spec §3, §6), Style B "Ink & wash". Derived from the exploration catalogue
   (dev/bot-styles/catalogue.ts), trimmed to what <Bot> needs: per-type silhouette, prop and accessory; same-type
   variant rules; critic personas; per-state mood and resting gaze; labels; blink timing; prop work keyframes.
   Pure data and functions: no React, no DOM, so it is unit-tested in Node. */
import type { BotType } from "@ce/contracts";

export type BotState =
  | "idle"
  | "working"
  | "queued"
  | "needs-you"
  | "sleeping"
  | "hatching"
  | "retiring";
export const BOT_STATES: readonly BotState[] = [
  "idle",
  "working",
  "queued",
  "needs-you",
  "sleeping",
  "hatching",
  "retiring",
];

/* ---------- bot space ----------
   viewBox -50 -60 100 104 ("art box"), ground at y 38, body centre (0, 8), half-height 28. The button's hit box is
   BOX (body + arms + feet); the art box overflows it for props and accessories. 1 unit = `u` px. */
export const VIEW = { x: -50, y: -60, w: 100, h: 104, ground: 38, cy: 8, hh: 28 } as const;
export const VIEWBOX = `${VIEW.x} ${VIEW.y} ${VIEW.w} ${VIEW.h}`;
export const BOX = { x: -32, y: -24, w: 64, h: 66 } as const;
/** px per bot unit. `size` is the bot itself (body + arms ≈ 56 units); the Director is drawn larger. */
export const unitPx = (type: BotType, size: number) => (size * lookOf(type).scale) / 56;

type Shape = "bean" | "round" | "squircle" | "teardrop" | "pear" | "box" | "dome" | "capsule";
export type Ink = "paper" | "wood" | "metal" | "ink" | "thread" | "glass" | "body";
/** One inked piece of a prop or accessory, in bot space. `fill` gets a wash; strokes are pen lines. */
export interface Part {
  d: string;
  fill?: Ink | `#${string}`;
  stroke?: Ink;
  w?: number;
  /** A pen line that sits off the body: it gets a pale halo in dark mode so it does not vanish into the canvas. */
  rim?: boolean;
}
export interface Prop {
  id: string;
  parts: Part[];
  /** Where the right hand holds it (bot space). */
  at: readonly [number, number];
  /** Pivot of the working loop, relative to `at`. */
  pivot: readonly [number, number];
  /** Working loop: keyframes per channel (bot units / degrees), evenly spaced, ease-in-out per segment. */
  work: { rotate?: number[]; x?: number[]; y?: number[]; duration: number };
}
export interface BotLook {
  type: BotType;
  role: string;
  color: string;
  shape: Shape;
  aspect: number;
  scale: number;
  prop: Prop;
  accessory: Part[];
}

const PROPS = {
  note: {
    id: "note",
    parts: [
      { d: "M-2 -14 L12 -16 L13 -6 L-1 -4Z", fill: "paper", stroke: "ink", w: 1 },
      { d: "M-2 -14 L6 -9 L12 -16", stroke: "ink", w: 0.9 },
      { d: "M4 -15 L5 -5", stroke: "thread", w: 1.2 },
    ],
    at: [27, 10],
    pivot: [-0.5, -5.2],
    work: { rotate: [0, -10, 4, 0], y: [0, -2, 0, 0], duration: 1.6 },
  },
  card: {
    id: "card",
    parts: [
      { d: "M-3 -17 H14 V-5 H-3Z", fill: "paper", stroke: "ink", w: 1 },
      { d: "M-3 -14.5 H14", stroke: "thread", w: 1 },
      { d: "M0 -11 H11 M0 -8 H8", stroke: "ink", w: 0.8 },
    ],
    at: [26, 12],
    pivot: [0.4, -5],
    work: { rotate: [0, -6, 0], y: [0, -1.5, 0], duration: 1.4 },
  },
  pencil: {
    id: "pencil",
    parts: [
      { d: "M-2 -24 H3 V-6 L0.5 -1 L-2 -6Z", fill: "#2846a0", stroke: "ink", w: 1 },
      { d: "M-2 -6 H3 L0.5 -1Z", fill: "wood" },
      { d: "M-2 -24 H3 V-21 H-2Z", fill: "thread" },
    ],
    at: [27, 14],
    pivot: [0.5, -1],
    work: { rotate: [0, 10, -6, 12, 0], x: [0, 1.5, -1, 1, 0], duration: 0.9 },
  },
  quill: {
    id: "quill",
    parts: [
      { d: "M0 0 C1 -9 7 -20 15 -27 C13 -17 7 -9 0 0Z", fill: "paper", stroke: "ink", w: 1 },
      { d: "M0 0 C4 -9 9 -17 15 -27", stroke: "ink", w: 0.7 },
      { d: "M-1 2 L0 0 L1.5 1.2Z", fill: "ink" },
    ],
    at: [26, 16],
    pivot: [0.6, 2],
    work: { rotate: [0, 9, -3, 11, 0], x: [0, 2, 3, 5, 0], duration: 1.1 },
  },
  palette: {
    id: "palette",
    parts: [
      {
        d: "M-5 -6 C-8 -15 7 -20 15 -14 C20 -10 14 -5 10 -7 C6 -9 5 -2 -5 -6Z",
        fill: "wood",
        stroke: "ink",
        w: 1,
      },
      { d: "M1 -13 a2 2 0 1 0 0.1 0Z", fill: "thread" },
      { d: "M7 -15 a2 2 0 1 0 0.1 0Z", fill: "#2846a0" },
      { d: "M12 -12 a1.8 1.8 0 1 0 0.1 0Z", fill: "#5aa35a" },
      { d: "M-2 -2 L9 -26", stroke: "ink", w: 1.6 },
    ],
    at: [25, 14],
    pivot: [-2.4, -2],
    work: { rotate: [0, -5, 3, 0], y: [0, -2, 0, 0], duration: 0.8 },
  },
  wrench: {
    id: "wrench",
    parts: [
      { d: "M-2 -12 H2 V3 H-2Z", fill: "metal", stroke: "ink", w: 1 },
      {
        d: "M-2 -12 L-5 -15 A6 6 0 0 1 -2 -23 L-2 -18 L2 -18 L2 -23 A6 6 0 0 1 5 -15 L2 -12Z",
        fill: "metal",
        stroke: "ink",
        w: 1,
      },
    ],
    at: [28, 14],
    pivot: [0, 1.7],
    work: { rotate: [0, 35, 0, 35, 0], duration: 1 },
  },
  dial: {
    id: "dial",
    parts: [
      { d: "M4 -18 a9 9 0 1 0 0.1 0Z", fill: "metal", stroke: "ink", w: 1 },
      { d: "M4 -14 a5 5 0 1 0 0.1 0Z", fill: "body", stroke: "ink", w: 0.8 },
      { d: "M4 -9 V-15.5", stroke: "ink", w: 1.6 },
    ],
    at: [27, 8],
    pivot: [4, -9],
    work: { rotate: [0, 70, 40, 120, 0], duration: 2.2 },
  },
  magnifier: {
    id: "magnifier",
    parts: [
      { d: "M-1 2 L2 2 L5 -9 L2 -10Z", fill: "wood", stroke: "ink", w: 1 },
      { d: "M6 -24 a8 8 0 1 0 0.1 0Z", fill: "glass", stroke: "metal", w: 2.6 },
      { d: "M2 -18 Q4 -21 7 -21", stroke: "paper", w: 1.2 },
    ],
    at: [27, 12],
    pivot: [3.5, 2],
    work: { x: [0, 3, 0, -2, 0], y: [0, -2, -3, -1, 0], rotate: [0, 6, -4, 0, 0], duration: 2 },
  },
  clipboard: {
    id: "clipboard",
    parts: [
      { d: "M-4 -20 H11 V1 H-4Z", fill: "wood", stroke: "ink", w: 1 },
      { d: "M-2 -16 H9 V-1 H-2Z", fill: "paper" },
      { d: "M1 -22 H6 V-17 H1Z", fill: "metal", stroke: "ink", w: 0.8 },
      { d: "M0 -12 H7 M0 -9 H6 M0 -6 H4", stroke: "ink", w: 0.8 },
    ],
    at: [26, 14],
    pivot: [0.5, 1],
    work: { rotate: [0, -4, 0, -4, 0], y: [0, -1, 0, -1, 0], duration: 1.8 },
  },
} satisfies Record<string, Prop>;

export const LOOKS: Partial<Record<BotType, BotLook>> = {
  director: {
    type: "director",
    role: "Director",
    color: "#efe4cc",
    shape: "bean",
    aspect: 0.86,
    scale: 1.25,
    prop: PROPS.note,
    accessory: [
      { d: "M-22 17 Q0 25 22 17 L22 23 Q0 31 -22 23Z", fill: "thread" },
      { d: "M9 22 L15 37 L10 38 L5 23Z", fill: "thread" },
      { d: "M-20 20 Q0 27.5 20 20", stroke: "paper", w: 0.6 },
    ],
  },
  archivist: {
    type: "archivist",
    role: "Archivist",
    color: "#2f8f88",
    shape: "round",
    aspect: 1,
    scale: 1,
    prop: PROPS.card,
    accessory: [
      { d: "M-9 -1 a5.5 5.5 0 1 0 0.1 0Z M9 -1 a5.5 5.5 0 1 0 0.1 0Z", stroke: "ink", w: 1.4 },
      { d: "M-3.5 4 Q0 2 3.5 4", stroke: "ink", w: 1.2 },
    ],
  },
  planner: {
    type: "planner",
    role: "Planner",
    color: "#e2a93f",
    shape: "squircle",
    aspect: 0.96,
    scale: 1,
    prop: PROPS.pencil,
    accessory: [],
  },
  scribe: {
    type: "scribe",
    role: "Scribe",
    color: "#e0798a",
    shape: "teardrop",
    aspect: 0.92,
    scale: 1,
    prop: PROPS.quill,
    accessory: [],
  },
  artist: {
    type: "artist",
    role: "Artist",
    color: "#8a64c8",
    shape: "pear",
    aspect: 0.98,
    scale: 1,
    prop: PROPS.palette,
    accessory: [
      { d: "M-15 -17 C-16 -28 13 -31 17 -19 C9 -16 -6 -14 -15 -17Z", fill: "ink" },
      { d: "M1 -27 L2 -32", stroke: "ink", w: 1.6, rim: true },
    ],
  },
  tinker: {
    type: "tinker",
    role: "Tinker",
    color: "#3d76c4",
    shape: "box",
    aspect: 1.12,
    scale: 1,
    prop: PROPS.wrench,
    accessory: [{ d: "M-4 -20 V-24 H4 V-20", fill: "metal", stroke: "ink", w: 1 }],
  },
  tuner: {
    type: "tuner",
    role: "Tuner",
    color: "#e2733a",
    shape: "dome",
    aspect: 1.06,
    scale: 1,
    prop: PROPS.dial,
    accessory: [
      { d: "M0 -20 L-3 -29", stroke: "ink", w: 1.4, rim: true },
      { d: "M-3 -32 a2.6 2.6 0 1 0 0.1 0Z", fill: "thread" },
    ],
  },
  inspector: {
    type: "inspector",
    role: "Inspector",
    color: "#3e9a5c",
    shape: "round",
    aspect: 1,
    scale: 1,
    prop: PROPS.magnifier,
    accessory: [],
  },
  critic: {
    type: "critic",
    role: "Critic",
    color: "#3b404e",
    shape: "capsule",
    aspect: 0.82,
    scale: 1,
    prop: PROPS.clipboard,
    accessory: [],
  },
};

/** Base of the fallback look: a calm neutral round bot with the note prop, in the muted persona grey, so a role
 *  that has no look yet still renders in the ink-and-wash style. */
const FALLBACK_BASE = {
  color: "#8c93a3",
  shape: "round",
  aspect: 1,
  scale: 1,
  prop: PROPS.note,
  accessory: [],
} as const satisfies Omit<BotLook, "type" | "role">;
const titleCase = (id: string) =>
  id
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
const FALLBACKS = new Map<string, BotLook>();
/** The one way to read a look: the defined look, else a cached neutral fallback whose role is the type id title-cased
 *  ("coder" → "Coder"). `LOOKS` is partial so a new `BotType` member never breaks the build or the render. */
export function lookOf(type: BotType): BotLook {
  const hit = LOOKS[type];
  if (hit) return hit;
  let fb = FALLBACKS.get(type);
  if (!fb) {
    fb = { ...FALLBACK_BASE, accessory: [...FALLBACK_BASE.accessory], type, role: titleCase(type) };
    FALLBACKS.set(type, fb);
  }
  return fb;
}

/* ---------- silhouettes (computed once per type, cached) ---------- */
type Pt = [number, number];
const se = (c: number, s: number, n: number): Pt => [
  Math.sign(c) * Math.abs(c) ** (2 / n),
  Math.sign(s) * Math.abs(s) ** (2 / n),
];
function unit(shape: Shape, t: number): Pt {
  const a = t * Math.PI * 2 - Math.PI / 2;
  const c = Math.cos(a);
  const s = Math.sin(a);
  switch (shape) {
    case "round":
      return [c, s];
    case "squircle":
      return se(c, s, 4.2);
    case "box":
      return se(c, s, 9);
    case "bean":
    case "capsule":
      return se(c, s, 2.7);
    case "dome":
      return s < 0 ? [c, s] : se(c, s, 7);
    case "pear": {
      const [x, y] = se(c, s, 2.3);
      return [x * (0.8 + 0.2 * ((y + 1) / 2)), y];
    }
    case "teardrop": {
      const u = t * Math.PI * 2;
      return [(Math.sin(u) * ((1 - Math.cos(u)) / 2) ** 0.75) / 0.7, -Math.cos(u)];
    }
  }
}
const halfWidth = (l: BotLook) => 25 * l.aspect;
function outline(l: BotLook, n: number): Pt[] {
  const w = halfWidth(l);
  return Array.from({ length: n }, (_, i) => {
    const [x, y] = unit(l.shape, i / n);
    return [x * w, VIEW.cy + y * VIEW.hh];
  });
}
const f = (v: number) => Math.round(v * 100) / 100;
/** Closed Catmull-Rom spline through the points. */
function smoothPath(p: Pt[]): string {
  const n = p.length;
  const [x0, y0] = p[0] as Pt;
  let d = `M${f(x0)} ${f(y0)}`;
  for (let i = 0; i < n; i++) {
    const at = (k: number) => p[(k + n) % n] as Pt;
    const [a, b, c, e] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    d += `C${f(b[0] + (c[0] - a[0]) / 6)} ${f(b[1] + (c[1] - a[1]) / 6)} ${f(c[0] - (e[0] - b[0]) / 6)} ${f(c[1] - (e[1] - b[1]) / 6)} ${f(c[0])} ${f(c[1])}`;
  }
  return `${d}Z`;
}
/** Deterministic random (mulberry32), seeded from a string. */
export function rng(seed: string): () => number {
  let h = 1779033703;
  for (const ch of seed) h = Math.imul(h ^ ch.charCodeAt(0), 3432918353);
  return () => {
    h = (h + 0x6d2b79f5) | 0;
    let r = Math.imul(h ^ (h >>> 15), 1 | h);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}
function jitter(p: Pt[], amp: number, seed: string): Pt[] {
  const r = rng(seed);
  return p.map(([x, y]) => {
    const dy = y - VIEW.cy;
    const len = Math.hypot(x, dy) || 1;
    const k = (r() * 2 - 1) * amp;
    return [x + (x / len) * k, y + (dy / len) * k];
  });
}
/** A circle as one path segment, so several dots share one <path>. */
const dot = (x: number, y: number, r: number) =>
  `M${f(x - r)} ${f(y)}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`;

export interface Geometry {
  /** Body half-width. */
  w: number;
  /** The watercolour wash (bleeds past the line) and its clip. */
  wash: string;
  /** Three hand-drawn takes of the ink outline; take 0 is the resting line, all three boil while working. */
  lines: [string, string, string];
  /** All pencil hatching in one path (it used to be nine). */
  hatch: string;
  eyeY: number;
  eyeDx: number;
  mouthY: number;
  /** Top of the head, where accessories sit. */
  top: number;
}
const GEO = new Map<BotType, Geometry>();
export function geometry(type: BotType): Geometry {
  const hit = GEO.get(type);
  if (hit) return hit;
  const l = lookOf(type);
  const pts = outline(l, 30);
  const w = halfWidth(l);
  const low = l.shape === "teardrop" ? 7 : l.shape === "dome" ? 6 : 0;
  const g: Geometry = {
    w,
    wash: smoothPath(jitter(outline(l, 22), 1.2, `${type}w`)),
    lines: [
      smoothPath(jitter(pts, 0.85, `${type}a`)),
      smoothPath(jitter(pts, 0.85, `${type}b`)),
      smoothPath(jitter(pts, 0.85, `${type}c`)),
    ],
    hatch: Array.from(
      { length: 9 },
      (_, i) => `M${f(w * 0.15 + i * 3.4)} ${VIEW.cy + 36}l14 -22`,
    ).join(""),
    eyeY: 2 + low,
    eyeDx: Math.min(9.5, 9 * l.aspect + 0.5),
    mouthY: 12 + low,
    top: l.shape === "teardrop" ? -19 : VIEW.cy - VIEW.hh + 1,
  };
  GEO.set(type, g);
  return g;
}

/* ---------- same-type variants ---------- */
type Accessory = "none" | "sprout" | "bow" | "beanie" | "tuft";
type Pattern = "none" | "dots" | "stripes";
export interface Variant {
  index: number;
  color: string;
  accessory: Accessory;
  pattern: Pattern;
}
/** Tones: base, cooler + lighter, warmer + darker, paler. Hue moves ≤ 14° so a copy still reads as its type. */
const TONES: readonly (readonly [number, number])[] = [
  [0, 0],
  [-14, 0.07],
  [14, -0.08],
  [0, 0.13],
];
/**
 * Variant rule. Copy 0 is the base. The tone cycles every 4, the head accessory every 4 (none, sprout, bow — a
 * beanie on critics — tuft), the body pattern every 3 (none, dots, stripes): 12 distinct copies before a repeat,
 * and the first 4 differ in both tone and accessory. Silhouette, prop and face never change, so a copy stays its type.
 */
export function variantOf(type: BotType, index = 0): Variant {
  const n = Math.max(0, Math.floor(Number.isFinite(index) ? index : 0));
  const [dh, dl] = TONES[n % 4] ?? [0, 0];
  const base = lookOf(type).color;
  const acc = (["none", "sprout", "bow", "tuft"] as const)[n % 4] ?? "none";
  return {
    index: n,
    color: dh === 0 && dl === 0 ? base : shiftHsl(base, dh, dl),
    accessory: acc === "bow" && type === "critic" ? "beanie" : acc,
    pattern: (["none", "dots", "stripes"] as const)[n % 3] ?? "none",
  };
}
/** Accessory and pattern parts. Accessories sit on the top of the head; patterns are clipped to the body. */
export function variantParts(type: BotType, v: Variant): { head: Part[]; pattern: string } {
  const { top } = geometry(type);
  const head: Part[] =
    v.accessory === "sprout"
      ? [
          { d: `M0 ${top}Q-1 ${top - 5} 1 ${top - 8}`, stroke: "ink", w: 1.2, rim: true },
          {
            d: `M1 ${top - 7}Q-7 ${top - 12} -8 ${top - 6}Q-3 ${top - 4} 1 ${top - 7}Z`,
            fill: "#5aa35a",
          },
          {
            d: `M1 ${top - 7}Q8 ${top - 13} 9 ${top - 7}Q5 ${top - 4} 1 ${top - 7}Z`,
            fill: "#6db86a",
          },
        ]
      : v.accessory === "bow"
        ? [
            {
              d: `M7 ${top + 3}L1 ${top - 2}L2 ${top + 7}Z M7 ${top + 3}L13 ${top - 1}L12 ${top + 8}Z`,
              fill: "thread",
              stroke: "ink",
              w: 0.6,
            },
          ]
        : v.accessory === "beanie"
          ? [
              { d: `M-16 ${top + 6}C-15 ${top - 9} 15 ${top - 9} 16 ${top + 6}Z`, fill: "#c9cdd6" },
              { d: `M-17 ${top + 4}H17V${top + 8}H-17Z ${dot(0, top - 8, 2.5)}`, fill: "#e6e1d6" },
            ]
          : v.accessory === "tuft"
            ? [
                {
                  d: `M-3 ${top + 1}Q-5 ${top - 4} -8 ${top - 5}M0 ${top}Q0 ${top - 6} -1 ${top - 9}M3 ${top + 1}Q5 ${top - 4} 8 ${top - 4}`,
                  stroke: "ink",
                  w: 1.3,
                  rim: true,
                },
              ]
            : [];
  const pattern =
    v.pattern === "dots"
      ? [
          [-12, 18],
          [-2, 25],
          [8, 18],
          [16, 25],
        ]
          .map(([x, y]) => dot(x ?? 0, y ?? 0, 2))
          .join("")
      : v.pattern === "stripes"
        ? [16, 22, 28].map((y) => `M-30 ${y}q15 -2 30 0t30 0`).join("")
        : "";
  return { head, pattern };
}

function shiftHsl(hex: string, dh: number, dl: number): string {
  const [h, s, l] = toHsl(hex);
  const H = (((h + dh) % 360) + 360) % 360;
  const L = Math.min(0.92, Math.max(0.08, l + dl));
  const C = (1 - Math.abs(2 * L - 1)) * s;
  const X = C * (1 - Math.abs(((H / 60) % 2) - 1));
  const m = L - C / 2;
  const [r1, g1, b1] =
    H < 60
      ? [C, X, 0]
      : H < 120
        ? [X, C, 0]
        : H < 180
          ? [0, C, X]
          : H < 240
            ? [0, X, C]
            : H < 300
              ? [X, 0, C]
              : [C, 0, X];
  return `#${[r1, g1, b1]
    .map((c) =>
      Math.round((c + m) * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}
/** WCAG relative luminance of a hex colour. */
export function luminance(hex: string): number {
  const n = Number.parseInt(hex.slice(1), 16);
  const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return (
    0.2126 * lin((n >> 16) / 255) +
    0.7152 * lin(((n >> 8) & 255) / 255) +
    0.0722 * lin((n & 255) / 255)
  );
}
const INK_LUMINANCE = luminance("#1f2433");
/** Ink dots vanish on a dark wash (every Critic, the darkest Archivist/Tinker copies): when ink would fall under
 *  2.5:1 against the body, the face switches to ivory ink with an ink glint. */
export function faceInk(bodyColor: string): { face: string; glint: string } | undefined {
  const inkContrast = (luminance(bodyColor) + 0.05) / (INK_LUMINANCE + 0.05);
  return inkContrast < 2.5 ? { face: "#efe9dc", glint: "#1f2433" } : undefined;
}
/** Hex → [hue°, saturation 0..1, lightness 0..1]. */
export function toHsl(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h =
    max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}

/* ---------- critic personas (spec §3.1): picked from the role label, never colour-alone ---------- */
export interface Persona {
  id: string;
  label: string;
  color: string;
  /** Glyph in a ±5 box, filled (evenodd). */
  glyph: string;
}
export const PERSONAS: readonly Persona[] = [
  {
    id: "speedrunner",
    label: "Speedrunner",
    color: "#4f9fd8",
    glyph: "M1 -5L-3 0.8H0L-1 5L3 -0.8H0Z",
  },
  {
    id: "completionist",
    label: "Completionist",
    color: "#2a9d8f",
    glyph: "M-4 0L-1.2 2.8L4 -3.4L4 -0.8L-1.2 4.6L-4 2.4Z",
  },
  {
    id: "gremlin",
    label: "Chaos Gremlin",
    color: "#d0559e",
    glyph: "M0 -5L1.4 -1.4L5 0L1.4 1.4L0 5L-1.4 1.4L-5 0L-1.4 -1.4Z",
  },
  {
    id: "newcomer",
    label: "Confused Newcomer",
    color: "#8a7fd0",
    glyph: `${dot(-3.4, 0, 1.2)}${dot(0, 0, 1.2)}${dot(3.4, 0, 1.2)}`,
  },
  {
    id: "pedant",
    label: "Lore Pedant",
    color: "#6f9a3c",
    glyph: "M-4 -3.4H-0.6V3.6H-4Z M0.6 -3.4H4V3.6H0.6Z",
  },
  {
    id: "a11y",
    label: "Accessibility Advocate",
    color: "#3557b8",
    glyph: `${dot(0, -3.4, 1.4)}M-4 -1.4H4V0H1.2L2.4 4.6H1L0 1.6L-1 4.6H-2.4L-1.2 0H-4Z`,
  },
  {
    id: "art",
    label: "Grumpy Art Critic",
    color: "#c0506a",
    glyph: `M-4.8 0Q0 -4.8 4.8 0Q0 4.8 -4.8 0Z${dot(0, 0, 1.7)}`,
  },
];
const CUSTOM_PERSONA: Persona = {
  id: "custom",
  label: "Critic",
  color: "#7d8597",
  glyph: "M0 -4.2L4.2 0L0 4.2L-4.2 0Z",
};
const PERSONA_MATCH: readonly [RegExp, string][] = [
  [/speed/i, "speedrunner"],
  [/complet/i, "completionist"],
  [/chaos|gremlin/i, "gremlin"],
  [/newcomer|confused|newbie/i, "newcomer"],
  [/pedant|\blore\b/i, "pedant"],
  [/access|a11y/i, "a11y"],
  [/\bart\b|artsy|visual/i, "art"],
];
/** A critic's persona badge from its role label ("Speedrunner", "Grumpy Art Critic"). Invented personas get a
 *  neutral diamond. Other types have no persona. */
export function personaOf(type: BotType, role?: string): Persona | undefined {
  if (type !== "critic") return undefined;
  const hit = role ? PERSONA_MATCH.find(([re]) => re.test(role)) : undefined;
  return PERSONAS.find((p) => p.id === hit?.[1]) ?? CUSTOM_PERSONA;
}

/* ---------- faces ---------- */
export interface Mood {
  eyes: "open" | "closed" | "happy";
  mouth: "smile" | "grin" | "o" | "flat" | "wavy" | "snore";
  brows?: "up" | "focus";
}
export const MOOD: Record<BotState, Mood> = {
  idle: { eyes: "open", mouth: "smile" },
  working: { eyes: "open", mouth: "flat", brows: "focus" },
  queued: { eyes: "open", mouth: "wavy" },
  "needs-you": { eyes: "open", mouth: "o", brows: "up" },
  sleeping: { eyes: "closed", mouth: "snore" },
  hatching: { eyes: "happy", mouth: "grin" },
  retiring: { eyes: "happy", mouth: "smile" },
};
/** Mouth paths around (0, 0); filled ones are closed shapes. */
export const MOUTH: Record<Mood["mouth"], { d: string; filled: boolean }> = {
  smile: { d: "M-3.6 -0.6Q0 3 3.6 -0.6", filled: false },
  grin: { d: "M-4.4 -1Q0 6.4 4.4 -1Z", filled: true },
  o: { d: "M0 -1.6a2 2.3 0 1 0 0.1 0Z", filled: true },
  flat: { d: "M-2.6 0.8H2.6", filled: false },
  wavy: { d: "M-3.6 0.8Q-1.8 -0.8 0 0.8Q1.8 2.4 3.6 0.8", filled: false },
  snore: { d: "M0 -0.6a1.3 1.5 0 1 0 0.1 0Z", filled: true },
};
/** Resting gaze per state, -1..1. A `gaze` prop (the pointer) overrides it. Working looks at its work. */
export const REST_GAZE: Record<BotState, { x: number; y: number }> = {
  idle: { x: 0, y: 0 },
  working: { x: 0.9, y: 0.2 },
  queued: { x: -0.4, y: -0.9 },
  "needs-you": { x: 0, y: 0.1 },
  sleeping: { x: 0, y: 0 },
  hatching: { x: 0, y: 0 },
  retiring: { x: 0, y: 0 },
};
/** The reserved "needs you" signal (amber, DESIGN.md cue standby). Only that state may use it. */
export const SIGNAL: Record<BotState, "needs-you" | undefined> = {
  idle: undefined,
  working: undefined,
  queued: undefined,
  "needs-you": "needs-you",
  sleeping: undefined,
  hatching: undefined,
  retiring: undefined,
};

/* ---------- labels ---------- */
const STATE_LABEL: Record<BotState, string> = {
  idle: "idle",
  working: "working",
  queued: "queued",
  "needs-you": "needs you",
  sleeping: "sleeping",
  hatching: "hatching",
  retiring: "retiring",
};

export function botLabel(o: {
  type: BotType;
  name: string;
  state: BotState;
  role?: string;
  lead?: boolean;
  waitReason?: string;
}): string {
  const role = `${o.role?.trim() || lookOf(o.type).role}${o.lead ? " lead" : ""}`;
  const wait = o.state === "queued" && o.waitReason?.trim() ? `: ${o.waitReason.trim()}` : "";
  return `${o.name}, ${role}, ${STATE_LABEL[o.state]}${wait}`;
}

/* ---------- blink ---------- */
/** Blinks happen at these fractions of the period (two per period, uneven, so it does not read as a metronome). */
export const BLINK_AT = [0.47, 0.89] as const;
/** Per-bot blink loop, seeded by name so it is stable across renders and de-synchronised between bots.
 *  Period 4.8–9.5 s with two blinks gives gaps of ~2–6 s. `delay` is negative (starts mid-cycle). */
export function blinkTiming(seed: string): { period: number; delay: number } {
  const r = rng(`blink:${seed}`);
  const period = 4.8 + r() * 4.7;
  return { period: f(period), delay: -f(r() * period) };
}

/* ---------- prop work loop as CSS keyframes (composited: the prop is its own HTML layer) ---------- */
/** Translate is in % of the art box (100 × 104 units), so it scales with the bot without a JS unit. */
export function propKeyframes(p: Prop): string {
  const { rotate = [], x = [], y = [] } = p.work;
  const n = Math.max(rotate.length, x.length, y.length);
  const at = (arr: number[], i: number) => arr[Math.round((i / (n - 1)) * (arr.length - 1))] ?? 0;
  const frames = Array.from({ length: n }, (_, i) => {
    const pct = f((i / (n - 1)) * 100);
    return `${pct}%{transform:translate(${f(at(x, i))}%,${f(at(y, i) / 1.04)}%) rotate(${at(rotate, i)}deg)}`;
  });
  return `@keyframes ce-bot-prop-${p.id}{${frames.join("")}}`;
}
export const ALL_PROPS: readonly Prop[] = Object.values(PROPS);
