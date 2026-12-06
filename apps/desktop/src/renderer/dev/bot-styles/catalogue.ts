/* Bot style exploration (Burrow spec §3, §6). Shared data for the three style sheets: types, silhouettes, props,
   same-type variant rules, states, plus the few behaviours every style shares (blink, type-on, gaze, body motion).
   Geometry is shared so the comparison is about rendering, not about drawing different creatures. */
import {
  type MotionValue,
  type TargetAndTransition,
  type Transition,
  useMotionValue,
  useSpring,
} from "motion/react";
import { type RefObject, useEffect, useState } from "react";
import { useMotionReduced } from "../../theme/use-motion-reduced";

export type BotTypeId =
  | "director"
  | "archivist"
  | "planner"
  | "scribe"
  | "artist"
  | "tinker"
  | "tuner"
  | "inspector"
  | "critic";
type Shape = "bean" | "round" | "squircle" | "teardrop" | "pear" | "box" | "dome" | "capsule";
type Ink = "paper" | "wood" | "metal" | "ink" | "thread" | "glass" | "body" | "dark";
/** One piece of a prop or accessory, in bot space. Styles decide how a piece is drawn (cut, inked, moulded). */
export interface Part {
  d: string;
  fill?: Ink | `#${string}`;
  stroke?: Ink;
  w?: number;
}
interface Prop {
  parts: Part[];
  /** Where the hand holds it (bot space) and the transform origin (fraction of the prop's box). */
  at: [number, number];
  origin: [number, number];
  /** Working loop: keyframes per channel. */
  work: { rotate?: number[]; x?: number[]; y?: number[]; duration: number };
}
export interface BotType {
  id: BotTypeId;
  role: string;
  color: string;
  shape: Shape;
  aspect: number;
  scale: number;
  look: string;
  prop: Prop;
  accessory: Part[];
  name: string;
  work: string;
  wait: string;
}

/* ---------- bot space: viewBox -50 -60 100 104, ground at y 38, body centre (0, 8), half-height 28 ---------- */
export const VIEW = { x: -50, y: -60, w: 100, h: 104, ground: 38, cy: 8, hh: 28 } as const;
export const VIEWBOX = `${VIEW.x} ${VIEW.y} ${VIEW.w} ${VIEW.h}`;
export const halfWidth = (t: BotType) => 25 * t.aspect;
/** Rendered width in px: `size` is the bot itself (body + arms ≈ 56 units), the viewBox leaves room for props. */
export const svgWidth = (t: BotType, size: number) => (size * t.scale * VIEW.w) / 56;

