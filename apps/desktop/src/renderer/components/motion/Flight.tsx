/* Burrow flights: a folded note, a paper plane on a dashed thread, an envelope dropped at someone's feet.
   Drawn in the "Ink & wash" bot style (wobbly ink line over a watercolour wash that bleeds past it, on cream paper).
   One MotionValue (`t`, nominal seconds) drives everything; poses are pure functions of it (flight-path.ts), and only
   transform and opacity move, plus the thread's stroke reveal. Unmounting stops the animation without callbacks, and
   changing `from`/`to` mid-flight retargets the curve without restarting. */
import { animate, type MotionValue, motion, useMotionValue, useTransform } from "motion/react";
import { type ReactNode, useEffect, useId, useMemo, useRef } from "react";
import { useMotionReduced } from "../../theme/use-motion-reduced";
import {
  createFlightPath,
  defaultArc,
  FLIGHT_TIMING,
  type FlightKind,
  flightPose,
  MUTE_AT,
  MUTED_TIMING,
  type Point,
  pointAt,
  REDUCED_TIMING,
  smoothstep,
  toSvgPath,
} from "./flight-path";

/* ---------- shared ink look ---------- */

const INK_CSS = `
.fx{--fx-ink:#1f2433;--fx-halo:transparent;--fx-paper:#fffaf0;--fx-graphite:#5b6170}
[data-theme="dark"] .fx,.fx[data-theme="dark"]{--fx-halo:rgba(238,234,224,.6)}
`;

/** Injects the shared ink variables (`.fx`) once. Render it inside anything that uses `Inked`. */
export function InkStyles() {
  return (
    <style href="burrow-ink" precedence="default">
      {INK_CSS}
    </style>
  );
}

/** One hand-inked shape: a pale halo (dark theme only), paper, a watercolour wash offset past the line, the line. */
export function Inked({
  d,
  fill = "var(--fx-paper)",
  wash,
  width = 1.3,
}: {
  d: string;
  fill?: string;
  wash?: string;
  width?: number;
}) {
  return (
    <g>
      <path
        d={d}
        fill="none"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--fx-halo)", strokeWidth: width + 2.2 }}
      />
      <path d={d} style={{ fill }} />
      {wash && <path d={d} transform="translate(0.9 -0.7)" style={{ fill: wash, opacity: 0.62 }} />}
      <path
        d={d}
        fill="none"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--fx-ink)", strokeWidth: width }}
      />
    </g>
  );
}

/* ---------- timeline ---------- */

export interface TimelineMark {
  /** Nominal seconds into the timeline. Pass marks sorted by `at`. */
  at: number;
  run: () => void;
}

/**
 * The one clock behind every primitive here: a MotionValue running 0 → `total` (nominal seconds) after `delay`.
 * `timeScale` speeds the run up (tests use ~10); marks fire once as it passes them, then `onDone`. Re-running with
 * new inputs stops the previous run first; unmounting stops it silently.
 */
export function useTimeline({
  total,
  delay = 0,
  timeScale = 1,
  marks,
  onDone,
}: {
  total: number;
  delay?: number;
  timeScale?: number;
  marks?: readonly TimelineMark[];
  onDone?: () => void;
}): MotionValue<number> {
  const t = useMotionValue(0);
  const latest = useRef({ marks, onDone });
  latest.current = { marks, onDone };
  useEffect(() => {
    t.set(0);
    let next = 0;
    const stopWatching = t.on("change", (v) => {
      const list = latest.current.marks ?? [];
      while (next < list.length && v >= (list[next]?.at ?? Number.POSITIVE_INFINITY)) {
        list[next]?.run();
        next += 1;
      }
    });
    const run = animate(t, total, {
      duration: total / timeScale,
      delay: delay / timeScale,
      ease: "linear",
      onComplete: () => latest.current.onDone?.(),
    });
    return () => {
      stopWatching();
      run.stop();
    };
  }, [t, total, delay, timeScale]);
  return t;
}

