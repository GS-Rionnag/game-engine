/* Burrow bot transitions, each a wrapper around one child bot that plays on mount (replay by changing `key`):
   <FallIn> the Director drops in, <Hatch> a bot pops out of the page, <Retire> waves and sinks through a hole,
   <IrisHole> hops into a hole that irises shut. Same ink-and-wash look as the flights; one clock per component
   (useTimeline), poses are plain functions of nominal seconds, only transform and opacity move. Reduced motion is a
   200 ms crossfade with `onDone` still called. The wrapped bot is expected to share the Ink & wash proportions
   (feet on a ground line 5.8 % above its bottom, pivot at 50 % 94 %). */
import { type MotionValue, motion, useTransform } from "motion/react";
import type { ReactNode } from "react";
import { useMotionReduced } from "../../theme/use-motion-reduced";
import { InkStyles, useTimeline } from "./Flight";
import {
  clamp01,
  easeInOutCubic,
  easeInOutQuad,
  easeInQuad,
  easeOutCubic,
  smoothstep,
  springStep,
  windowed,
} from "./flight-path";

const ORIGIN = "50% 94%";
/** Where the bot's feet are, measured up from the bottom of its box (matches the bot's ground line). */
const GROUND = "5.8%";
/** Clip everything below the ground line, so a bot that sinks is cut off there. Generous on the other sides. */
const CLIP = `inset(-80% -150% ${GROUND} -150%)`;
const REDUCED_TOTAL = 0.28;
const DEFAULT_WASH = "#b8a88c";

interface TransitionProps {
  /** The bot. */
  children: ReactNode;
  /** Seconds before it starts (stagger hatching ≥ 120 ms apart with this). */
  delay?: number;
  /** Speeds the whole thing up. 1 = real time. Tests pass ~10. */
  timeScale?: number;
  /** Watercolour tint for the burst, dust and hole rim: normally the bot's colour. */
  color?: string;
  /** Finished. Always called, also with reduced motion. */
  onDone?: () => void;
}

interface BotPose {
  sx: number;
  sy: number;
  rotate: number;
  /** Translate in px (FallIn). */
  y: number;
  /** Translate in % of the bot's own box. */
  xPct: number;
  yPct: number;
  opacity: number;
}
const REST: BotPose = { sx: 1, sy: 1, rotate: 0, y: 0, xPct: 0, yPct: 0, opacity: 1 };

/** Reduced motion: the bot cross-fades in or out where it stands. */
const fadePose = (v: number, direction: "in" | "out"): BotPose => {
  const f = smoothstep(0, 1, clamp01(v / REDUCED_TOTAL));
  return { ...REST, opacity: direction === "in" ? f : 1 - f };
};

function useBotMotion(pose: MotionValue<BotPose>) {
  return {
    transformOrigin: ORIGIN,
    scaleX: useTransform(pose, (p) => p.sx),
    scaleY: useTransform(pose, (p) => p.sy),
    rotate: useTransform(pose, (p) => p.rotate),
    y: useTransform(pose, (p) => (p.y ? p.y : `${p.yPct}%`)),
    x: useTransform(pose, (p) => `${p.xPct}%`),
    opacity: useTransform(pose, (p) => p.opacity),
  };
}

function Frame({
  behind,
  clip = false,
  children,
}: {
  behind?: ReactNode;
  clip?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="fx" style={{ position: "relative", display: "inline-block" }}>
      <InkStyles />
      {behind}
      {/* The clip sits on a static box: it must not travel with the bot. */}
      <div style={clip ? { clipPath: CLIP } : undefined}>{children}</div>
    </div>
  );
}

/* ---------- the hole ---------- */

const HOLE =
  "M-19 0 C-19 -4.2 -9 -5 0 -4.8 C10 -5 19.5 -3.8 19 0.3 C19 4.4 9 5 -0.5 4.9 C-10 5 -19.2 4.2 -19 0Z";