const PROPS = {
  note: {
    parts: [
      { d: "M-2 -14 L12 -16 L13 -6 L-1 -4Z", fill: "paper", stroke: "ink", w: 1 },
      { d: "M-2 -14 L6 -9 L12 -16", stroke: "ink", w: 0.9 },
      { d: "M4 -15 L5 -5", stroke: "thread", w: 1.2 },
    ],
    at: [27, 10],
    origin: [0.1, 0.9],
    work: { rotate: [0, -10, 4, 0], y: [0, -2, 0, 0], duration: 1.6 },
  },
  card: {
    parts: [
      { d: "M-3 -17 H14 V-5 H-3Z", fill: "paper", stroke: "ink", w: 1 },
      { d: "M-3 -14.5 H14", stroke: "thread", w: 1 },
      { d: "M0 -11 H11 M0 -8 H8", stroke: "ink", w: 0.8 },
    ],
    at: [26, 12],
    origin: [0.2, 1],
    work: { rotate: [0, -6, 0], y: [0, -1.5, 0], duration: 1.4 },
  },
  pencil: {
    parts: [
      { d: "M-2 -24 H3 V-6 L0.5 -1 L-2 -6Z", fill: "#2846a0", stroke: "ink", w: 1 },
      { d: "M-2 -6 H3 L0.5 -1Z", fill: "wood" },
      { d: "M-2 -24 H3 V-21 H-2Z", fill: "thread" },
    ],
    at: [27, 14],
    origin: [0.5, 1],
    work: { rotate: [-8, 10, -6, 12, -8], x: [0, 1.5, -1, 1, 0], duration: 0.9 },
  },
  quill: {
    parts: [
      { d: "M0 0 C1 -9 7 -20 15 -27 C13 -17 7 -9 0 0Z", fill: "paper", stroke: "ink", w: 1 },
      { d: "M0 0 C4 -9 9 -17 15 -27", stroke: "ink", w: 0.7 },
      { d: "M-1 2 L0 0 L1.5 1.2Z", fill: "dark" },
    ],
    at: [26, 16],
    origin: [0.1, 1],
    work: { rotate: [0, 9, -3, 11, 0], x: [0, 2, 3, 5, 0], duration: 1.1 },
  },
  palette: {
    parts: [
      {
        d: "M-5 -6 C-8 -15 7 -20 15 -14 C20 -10 14 -5 10 -7 C6 -9 5 -2 -5 -6Z",
        fill: "wood",
        stroke: "ink",
        w: 1,
      },
      { d: "M1 -13 a2 2 0 1 0 0.1 0Z", fill: "thread" },
      { d: "M7 -15 a2 2 0 1 0 0.1 0Z", fill: "#2846a0" },
      { d: "M12 -12 a1.8 1.8 0 1 0 0.1 0Z", fill: "#f0c24a" },
      { d: "M-2 -2 L9 -26", stroke: "dark", w: 1.6 },
    ],
    at: [25, 14],
    origin: [0.2, 1],
    work: { rotate: [0, -5, 3, 0], y: [0, -2, 0, 0], duration: 0.8 },
  },
  wrench: {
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
    origin: [0.5, 0.95],
    work: { rotate: [0, 35, 0, 35, 0], duration: 1 },
  },
  dial: {
    parts: [
      { d: "M4 -18 a9 9 0 1 0 0.1 0Z", fill: "metal", stroke: "ink", w: 1 },
      { d: "M4 -14 a5 5 0 1 0 0.1 0Z", fill: "body", stroke: "ink", w: 0.8 },
      { d: "M4 -9 V-15.5", stroke: "dark", w: 1.6 },
    ],
    at: [27, 8],
    origin: [0.5, 0.5],
    work: { rotate: [0, 70, 40, 120, 0], duration: 2.2 },
  },
  magnifier: {
    parts: [
      { d: "M-1 2 L2 2 L5 -9 L2 -10Z", fill: "wood", stroke: "ink", w: 1 },
      { d: "M6 -24 a8 8 0 1 0 0.1 0Z", fill: "glass", stroke: "metal", w: 2.6 },
      { d: "M2 -18 Q4 -21 7 -21", stroke: "paper", w: 1.2 },
    ],
    at: [27, 12],
    origin: [0.3, 1],
    work: { x: [0, 3, 0, -2, 0], y: [0, -2, -3, -1, 0], rotate: [0, 6, -4, 0, 0], duration: 2 },
  },
  clipboard: {
    parts: [
      { d: "M-4 -20 H11 V1 H-4Z", fill: "wood", stroke: "ink", w: 1 },
      { d: "M-2 -16 H9 V-1 H-2Z", fill: "paper" },
      { d: "M1 -22 H6 V-17 H1Z", fill: "metal", stroke: "ink", w: 0.8 },
      { d: "M0 -12 H7 M0 -9 H6 M0 -6 H4", stroke: "ink", w: 0.8 },
    ],
    at: [26, 14],
    origin: [0.3, 1],
    work: { rotate: [0, -4, 0, -4, 0], y: [0, -1, 0, -1, 0], duration: 1.8 },
  },
} satisfies Record<string, Prop>;

