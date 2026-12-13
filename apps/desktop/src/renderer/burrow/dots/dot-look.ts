/* Per-role looks for Dots (particle-swarm agents). Pure data and functions: no DOM, no three.js.

   A role is told apart three ways, never by colour alone: its colour, its particle grain (round, square, spark,
   diamond, ring) and the symbol its swarm builds while working. Same-role copies shift shade and wear a small trait.
   Amber is reserved for "needs you" (DESIGN.md cue standby), so no role uses it. */
import type { BotType } from "@ce/contracts";
import type { BotState } from "../bots/bot-look";
import type { GlyphId } from "./dot-shapes";

/** A Dot's state is its bot's state (the endings `done` and `failed` included). */
export type DotState = BotState;

export type Grain = "round" | "square" | "spark" | "diamond" | "ring";
/** Shader ids. 5 is the floor shadow, which no role uses. */
export const GRAIN_ID: Record<Grain, number> = {
  round: 0,
  square: 1,
  spark: 2,
  diamond: 3,
  ring: 4,
};

export interface DotLook {
  label: string;
  /** Particle colour on the light theme (crisp, saturated) and the dark theme (lighter, it glows). */
  light: string;
  dark: string;
  grain: Grain;
  /** The role icon the Dot wears above its head, held still. */
  icon: GlyphId;
  /** What that icon becomes and plays while working (often the icon itself, animated). */
  work: GlyphId;
  /** Body radius multiplier (the Director is larger). */
  scale: number;
}

export const DOT_LOOKS: Partial<Record<BotType, DotLook>> = {
  director: {
    label: "Director",
    light: "#2b3042",
    dark: "#f3eee2",
    grain: "round",
    icon: "crown",
    work: "crown",
    scale: 1.4,
  },
  archivist: {
    label: "Archivist",
    light: "#14877f",
    dark: "#5fe0d2",
    grain: "round",
    icon: "book",
    work: "book",
    scale: 1,
  },
  designer: {
    label: "Designer",
    light: "#4651c4",
    dark: "#a3abff",
    grain: "diamond",
    icon: "layout",
    work: "layout",
    scale: 1,
  },
  coder: {
    label: "Coder",
    light: "#1f6fe0",
    dark: "#74b6ff",
    grain: "square",
    icon: "code",
    work: "window",
    scale: 1,
  },
  artist: {
    label: "Artist",
    light: "#8646cf",
    dark: "#cfa6ff",
    grain: "round",
    icon: "brush",
    work: "brush",
    scale: 1,
  },
  sound: {
    label: "Sound",
    light: "#c23b8c",
    dark: "#ff92d4",
    grain: "ring",
    icon: "wave",
    work: "wave",
    scale: 1,
  },
  scribe: {
    label: "Scribe",
    light: "#cc4a64",
    dark: "#ffa3b4",
    grain: "diamond",
    icon: "lines",
    work: "lines",
    scale: 1,
  },
  inspector: {
    label: "Inspector",
    light: "#24894a",
    dark: "#74e6a0",
    grain: "round",
    icon: "magnifier",
    work: "magnifier",
    scale: 1,
  },
  builder: {
    label: "Builder",
    light: "#6b8a0c",
    dark: "#cdf25e",
    grain: "square",
    icon: "hammer",
    work: "hammer",
    scale: 1,
  },
  tester: {
    label: "Tester",
    light: "#0a87a8",
    dark: "#62dcff",
    grain: "spark",
    icon: "gamepad",
    work: "gamepad",
    scale: 1,
  },
  critic: {
    label: "Critic",
    light: "#454b5c",
    dark: "#cdd3e1",
    grain: "round",
    icon: "star",
    work: "star",
    scale: 1,
  },
};