/* ---------- glyphs (centred on 0,0) ---------- */

const NOTE_OPEN =
  "M-11 -14 C-4 -15.2 5 -13.8 11.5 -14.5 C12.4 -5 11.2 5 12 14.6 C4 15.6 -5 14 -11.5 15 C-12.3 5 -10.8 -4 -11 -14Z";
const NOTE_SCRIBBLES = [
  "M-7 -8 C-2 -9 3 -7.6 7 -8.4",
  "M-7 -2 C-1 -3 4 -1.6 7.4 -2.4",
  "M-7 4 C-3 3.2 1 4.6 4 3.8",
];
const NOTE_FOLDED =
  "M-8 -5.4 C-2 -6.4 4 -5.2 8.4 -5.8 C9 -1 8.4 3 8.6 5.6 C2 6.4 -3 5.2 -8.4 6 C-8.8 2 -8 -2 -8 -5.4Z";
const PLANE_TOP = "M14 0.4 C5 -2.5 -4 -5.6 -12 -7.6 C-9.6 -4 -6.6 -1.2 -4.4 1 C1 0.9 8 0.7 14 0.4Z";
const PLANE_LOW = "M14 0.4 C8 0.8 1 1 -4.4 1 C-5.6 3.6 -7 5.8 -8.6 7.6 C-1 4.4 7 2.2 14 0.4Z";
const ENVELOPE_BODY =
  "M-11 -7 C-3 -8 4 -6.8 11 -7.5 C11.8 -2 11.2 3 11 7.5 C3 8.2 -4 7 -11 7.6 C-11.6 3 -10.8 -2 -11 -7Z";
const ENVELOPE_FLAP = "M-10.6 -6.6 C-6 -2.2 -2.6 0.8 0.2 1.4 C3 0.7 6.2 -2.2 10.8 -7";
const PUFF_CLOUD =
  "M-14 2 C-17 -6 -6 -12 0 -9 C5 -14 16 -9 14 -1 C18 4 10 9 3 7 C-3 10 -12 8 -14 2Z";

const glyphBox = { position: "absolute", left: -25, top: -25, overflow: "visible" } as const;
const WASH: Record<FlightKind, string> = {
  note: "#9cc3d8",
  plane: "#b4d6a8",
  envelope: "#e8b0a4",
};

function Glyph({ children }: { children: ReactNode }) {
  return (
    <svg viewBox="-20 -20 40 40" width="50" height="50" aria-hidden style={glyphBox}>
      {children}
    </svg>
  );
}

/* ---------- Flight ---------- */

export interface FlightProps {
  /** Start and end in px, in the coordinate space of the nearest positioned ancestor. */
  from: Point;
  to: Point;
  kind: FlightKind;
  /** A muted thread: the flight stalls halfway, a "shh" puff blooms, the thing drops. `onArrive` never fires. */
  muted?: boolean;
  /** Watercolour wash, normally the recipient's colour. */
  color?: string;
  /** Peak height of the curve in px. Defaults to a quarter of the distance, between 14 and 96. */
  arc?: number;
  /** Seconds to wait before it starts (stagger several flights with this). */
  delay?: number;
  /** Speeds the whole thing up. 1 = real time. Tests pass ~10. */
  timeScale?: number;
  /** The moment it lands (a note's task can start typing). Not called for a muted flight. */
  onArrive?: () => void;
  /** Everything finished: the thing has gone. Always called, including with reduced motion and when muted. */
  onDone?: () => void;
}