function Hole({
  scale,
  opacity,
  at = "50%",
  width,
  wash,
}: {
  scale: MotionValue<number>;
  opacity?: MotionValue<number>;
  /** Left edge of its centre, as a CSS length from the bot's left. */
  at?: string;
  /** Width as a share of the bot's width. */
  width: string;
  wash: string;
}) {
  return (
    <div
      aria-hidden
      style={{
        position: "absolute",
        left: at,
        bottom: GROUND,
        width,
        transform: "translate(-50%, 50%)",
        pointerEvents: "none",
      }}
    >
      <motion.svg
        viewBox="-24 -8 48 16"
        style={{ display: "block", width: "100%", overflow: "visible", scale, opacity }}
      >
        <ellipse
          rx="22"
          ry="6.4"
          transform="translate(1 -0.6)"
          style={{ fill: wash, opacity: 0.45 }}
        />
        <path
          d={HOLE}
          fill="none"
          strokeLinecap="round"
          style={{ stroke: "var(--fx-halo)", strokeWidth: 3.6 }}
        />
        <path d={HOLE} style={{ fill: "var(--fx-ink)" }} />
        <path
          d={HOLE}
          fill="none"
          strokeLinecap="round"
          strokeLinejoin="round"
          style={{ stroke: "var(--fx-ink)", strokeWidth: 1.4 }}
        />
        <path
          d="M-15 -1.2 C-8 -3.4 5 -3.6 13 -1.4"
          fill="none"
          strokeLinecap="round"
          style={{ stroke: "var(--fx-graphite)", strokeWidth: 0.8, opacity: 0.8 }}
        />
      </motion.svg>
    </div>
  );
}

/* ---------- Hatch ---------- */

const HATCH_TOTAL = 0.6;

function hatchPose(v: number): BotPose {
  const w = v - 0.04;
  const s = w <= 0 ? 0.05 : 0.05 + 0.95 * springStep(w, 30, 0.5);
  return {
    ...REST,
    // Squat while it swells, tall at the overshoot: the pop of an egg.
    sx: s * (1 - 0.25 * (s - 1)),
    sy: s * (1 + 0.25 * (s - 1)),
    rotate: w > 0 ? 8 * Math.exp(-9 * w) * Math.sin(28 * w) : 0,
    opacity: smoothstep(0.04, 0.1, v),
  };
}

const DROPLETS = Array.from({ length: 7 }, (_, i) => ({
  angle: (i / 7) * Math.PI * 2 + 0.3,
  size: 3 + (i % 3),
  ink: i % 2 === 1,
}));

function Droplet({
  t,
  angle,
  size,
  ink,
  color,
}: {
  t: MotionValue<number>;
  angle: number;
  size: number;
  ink: boolean;
  color: string;
}) {
  const run = useTransform(t, (v) => easeOutCubic(windowed(v, 0.1, 0.45)));
  const x = useTransform(run, (r) => Math.cos(angle) * 36 * r);
  const y = useTransform(run, (r) => Math.sin(angle) * 30 * r + 6 * r);
  const opacity = useTransform(run, (r) => (r <= 0 ? 0 : 1 - r));
  return (
    <motion.span
      style={{
        position: "absolute",
        width: size,
        height: size,
        left: -size / 2,
        top: -size / 2,
        borderRadius: "50%",
        background: ink ? "var(--fx-ink)" : color,
        x,
        y,
        opacity,
      }}
    />
  );
}

/** A pop with a ring burst: the Director "hatches" a bot. Hatching several? Give each a larger `delay`. */
export function Hatch({ children, delay = 0, timeScale = 1, color, onDone }: TransitionProps) {
  const reduced = useMotionReduced();
  const wash = color ?? DEFAULT_WASH;
  const total = reduced ? REDUCED_TOTAL : HATCH_TOTAL;
  const t = useTimeline({ total, delay, timeScale, onDone });
  const pose = useTransform(t, (v) => (reduced ? fadePose(v, "in") : hatchPose(v)));
  const bot = useBotMotion(pose);
  const bloom = useTransform(t, (v) => easeOutCubic(windowed(v, 0, 0.5)));
  const bloomScale = useTransform(bloom, (b) => 0.4 + 1.1 * b);
  const bloomOpacity = useTransform(bloom, (b) => (b <= 0 ? 0 : 0.45 * (1 - b)));
  const ring = useTransform(t, (v) => easeOutCubic(windowed(v, 0.1, 0.4)));
  const ringScale = useTransform(ring, (r) => 0.5 + 1.1 * r);
  const ringOpacity = useTransform(ring, (r) => (r <= 0 ? 0 : 1 - r));
  const burst = (
    <span aria-hidden style={{ position: "absolute", left: "50%", top: "62%" }}>
      <motion.span
        style={{
          position: "absolute",
          width: 56,
          height: 56,
          left: -28,
          top: -28,
          borderRadius: "50%",
          background: wash,
          scale: bloomScale,
          opacity: bloomOpacity,
        }}
      />
      <motion.span
        style={{
          position: "absolute",
          width: 46,
          height: 46,
          left: -23,
          top: -23,
          borderRadius: "50%",
          border: "1.5px solid var(--fx-ink)",
          scale: ringScale,
          opacity: ringOpacity,
        }}
      />
      {DROPLETS.map((d) => (
        <Droplet key={d.angle} t={t} angle={d.angle} size={d.size} ink={d.ink} color={wash} />
      ))}
    </span>
  );
  return (
    <Frame behind={reduced ? undefined : burst}>
      <motion.div style={bot}>{children}</motion.div>
    </Frame>
  );
}