const FALLBACK: Omit<DotLook, "label"> = {
  light: "#6c7386",
  dark: "#b6bccb",
  grain: "round",
  icon: "ellipsis",
  work: "ellipsis",
  scale: 1,
};
const titleCase = (id: string) =>
  id
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
const FALLBACKS = new Map<string, DotLook>();
/** The defined look, else a neutral grey Dot with a "…" symbol, labelled after the type id ("planner" → "Planner"). */
export function dotLookOf(type: BotType): DotLook {
  const hit = DOT_LOOKS[type];
  if (hit) return hit;
  let fb = FALLBACKS.get(type);
  if (!fb) {
    fb = { ...FALLBACK, label: titleCase(type) };
    FALLBACKS.set(type, fb);
  }
  return fb;
}

/** Reserved signal colours (DESIGN.md tokens), per theme. */
export const SIGNAL_COLOURS = {
  needsYou: { light: "#b5730a", dark: "#f2b33d" },
  go: { light: "#1e9e5a", dark: "#45d483" },
  danger: { light: "#b23a0e", dark: "#ff8a5b" },
  thread: { light: "#c3242e", dark: "#f0525a" },
  eye: { light: "#1c2130", dark: "#ffffff" },
} as const;

const STATE_LABEL: Record<DotState, string> = {
  idle: "idle",
  working: "working",
  queued: "queued",
  "needs-you": "needs you",
  sleeping: "sleeping",
  hatching: "hatching",
  retiring: "retiring",
  done: "done",
  failed: "failed",
};
/** "Pip Hollyworth, Coder, working" · "Wren Quillby, Scribe lead, queued: waiting on Pip". */
export function dotLabel(o: {
  type: BotType;
  name: string;
  state: DotState;
  role?: string;
  lead?: boolean;
  waitReason?: string;
}): string {
  const role = `${o.role?.trim() || dotLookOf(o.type).label}${o.lead ? " lead" : ""}`;
  const wait = o.state === "queued" && o.waitReason?.trim() ? `: ${o.waitReason.trim()}` : "";
  return `${o.name}, ${role}, ${STATE_LABEL[o.state]}${wait}`;
}

/* ---------- same-role copies ---------- */

export type Trait = "none" | "antenna" | "tuft" | "orbit";
export interface DotVariant {
  /** Hue shift (degrees) and lightness shift (0..1) from the role colour. */
  dh: number;
  dl: number;
  trait: Trait;
}
const TONES: readonly (readonly [number, number])[] = [
  [0, 0],
  [-12, 0.06],
  [12, -0.07],
  [0, 0.11],
];
const TRAITS: readonly Trait[] = ["none", "antenna", "tuft", "orbit"];
/** Copy 0 is the base. Tone and trait cycle every 4, offset so 16 copies differ before a repeat. */
export function dotVariantOf(index: number): DotVariant {
  const n = Math.max(0, Math.floor(Number.isFinite(index) ? index : 0));
  const [dh, dl] = TONES[n % 4] ?? [0, 0];
  return { dh, dl, trait: TRAITS[(n + Math.floor(n / 4)) % 4] ?? "none" };
}

/* ---------- colour ---------- */

export type Rgb = [number, number, number];
/** "#rrggbb" → sRGB 0..1. */
export function hexRgb(hex: string): Rgb {
  const n = Number.parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}
/** Shift an sRGB colour's hue (degrees) and lightness (0..1) in HSL. */
export function shiftRgb([r, g, b]: Rgb, dh: number, dl: number): Rgb {
  if (dh === 0 && dl === 0) return [r, g, b];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h *= 60;
  }
  h = (((h + dh) % 360) + 360) % 360;
  l = Math.min(0.94, Math.max(0.06, l + dl));
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const [r1, g1, b1] =
    h < 60
      ? [c, x, 0]
      : h < 120
        ? [x, c, 0]
        : h < 180
          ? [0, c, x]
          : h < 240
            ? [0, x, c]
            : h < 300
              ? [x, 0, c]
              : [c, 0, x];
  return [r1 + m, g1 + m, b1 + m];
}