export function Flight({
  from,
  to,
  kind,
  muted = false,
  color,
  arc,
  delay = 0,
  timeScale = 1,
  onArrive,
  onDone,
}: FlightProps) {
  const reduced = useMotionReduced();
  const uid = useId().replace(/:/g, "");
  const wash = color ?? WASH[kind];
  const lift = kind === "envelope" ? 1.5 : 1;
  const path = useMemo(() => {
    const dist = Math.hypot(to.x - from.x, to.y - from.y);
    return createFlightPath(from, to, { arc: arc ?? defaultArc(dist) * lift });
  }, [from, to, arc, lift]);
  const pathRef = useRef(path);
  pathRef.current = path;

  const onArriveRef = useRef(onArrive);
  onArriveRef.current = onArrive;
  const timing = reduced ? REDUCED_TIMING : FLIGHT_TIMING[kind];
  const total = muted && !reduced ? MUTED_TIMING.total : timing.total;
  // A muted flight never arrives (reduced or not).
  const arriveAt = muted ? undefined : timing.arriveAt;
  const marks = useMemo<TimelineMark[]>(
    () =>
      arriveAt === undefined ? [] : [{ at: arriveAt * total, run: () => onArriveRef.current?.() }],
    [arriveAt, total],
  );

  const t = useTimeline({ total, delay, timeScale, marks, onDone });
  const pose = useTransform(t, (v) =>
    flightPose(kind, pathRef.current, v / total, { muted, reduced }),
  );
  const x = useTransform(pose, (s) => s.x);
  const y = useTransform(pose, (s) => s.y);
  const rotate = useTransform(pose, (s) => s.rotate);
  const scaleX = useTransform(pose, (s) => s.scaleX);
  const scaleY = useTransform(pose, (s) => s.scaleY);
  const opacity = useTransform(pose, (s) => s.opacity);
  const openOpacity = useTransform(pose, (s) => 1 - smoothstep(0.35, 0.75, s.fold));
  const openScale = useTransform(pose, (s) => 1 - 0.5 * s.fold);
  const foldedOpacity = useTransform(pose, (s) => smoothstep(0.25, 0.65, s.fold));
  const foldedScale = useTransform(pose, (s) => 0.8 + 0.2 * s.fold);
  const thread = useTransform(pose, (s) => s.thread);
  const threadOpacity = useTransform(pose, (s) => s.threadOpacity);
  const shadow = useTransform(pose, (s) => s.shadow);
  const puffOpacity = useTransform(pose, (s) => Math.sin(Math.PI * s.puff) ** 0.7);
  const puffScale = useTransform(pose, (s) => 0.55 + 0.6 * smoothstep(0, 0.6, s.puff));
  const puffRise = useTransform(pose, (s) => -26 - 12 * s.puff);

  const mid = pointAt(path, MUTE_AT);
  // The reveal mask covers the whole curve plus a margin.
  const xs = [path.from.x, path.c1.x, path.c2.x, path.to.x];
  const ys = [path.from.y, path.c1.y, path.c2.y, path.to.y];
  const box = {
    x: Math.min(...xs) - 16,
    y: Math.min(...ys) - 16,
    width: Math.max(...xs) - Math.min(...xs) + 32,
    height: Math.max(...ys) - Math.min(...ys) + 32,
  };
  const d = toSvgPath(path);
  const showThread = kind === "plane" && !reduced;
  const showPuff = muted;

  return (
    <div
      className="fx"
      aria-hidden
      data-kind={kind}
      style={{ position: "absolute", inset: 0, pointerEvents: "none", overflow: "visible" }}
    >
      <InkStyles />
      {showThread && (
        <motion.svg
          width="1"
          height="1"
          style={{
            position: "absolute",
            left: 0,
            top: 0,
            overflow: "visible",
            opacity: threadOpacity,
          }}
        >
          <defs>
            <mask id={`${uid}m`} maskUnits="userSpaceOnUse" {...box}>
              <motion.path
                d={d}
                fill="none"
                strokeLinecap="butt"
                style={{ stroke: "#fff", strokeWidth: 10, pathLength: thread }}
              />
            </mask>
          </defs>
          <path
            d={d}
            fill="none"
            mask={`url(#${uid}m)`}
            strokeLinecap="round"
            strokeDasharray="3.5 5.5"
            style={{ stroke: "var(--w-thread, #c3242e)", strokeWidth: 1.4 }}
          />
        </motion.svg>
      )}
      {kind === "envelope" && !muted && (
        <motion.svg
          width="1"
          height="1"
          style={{
            position: "absolute",
            left: to.x,
            top: to.y + 9,
            overflow: "visible",
            opacity: shadow,
          }}
        >
          <ellipse rx="11" ry="3" style={{ fill: "var(--fx-ink)" }} />
        </motion.svg>
      )}
      {showPuff && (
        <div style={{ position: "absolute", left: mid.x, top: mid.y }}>
          <motion.svg
            viewBox="-20 -16 40 32"
            width="48"
            height="38"
            style={{
              position: "absolute",
              left: -24,
              top: -19,
              overflow: "visible",
              opacity: puffOpacity,
              scale: puffScale,
              y: puffRise,
            }}
          >
            <Inked d={PUFF_CLOUD} fill="var(--fx-paper)" wash={wash} width={1.1} />
            <text
              y="3"
              textAnchor="middle"
              style={{ fill: "var(--fx-ink)", font: "italic 600 10.5px var(--font-text)" }}
            >
              shh
            </text>
          </motion.svg>
        </div>
      )}
      <motion.div
        style={{
          position: "absolute",
          left: 0,
          top: 0,
          width: 0,
          height: 0,
          x,
          y,
          rotate,
          scaleX,
          scaleY,
          opacity,
        }}
      >
        {kind === "note" && (
          <>
            <motion.div
              style={{ position: "absolute", inset: 0, opacity: openOpacity, scale: openScale }}
            >
              <Glyph>
                <Inked d={NOTE_OPEN} wash={wash} />
                {NOTE_SCRIBBLES.map((s) => (
                  <path
                    key={s}
                    d={s}
                    fill="none"
                    strokeLinecap="round"
                    style={{ stroke: "var(--fx-graphite)", strokeWidth: 0.9 }}
                  />
                ))}
              </Glyph>
            </motion.div>
            <motion.div
              style={{ position: "absolute", inset: 0, opacity: foldedOpacity, scale: foldedScale }}
            >
              <Glyph>
                <Inked d={NOTE_FOLDED} wash={wash} />
                <path
                  d="M-0.5 -5.8 C0.4 -1 -0.4 3 0.2 6"
                  fill="none"
                  strokeLinecap="round"
                  style={{ stroke: "var(--fx-ink)", strokeWidth: 0.9 }}
                />
                <circle r="1.5" cy="0.2" style={{ fill: "var(--w-thread, #c3242e)" }} />
              </Glyph>
            </motion.div>
          </>
        )}
        {kind === "plane" && (
          <Glyph>
            <Inked d={PLANE_LOW} fill={wash} width={1.2} />
            <Inked d={PLANE_TOP} wash={wash} width={1.2} />
            {["M-2 2.4 l-2 3", "M2 1.8 l-2 3.2"].map((s) => (
              <path
                key={s}
                d={s}
                fill="none"
                strokeLinecap="round"
                style={{ stroke: "var(--fx-ink)", strokeWidth: 0.7, opacity: 0.7 }}
              />
            ))}
          </Glyph>
        )}
        {kind === "envelope" && (
          <Glyph>
            <Inked d={ENVELOPE_BODY} wash={wash} />
            <path
              d={ENVELOPE_FLAP}
              fill="none"
              strokeLinecap="round"
              strokeLinejoin="round"
              style={{ stroke: "var(--fx-ink)", strokeWidth: 1.1 }}
            />
            <circle cy="1.6" r="1.7" style={{ fill: "var(--w-thread, #c3242e)" }} />
          </Glyph>
        )}
      </motion.div>
    </div>
  );
}