/* ---------- FallIn ---------- */

const FALL_T = 0.26;
const FALL_TOTAL = 0.7;
const FALL_SETTLED = 0.5;

function fallPose(v: number, distance: number): BotPose {
  const g = clamp01(v / FALL_T) ** 2;
  if (v < FALL_T) {
    // Gravity: distance covered goes with the square of time; slightly stretched as it speeds up.
    return {
      ...REST,
      y: -distance * (1 - g),
      sy: 1 + 0.08 * g,
      sx: 1 - 0.04 * g,
      rotate: 3 * (1 - g),
      opacity: smoothstep(0, 0.03, v),
    };
  }
  // Impact squash, then a spring back with a little overshoot.
  const k = springStep(v - FALL_T, 28, 0.32);
  return { ...REST, sy: 0.74 + 0.26 * k, sx: 1.2 - 0.2 * k };
}

function Dust({ t, side, color }: { t: MotionValue<number>; side: 1 | -1; color: string }) {
  const u = useTransform(t, (v) => windowed(v, FALL_T, 0.3));
  const x = useTransform(u, (r) => side * (10 + 28 * easeOutCubic(r)));
  const opacity = useTransform(u, (r) => (r <= 0 ? 0 : 0.5 * (1 - r)));
  const scale = useTransform(u, (r) => 0.6 + 0.8 * r);
  return (
    <motion.span
      style={{
        position: "absolute",
        left: "50%",
        bottom: GROUND,
        width: 14,
        height: 9,
        marginLeft: -7,
        marginBottom: -3,
        borderRadius: "50%",
        background: color,
        x,
        opacity,
        scale,
      }}
    />
  );
}

interface FallInProps extends TransitionProps {
  /** How far above its resting place it starts, in px (to the top edge of the stage). */
  distance?: number;
  /** It has settled: a good moment to blink the bot (its own "blink" state), then `onDone`. */
  onSettle?: () => void;
}

/** The Director falls in from the top edge: fall → squash on land → settle (`onSettle`) → blink window (~700 ms). */
export function FallIn({
  children,
  distance = 240,
  delay = 0,
  timeScale = 1,
  color,
  onSettle,
  onDone,
}: FallInProps) {
  const reduced = useMotionReduced();
  const wash = color ?? DEFAULT_WASH;
  const total = reduced ? REDUCED_TOTAL : FALL_TOTAL;
  const settleAt = reduced ? REDUCED_TOTAL : FALL_SETTLED;
  const t = useTimeline({
    total,
    delay,
    timeScale,
    marks: [{ at: settleAt, run: () => onSettle?.() }],
    onDone,
  });
  const pose = useTransform(t, (v) => (reduced ? fadePose(v, "in") : fallPose(v, distance)));
  const bot = useBotMotion(pose);
  const shadowScale = useTransform(t, (v) => 0.5 + 0.5 * clamp01(v / FALL_T) ** 2);
  const shadowOpacity = useTransform(t, (v) => 0.35 * smoothstep(0, FALL_T, v));
  const behind = reduced ? undefined : (
    <>
      <div
        aria-hidden
        style={{
          position: "absolute",
          left: "50%",
          bottom: GROUND,
          width: "70%",
          height: 8,
          marginLeft: "-35%",
          marginBottom: -4,
        }}
      >
        <motion.span
          style={{
            display: "block",
            width: "100%",
            height: "100%",
            borderRadius: "50%",
            background: "var(--fx-ink)",
            scale: shadowScale,
            opacity: shadowOpacity,
          }}
        />
      </div>
      <Dust t={t} side={-1} color={wash} />
      <Dust t={t} side={1} color={wash} />
    </>
  );
  return (
    <Frame behind={behind}>
      <motion.div style={bot}>{children}</motion.div>
    </Frame>
  );
}