const NONE: Part[] = [];
export const BOT_TYPES: BotType[] = [
  {
    id: "director",
    role: "Director",
    color: "#efe4cc",
    shape: "bean",
    aspect: 0.86,
    scale: 1.25,
    look: "cream, red-thread scarf, larger",
    prop: PROPS.note,
    accessory: [
      { d: "M-22 17 Q0 25 22 17 L22 23 Q0 31 -22 23Z", fill: "thread" },
      { d: "M9 22 L15 37 L10 38 L5 23Z", fill: "thread" },
      { d: "M-20 20 Q0 27.5 20 20", stroke: "paper", w: 0.6 },
    ],
    name: "Marlo Threadwell, Director",

    wait: "waiting on Pip",
  },
  {
    id: "archivist",
    role: "Archivist",
    color: "#2f8f88",
    shape: "round",
    aspect: 1,
    scale: 1,
    look: "teal, round, spectacles",
    prop: PROPS.card,
    accessory: [
      { d: "M-9 -1 a5.5 5.5 0 1 0 0.1 0Z M9 -1 a5.5 5.5 0 1 0 0.1 0Z", stroke: "dark", w: 1.4 },
      { d: "M-3.5 4 Q0 2 3.5 4", stroke: "dark", w: 1.2 },
    ],
    name: "Dot Inkwhistle, Lore Keeper",

    wait: "memory",
  },
  {
    id: "planner",
    role: "Planner",
    color: "#e2a93f",
    shape: "squircle",
    aspect: 0.96,
    scale: 1,
    look: "amber, rounded square, pencil",
    prop: PROPS.pencil,
    accessory: NONE,


    wait: "quota",
  },
  {
    id: "scribe",
    role: "Scribe",
    color: "#e0798a",
    shape: "teardrop",
    aspect: 0.92,
    scale: 1,
    look: "rose, teardrop, quill",
    prop: PROPS.quill,
    accessory: NONE,
    name: "Wren Quillby, Wordsmith",

    wait: "waiting on Pip",
  },
  {
    id: "artist",
    role: "Artist",
    color: "#8a64c8",
    shape: "pear",
    aspect: 0.98,
    scale: 1,
    look: "violet, palette",
    prop: PROPS.palette,
    accessory: [
      { d: "M-15 -17 C-16 -28 13 -31 17 -19 C9 -16 -6 -14 -15 -17Z", fill: "dark" },
      { d: "M1 -27 L2 -32", stroke: "dark", w: 1.6 },
    ],
    name: "Vi Smudgely, Paint Slinger",

    wait: "quota",
  },
  {
    id: "tinker",
    role: "Tinker",
    color: "#3d76c4",
    shape: "box",
    aspect: 1.12,
    scale: 1,
    look: "blue, boxy, wrench",
    prop: PROPS.wrench,
    accessory: [{ d: "M-4 -20 V-24 H4 V-20", fill: "metal", stroke: "ink", w: 1 }],
    name: "Bolt McFiddle, Fixer",
    work: "Bolting rooms 2–5 together. Door 3 still sticks.",
    wait: "waiting on Wren",
  },
  {
    id: "tuner",
    role: "Tuner",
    color: "#e2733a",
    shape: "dome",
    aspect: 1.06,
    scale: 1,
    look: "orange, dial",
    prop: PROPS.dial,
    accessory: [
      { d: "M0 -20 L-3 -29", stroke: "dark", w: 1.4 },
      { d: "M-3 -32 a2.6 2.6 0 1 0 0.1 0Z", fill: "thread" },
    ],
    name: "Knobs Ottoline, Tuner",
    work: "Clues bunch up in room 2. Moving the spoon to room 4.",
    wait: "waiting on critics",
  },
  {
    id: "inspector",
    role: "Inspector",
    color: "#3e9a5c",
    shape: "round",
    aspect: 1,
    scale: 1,
    look: "green, round, magnifier",
    prop: PROPS.magnifier,
    accessory: NONE,
    name: "Sage Lookwell, Lore Cop",

    wait: "memory",
  },
  {
    id: "critic",
    role: "Critic",
    color: "#3b404e",
    shape: "capsule",
    aspect: 0.82,
    scale: 1,
    look: "charcoal + persona badge",
    prop: PROPS.clipboard,
    accessory: NONE,
    name: "Grit Harrumph, Speedrunner",
    work: "Won in 41 seconds. That is not a mystery.",
    wait: "quota",
  },
];
export const BOT: Record<BotTypeId, BotType> = Object.fromEntries(
  BOT_TYPES.map((t) => [t.id, t]),
) as Record<BotTypeId, BotType>;

