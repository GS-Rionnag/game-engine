/* The face: the part of a bot that moves most often (blink, gaze), so it is split off the static body.
   - <FaceInk> draws brows, cheeks, mouth and closed/happy eyes into the body's SVG. Static: painted once.
   - <BotEyes> is an HTML layer over the body: two ink pupils with a glint. The blink is a CSS scaleY animation on
     the eye band (composited, period and phase seeded per bot); the gaze is a Motion spring writing a transform to the
     pupils (no React render, and no work at all while the eyes rest). */
import type { BotType } from "@ce/contracts";
import { motion, useMotionValue, useSpring, useTransform } from "motion/react";
import { type CSSProperties, useEffect } from "react";
import { blinkTiming, geometry, MOUTH, type Mood, VIEW } from "./bot-look";

const r2 = (v: number) => Math.round(v * 100) / 100;
const INK = { stroke: "var(--cb-face)", fill: "none" } as const;

/** Brows, cheeks, mouth and non-open eyes, in bot space, as few paths as possible (5 at most). */
export function FaceInk({ type, mood }: { type: BotType; mood: Mood }) {
  const { eyeY, eyeDx, mouthY } = geometry(type);
  const sides = [-1, 1] as const;
  const cheeks = sides
    .map((s) => `M${r2(s * eyeDx + s * 3 - 3)} ${r2(eyeY + 5.5)}a3 1.8 0 1 0 6 0a3 1.8 0 1 0 -6 0`)
    .join("");
  const brows = sides
    .map((s) => {
      const x = s * eyeDx;
      if (mood.brows === "up")
        return `M${r2(x - 3)} ${r2(eyeY - 6.8)}Q${r2(x)} ${r2(eyeY - 9)} ${r2(x + 3)} ${r2(eyeY - 7)}`;
      if (mood.brows === "focus")
        return `M${r2(x - 3 * s)} ${r2(eyeY - 6.6)}L${r2(x + 3 * s)} ${r2(eyeY - 4.6)}`;
      return `M${r2(x - 2.4)} ${r2(eyeY - 5.4)}Q${r2(x)} ${r2(eyeY - 6.4)} ${r2(x + 2.4)} ${r2(eyeY - 5.6)}`;
    })
    .join("");
  const shut =
    mood.eyes === "open"
      ? ""
      : sides
          .map((s) => {
            const x = s * eyeDx;
            return mood.eyes === "happy"
              ? `M${r2(x - 2.8)} ${r2(eyeY + 1)}Q${r2(x)} ${r2(eyeY - 2.6)} ${r2(x + 2.8)} ${r2(eyeY + 1)}`
              : `M${r2(x - 3)} ${r2(eyeY - 0.4)}Q${r2(x)} ${r2(eyeY + 2.2)} ${r2(x + 3)} ${r2(eyeY - 0.4)}`;
          })
          .join("");
  const mouth = MOUTH[mood.mouth];
  const grin = MOUTH.grin;
  return (
    <g strokeLinecap="round">
      <path d={cheeks} style={{ fill: "#e46a80", opacity: 0.32 }} />
      <path d={brows} style={{ ...INK, strokeWidth: mood.brows ? 1.3 : 0.8 }} />
      {shut && <path d={shut} style={{ ...INK, strokeWidth: 1.4 }} />}
      <g transform={`translate(0 ${mouthY})`}>
        <path
          className={mood.mouth === "smile" ? "ce-bot__mouth" : undefined}
          d={mouth.d}
          style={{ ...INK, fill: mouth.filled ? "var(--cb-face)" : "none", strokeWidth: 1.3 }}
        />
        {/* Idle bots grin while hovered or focused (CSS swaps the two; no render). */}
        {mood.mouth === "smile" && (
          <path
            className="ce-bot__mouth-hover"
            d={grin.d}
            style={{ ...INK, fill: "var(--cb-face)", strokeWidth: 1.3 }}
          />
        )}
      </g>
    </g>
  );
}

const PUPIL = { rx: 2.4, ry: 2.9 } as const;
/** Pupil travel at full gaze, in bot units. */
const TRAVEL = { x: 1.6, y: 1.4 } as const;
const SPRING = { stiffness: 260, damping: 26 } as const;

interface EyesProps {
  type: BotType;
  /** Seeds the blink so bots never blink in sync. */
  seed: string;
  /** -1..1 per axis; longer vectors are clamped to length 1. */
  gaze: { x: number; y: number };
  blink: boolean;
  reduced: boolean;
}

/** Open eyes as an HTML layer in the art box. Sized in em, with font-size = 1 bot unit (`--u`). */
export function BotEyes({ type, seed, gaze, blink, reduced }: EyesProps) {
  const { eyeY, eyeDx } = geometry(type);
  const len = Math.hypot(gaze.x, gaze.y);
  const k = len > 1 ? 1 / len : 1;
  const gx = gaze.x * k;
  const gy = gaze.y * k;

  const tx = useMotionValue(gx);
  const ty = useMotionValue(gy);
  const sx = useSpring(tx, SPRING);
  const sy = useSpring(ty, SPRING);
  useEffect(() => {
    if (reduced) {
      tx.jump(gx);
      ty.jump(gy);
      sx.jump(gx);
      sy.jump(gy);
    } else {
      tx.set(gx);
      ty.set(gy);
    }
  }, [gx, gy, reduced, tx, ty, sx, sy]);
  const x = useTransform(sx, (v) => `${r2(v * TRAVEL.x)}em`);
  const y = useTransform(sy, (v) => `${r2(v * TRAVEL.y)}em`);

  const padX = 3;
  const padY = 3.5;
  const timing = blinkTiming(seed);
  const band: CSSProperties = {
    left: `${r2(-eyeDx - padX - VIEW.x)}em`,
    top: `${r2(eyeY - padY - VIEW.y)}em`,
    width: `${r2(2 * eyeDx + 2 * padX)}em`,
    height: `${2 * padY}em`,
    ...(blink
      ? ({ "--bp": `${timing.period}s`, "--bd": `${timing.delay}s` } as CSSProperties)
      : null),
  };
  const pupil = (side: -1 | 1): CSSProperties => ({
    left: `${r2(padX - PUPIL.rx + (side > 0 ? 2 * eyeDx : 0))}em`,
    top: `${r2(padY - PUPIL.ry)}em`,
    width: `${2 * PUPIL.rx}em`,
    height: `${2 * PUPIL.ry}em`,
  });
  return (
    <span aria-hidden className="ce-bot__eyes" data-blink={blink || undefined} style={band}>
      <motion.span className="ce-bot__gaze" style={{ x, y }}>
        <span className="ce-bot__pupil" style={pupil(-1)} />
        <span className="ce-bot__pupil" style={pupil(1)} />
      </motion.span>
    </span>
  );
}