/* ---------- Retire ---------- */

const RETIRE_TOTAL = 1.5;

function retirePose(v: number): BotPose {
  const wave = windowed(v, 0.05, 0.65);
  const shrink = easeInOutCubic(windowed(v, 0.6, 0.55));
  const drop = easeInQuad(windowed(v, 0.82, 0.4));
  const crouch = Math.sin(Math.PI * windowed(v, 0.68, 0.16));
  const s = 1 - 0.4 * shrink;
  return {
    ...REST,
    // A goodbye wave as two swings of the whole body, eased in and out so it starts and ends upright.
    rotate: 10 * Math.sin(2 * Math.PI * 2 * wave) * Math.sin(Math.PI * wave),
    sx: s * (1 + 0.05 * crouch),
    sy: s * (1 - 0.08 * crouch),
    yPct: 105 * drop,
    opacity: v >= 1.22 ? 0 : 1,
  };
}

/** Waves, shrinks and falls through a small hole that closes behind it. */
export function Retire({ children, delay = 0, timeScale = 1, color, onDone }: TransitionProps) {
  const reduced = useMotionReduced();
  const wash = color ?? DEFAULT_WASH;
  const total = reduced ? REDUCED_TOTAL : RETIRE_TOTAL;
  const t = useTimeline({ total, delay, timeScale, onDone });
  const pose = useTransform(t, (v) => (reduced ? fadePose(v, "out") : retirePose(v)));
  const bot = useBotMotion(pose);
  const holeScale = useTransform(t, (v) => {
    const open = springStep(v - 0.45, 24, 0.6);
    return Math.max(0, open * (1 - easeInOutCubic(windowed(v, 1.15, 0.3))));
  });
  return (
    <Frame
      clip={!reduced}
      behind={reduced ? undefined : <Hole scale={holeScale} width="72%" wash={wash} />}
    >
      <motion.div style={bot}>{children}</motion.div>
    </Frame>
  );
}

/* ---------- IrisHole ---------- */

const IRIS_TOTAL = 0.98;

function irisPose(v: number, dx: number): BotPose {
  const hop = windowed(v, 0.12, 0.42);
  const drop = easeInQuad(windowed(v, 0.55, 0.2));
  const anticipate = Math.sin(Math.PI * windowed(v, 0.04, 0.1));
  const land = Math.sin(Math.PI * windowed(v, 0.54, 0.08));
  const sy = 1 - 0.12 * anticipate + 0.06 * Math.sin(Math.PI * hop) - 0.1 * land;
  const s = 1 - 0.3 * drop;
  return {
    ...REST,
    xPct: dx * 100 * easeInOutQuad(hop),
    yPct: -24 * Math.sin(Math.PI * hop) + 105 * drop,
    sx: s * (1 + (1 - sy) * 0.6),
    sy: s * sy,
    opacity: v >= 0.76 ? 0 : 1,
  };
}

interface IrisHoleProps extends TransitionProps {
  /** Where the hole is, in bot-widths to the right (negative = left). */
  dx?: number;
}

/** The bot hops into a hole beside it, drops in, and the hole irises closed behind it. */
export function IrisHole({
  children,
  dx = 1,
  delay = 0,
  timeScale = 1,
  color,
  onDone,
}: IrisHoleProps) {
  const reduced = useMotionReduced();
  const wash = color ?? DEFAULT_WASH;
  const total = reduced ? REDUCED_TOTAL : IRIS_TOTAL;
  const t = useTimeline({ total, delay, timeScale, onDone });
  const pose = useTransform(t, (v) => (reduced ? fadePose(v, "out") : irisPose(v, dx)));
  const bot = useBotMotion(pose);
  const holeScale = useTransform(t, (v) => {
    const open = springStep(v, 26, 0.62);
    return Math.max(0, open * (1 - easeInOutCubic(windowed(v, 0.72, 0.23))));
  });
  return (
    <Frame
      clip={!reduced}
      behind={
        reduced ? undefined : (
          <Hole scale={holeScale} at={`calc(50% + ${dx * 100}%)`} width="72%" wash={wash} />
        )
      }
    >
      <motion.div style={bot}>{children}</motion.div>
    </Frame>
  );
}