/** What every style component takes. */
export interface BotViewProps {
  type: BotTypeId;
  variant?: number;
  state: BotState;
  name: string;
  size?: number;
  /** Eyes follow the pointer (Interactive story). */
  lookAt?: boolean;
}

/* ---------- states ---------- */
export type BotState =
  | "idle"
  | "blink"
  | "hover"
  | "press"
  | "working"
  | "queued"
  | "needs-you"
  | "sleeping"
  | "hatch"
  | "retire";
export const BOT_STATES: { id: BotState; label: string }[] = [
  { id: "idle", label: "Idle" },
  { id: "blink", label: "Blink" },
  { id: "hover", label: "Hover" },
  { id: "press", label: "Press" },
  { id: "working", label: "Working" },
  { id: "queued", label: "Queued" },
  { id: "needs-you", label: "Needs you" },
  { id: "sleeping", label: "Sleeping" },
  { id: "hatch", label: "Hatch" },
  { id: "retire", label: "Retire" },
];
const STATE_LABEL = Object.fromEntries(BOT_STATES.map((s) => [s.id, s.label])) as Record<
  BotState,
  string
>;
export const ariaLabel = (t: BotType, name: string, s: BotState) =>
  `${name} (${t.role}), ${STATE_LABEL[s].toLowerCase()}`;

/** States that show the name tag. Hatch types it in. */
export const showsTag = (s: BotState) => s === "hover" || s === "press" || s === "hatch";

/* ---------- faces ---------- */
interface Mood {
  eyes: "open" | "closed" | "happy";
  mouth: "smile" | "grin" | "o" | "flat" | "wavy" | "snore";
  brows?: "up" | "focus";
}
export const MOOD: Record<BotState, Mood> = {
  idle: { eyes: "open", mouth: "smile" },
  blink: { eyes: "open", mouth: "smile" },
  hover: { eyes: "open", mouth: "grin" },
  press: { eyes: "happy", mouth: "o" },
  working: { eyes: "open", mouth: "flat", brows: "focus" },
  queued: { eyes: "open", mouth: "wavy" },
  "needs-you": { eyes: "open", mouth: "o", brows: "up" },
  sleeping: { eyes: "closed", mouth: "snore" },
  hatch: { eyes: "happy", mouth: "grin" },
  retire: { eyes: "happy", mouth: "smile" },
};
/** Mouth paths around (0, 0); filled ones are closed shapes. */
export const MOUTH: Record<Mood["mouth"], { d: string; filled: boolean }> = {
  smile: { d: "M-3.6 -0.6 Q0 3 3.6 -0.6", filled: false },
  grin: { d: "M-4.4 -1 Q0 6.4 4.4 -1Z", filled: true },
  o: { d: "M0 -1.6 a2 2.3 0 1 0 0.1 0Z", filled: true },
  flat: { d: "M-2.6 0.8 H2.6", filled: false },
  wavy: { d: "M-3.6 0.8 Q-1.8 -0.8 0 0.8 Q1.8 2.4 3.6 0.8", filled: false },
  snore: { d: "M0 -0.6 a1.3 1.5 0 1 0 0.1 0Z", filled: true },
};
/** Where the eyes and mouth sit on each type (bot space). */
export function face(t: BotType) {
  const low = t.shape === "teardrop" ? 7 : t.shape === "dome" ? 6 : 0;
  return { eyeY: 2 + low, eyeDx: Math.min(9.5, 9 * t.aspect + 0.5), mouthY: 12 + low };
}
/** Resting gaze per state, -1..1 (the pointer overrides it on the Interactive story). */
export const GAZE: Record<BotState, { x: number; y: number }> = {
  idle: { x: 0, y: 0 },
  blink: { x: 0, y: 0 },
  hover: { x: 0, y: -0.3 },
  press: { x: 0, y: 0 },
  working: { x: 0.9, y: 0.2 },
  queued: { x: -0.4, y: -0.9 },
  "needs-you": { x: 0, y: 0.1 },
  sleeping: { x: 0, y: 0 },
  hatch: { x: 0, y: 0 },
  retire: { x: 0, y: 0 },
};

/* ---------- silhouettes ---------- */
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
/** The type's body outline in bot space, clockwise from the top. */
export function outline(t: BotType, n: number): Pt[] {
  const w = halfWidth(t);
  return Array.from({ length: n }, (_, i) => {
    const [x, y] = unit(t.shape, i / n);
    return [x * w, VIEW.cy + y * VIEW.hh];
  });
}
const f = (v: number) => Math.round(v * 100) / 100;
export const polyPath = (p: Pt[]) => `M${p.map(([x, y]) => `${f(x)} ${f(y)}`).join("L")}Z`;
/** Closed Catmull-Rom spline through the points. */
export function smoothPath(p: Pt[]): string {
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
function rng(seed: string) {
  let h = 1779033703;
  for (const ch of seed) h = Math.imul(h ^ ch.charCodeAt(0), 3432918353);
  return () => {
    h = (h + 0x6d2b79f5) | 0;
    let r = Math.imul(h ^ (h >>> 15), 1 | h);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}
/** Pushes each point in or out along its normal from the centre by up to `amp`. */
export function jitter(p: Pt[], amp: number, seed: string): Pt[] {
  const r = rng(seed);
  return p.map(([x, y]) => {
    const dx = x;
    const dy = y - VIEW.cy;
    const len = Math.hypot(dx, dy) || 1;
    const k = (r() * 2 - 1) * amp;
    return [x + (dx / len) * k, y + (dy / len) * k];
  });
}

/* ---------- same-type variants ---------- */
type Accessory = "none" | "sprout" | "bow" | "beanie";
type Pattern = "none" | "dots" | "stripes";
interface Persona {
  id: string;
  label: string;
  color: string;
  glyph: string;
}
const PERSONAS: Persona[] = [
  {
    id: "speedrunner",
    label: "Speedrunner",
    color: "#4f9fd8",
    glyph: "M1 -5 L-3 0.8 H0 L-1 5 L3 -0.8 H0Z",
  },
  {
    id: "pedant",
    label: "Lore Pedant",
    color: "#6f9a3c",
    glyph: "M-4 -3.4 H-0.6 V3.6 H-4Z M0.6 -3.4 H4 V3.6 H0.6Z",
  },
  {
    id: "gremlin",
    label: "Chaos Gremlin",
    color: "#d0559e",
    glyph: "M0 -5 L1.4 -1.4 L5 0 L1.4 1.4 L0 5 L-1.4 1.4 L-5 0 L-1.4 -1.4Z",
  },
];
export interface Variant {
  index: number;
  color: string;
  accessory: Accessory;
  pattern: Pattern;
  persona?: Persona;
}
/** Variant rule: copy 0 is the base. Copy 1 shifts hue −14° and lightens, wears a sprout, spots. Copy 2 shifts
 *  hue +14° and darkens, wears a bow (Critic: beanie), stripes. Silhouette, prop and face never change, so a copy
 *  stays its type. Critics also carry a persona badge per copy. */
export function variantOf(t: BotType, index = 0): Variant {
  const i = ((index % 3) + 3) % 3;
  const color = i === 0 ? t.color : shiftHsl(t.color, i === 1 ? -14 : 14, i === 1 ? 0.07 : -0.08);
  const accessory: Accessory =
    i === 0 ? "none" : i === 1 ? "sprout" : t.id === "critic" ? "beanie" : "bow";
  return {
    index: i,
    color,
    accessory,
    pattern: i === 0 ? "none" : i === 1 ? "dots" : "stripes",
    persona: t.id === "critic" ? PERSONAS[i] : undefined,
  };
}
/** Accessory parts sit on the top of the head (y ≈ -20). */
export function variantAccessory(t: BotType, v: Variant): Part[] {
  const top = t.shape === "teardrop" ? -19 : VIEW.cy - VIEW.hh + 1;
  switch (v.accessory) {
    case "sprout":
      return [
        { d: `M0 ${top} Q-1 ${top - 5} 1 ${top - 8}`, stroke: "dark", w: 1.2 },
        {
          d: `M1 ${top - 7} Q-7 ${top - 12} -8 ${top - 6} Q-3 ${top - 4} 1 ${top - 7}Z`,
          fill: "#5aa35a",
        },
        {
          d: `M1 ${top - 7} Q8 ${top - 13} 9 ${top - 7} Q5 ${top - 4} 1 ${top - 7}Z`,
          fill: "#6db86a",
        },
      ];
    case "bow":
      return [
        {
          d: `M7 ${top + 3} L1 ${top - 2} L2 ${top + 7}Z M7 ${top + 3} L13 ${top - 1} L12 ${top + 8}Z`,
          fill: "thread",
        },
        {
          d: `M7 ${top + 3} m-1.6 0 a1.6 1.6 0 1 0 3.2 0 a1.6 1.6 0 1 0 -3.2 0`,
          fill: "thread",
          stroke: "dark",
          w: 0.6,
        },
      ];
    case "beanie":
      return [
        { d: `M-16 ${top + 6} C-15 ${top - 9} 15 ${top - 9} 16 ${top + 6}Z`, fill: "#c9cdd6" },
        { d: `M-17 ${top + 4} H17 V${top + 8} H-17Z`, fill: "#e6e1d6" },
        { d: `M0 ${top - 8} m-2.5 0 a2.5 2.5 0 1 0 5 0 a2.5 2.5 0 1 0 -5 0`, fill: "#e6e1d6" },
      ];
    default:
      return [];
  }
}

function shiftHsl(hex: string, dh: number, dl: number): string {
  const n = Number.parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let h = 0;
  let s = 0;
  const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h *= 60;
  }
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

/** Copy names for the same-type variants row. */
export const VARIANT_NAMES: Partial<Record<BotTypeId, string[]>> = {
  scribe: ["Wren Quillby, Wordsmith", "Pell Inkpot, Wordsmith", "Mo Scrawlish, Wordsmith"],
  critic: ["Grit Harrumph, Speedrunner", "Prue Footnote, Lore Pedant", "Gub Gremlinson, Chaos"],
};

/* ---------- shared behaviour ---------- */
export const useReduced = useMotionReduced;

/** Random blink every 2–6 s (idle), a steady demo blink (blink column), or nothing. */
export function useBlink(mode: "random" | "demo" | "off"): boolean {
  const [closed, setClosed] = useState(false);
  useEffect(() => {
    if (mode === "off") return;
    let id = 0;
    const next = () => {
      const wait = mode === "demo" ? 1300 : 2000 + Math.random() * 4000;
      id = window.setTimeout(() => {
        setClosed(true);
        id = window.setTimeout(() => {
          setClosed(false);
          next();
        }, 130);
      }, wait);
    };
    next();
    return () => {
      window.clearTimeout(id);
      setClosed(false);
    };
  }, [mode]);
  return closed;
}

/** Types `text` in at ~34 chars/s; with `loop` it holds, then types it again. Reduced motion: instant reveal. */
export function useTypeOn(
  text: string,
  active: boolean,
  reduced: boolean,
  delayMs = 0,
  loop = true,
): string {
  const [n, setN] = useState(reduced ? text.length : 0);
  useEffect(() => {
    if (!active || reduced) {
      setN(text.length);
      return;
    }
    setN(0);
    let i = 0;
    let id = window.setTimeout(function tick() {
      i = i >= text.length + 70 ? 0 : i + 1; // ~2 s hold at the end, then retype
      setN(Math.min(i, text.length));
      if (loop || i < text.length) id = window.setTimeout(tick, 30);
    }, delayMs);
    return () => window.clearTimeout(id);
  }, [text, active, reduced, delayMs, loop]);
  return text.slice(0, n);
}

/** Pupil direction (-1..1). Follows the pointer when `follow`, else rests on `rest`. Springs, no re-renders. */
export function useGaze(
  ref: RefObject<HTMLElement | null>,
  follow: boolean,
  rest: { x: number; y: number },
): { x: MotionValue<number>; y: MotionValue<number> } {
  const x = useMotionValue(rest.x);
  const y = useMotionValue(rest.y);
  useEffect(() => {
    x.set(rest.x);
    y.set(rest.y);
    if (!follow) return;
    const move = (e: PointerEvent) => {
      const r = ref.current?.getBoundingClientRect();
      if (!r) return;
      const dx = e.clientX - (r.left + r.width / 2);
      const dy = e.clientY - (r.top + r.height * 0.45);
      const k = Math.min(1, Math.hypot(dx, dy) / 160) / (Math.hypot(dx, dy) || 1);
      x.set(dx * k);
      y.set(dy * k);
    };
    window.addEventListener("pointermove", move);
    return () => window.removeEventListener("pointermove", move);
  }, [follow, rest.x, rest.y, ref, x, y]);
  const spring = { stiffness: 260, damping: 26 };
  return { x: useSpring(x, spring), y: useSpring(y, spring) };
}

type Anim = TargetAndTransition;
interface Layer {
  initial?: Anim | false;
  animate: Anim;
  transition?: Transition;
}
/** Body motion per state, in two layers: `place` (position, lean, pacing, hatch/retire) and `life` (breathing,
 *  squash). `squash` is the style's material: paper is stiff (low), toys are squishy (high). Transforms only. */
export function bodyMotion(
  s: BotState,
  reduced: boolean,
  squash: number,
): { place: Layer; life: Layer } {
  const still: Layer = {
    initial: false,
    animate: { x: 0, y: 0, rotate: 0, scale: 1, scaleX: 1, scaleY: 1 },
  };
  const k = squash;
  const loop = (duration: number, extra: Transition = {}): Transition => ({
    duration,
    repeat: Number.POSITIVE_INFINITY,
    ease: "easeInOut",
    ...extra,
  });
  if (reduced) {
    const pose: Record<BotState, Anim> = {
      idle: {},
      blink: {},
      hover: { y: -2 },
      press: { scaleY: 0.94 },
      working: { rotate: 5 },
      queued: {},
      "needs-you": {},
      sleeping: { rotate: -4, y: 2 },
      hatch: {},
      retire: {},
    };
    return { place: { initial: false, animate: { ...still.animate, ...pose[s] } }, life: still };
  }
  const phase = Math.random() * 2;
  switch (s) {
    case "idle":
    case "blink":
      return {
        place: still,
        life: {
          animate: { scaleY: [1, 1 + 0.03 * k, 1], scaleX: [1, 1 - 0.015 * k, 1] },
          transition: loop(3.2, { delay: phase }),
        },
      };
    case "hover":
      return {
        place: {
          animate: { y: -2 },
          transition: { type: "spring", visualDuration: 0.35, bounce: 0.4 },
        },
        life: {
          animate: {
            scaleY: [1, 1 - 0.08 * k, 1 + 0.06 * k, 1],
            scaleX: [1, 1 + 0.05 * k, 1 - 0.03 * k, 1],
          },
          transition: { duration: 0.45, ease: "easeOut" },
        },
      };
    case "press":
      return {
        place: {
          animate: { y: [0, 1, -8, 0, 0] },
          transition: {
            duration: 0.55,
            times: [0, 0.18, 0.5, 0.82, 1],
            ease: "easeOut",
            repeat: Number.POSITIVE_INFINITY,
            repeatDelay: 1.4,
          },
        },
        life: {
          animate: {
            scaleY: [1, 1 - 0.12 * k, 1 + 0.08 * k, 1 - 0.07 * k, 1],
            scaleX: [1, 1 + 0.08 * k, 1 - 0.05 * k, 1 + 0.05 * k, 1],
          },
          transition: {
            duration: 0.55,
            times: [0, 0.18, 0.5, 0.82, 1],
            repeat: Number.POSITIVE_INFINITY,
            repeatDelay: 1.4,
          },
        },
      };
    case "working":
      return {
        place: {
          initial: { x: -10, rotate: 0 },
          animate: { x: 0, rotate: 6 },
          transition: { duration: 0.7, ease: [0.23, 1, 0.32, 1] },
        },
        life: {
          animate: { y: [0, -1.5, 0], scaleY: [1, 1 + 0.02 * k, 1] },
          transition: loop(0.7, { delay: phase / 4 }),
        },
      };
    case "queued":
      return {
        place: {
          animate: { x: [-6, 6, 6, -6, -6], scaleX: [1, 1, -1, -1, 1] },
          transition: loop(4, { times: [0, 0.47, 0.5, 0.97, 1], ease: "linear" }),
        },
        life: { animate: { y: [0, -1.5, 0] }, transition: loop(0.45) },
      };
    case "needs-you":
      return {
        place: still,
        life: {
          animate: { y: [0, -3, 0, 0], scaleY: [1, 1 + 0.04 * k, 1 - 0.03 * k, 1] },
          transition: loop(1.6, { times: [0, 0.2, 0.4, 1] }),
        },
      };
    case "sleeping":
      return {
        place: { initial: false, animate: { rotate: -4, y: 2 } },
        life: {
          animate: { scaleY: [1, 1 - 0.035 * k - 0.01, 1], scaleX: [1, 1 + 0.02 * k, 1] },
          transition: loop(4.2, { delay: phase }),
        },
      };
    case "hatch":
      return {
        place: {
          initial: { scale: 0.5, opacity: 0, y: -14 },
          animate: { scale: 1, opacity: 1, y: 0 },
          transition: {
            type: "spring",
            visualDuration: 0.45,
            bounce: 0.35,
            opacity: { duration: 0.12 },
          },
        },
        life: {
          initial: { scaleY: 1, scaleX: 1 },
          animate: {
            scaleY: [1, 1, 1 - 0.14 * k, 1 + 0.05 * k, 1],
            scaleX: [1, 1, 1 + 0.1 * k, 1 - 0.03 * k, 1],
          },
          transition: { duration: 0.8, times: [0, 0.3, 0.45, 0.7, 1] },
        },
      };
    case "retire":
      return {
        place: {
          initial: { y: 0, scale: 1 },
          animate: { y: [0, 0, -5, 70], scale: [1, 1, 0.8, 0.6] },
          transition: {
            duration: 1.8,
            times: [0, 0.55, 0.68, 1],
            ease: ["linear", "easeOut", "easeIn"],
          },
        },
        life: still,
      };
  }
}
/** Retire timing (s): the wave runs until the drop, the hole opens before it and irises closed after. */
export const RETIRE = { waveEnd: 0.95, holeOpen: 0.8, drop: 1.25, holeClose: 1.85 } as const;
