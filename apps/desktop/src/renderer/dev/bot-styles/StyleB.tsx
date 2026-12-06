/* Style B, "Ink & wash": a hand-inked wobbly line over a watercolour wash that bleeds past it, pencil hatching on
   the shadow side, stick arms. Matches the board's pencil → ink. While working, the line boils (three takes). */
import { motion, useTransform } from "motion/react";
import { useId, useMemo, useRef } from "react";
import {
  ariaLabel,
  BOT,
  type BotViewProps,
  bodyMotion,
  face,
  GAZE,
  halfWidth,
  jitter,
  MOOD,
  MOUTH,
  outline,
  type Part,
  RETIRE,
  showsTag,
  smoothPath,
  svgWidth,
  useBlink,
  useGaze,
  useReduced,
  useTypeOn,
  VIEW,
  VIEWBOX,
  variantAccessory,
  variantOf,
} from "./catalogue";

const CSS = `
.bs-b{--b-ink:#1f2433;--b-line:#1f2433;--b-halo:transparent;--b-floor:rgba(31,36,51,.16);--b-bubble:rgba(255,255,255,.72);--b-graphite:#5b6170}
[data-theme="dark"] .bs-b,.bs-b[data-theme="dark"]{--b-line:#8a92a8;--b-halo:rgba(238,234,224,.6);--b-floor:rgba(0,0,0,.45);--b-bubble:var(--ce-surface-raised);--b-graphite:#3a4058}
.bs-b-boil>*{opacity:0;animation:bs-b-boil .36s steps(1) infinite}
.bs-b-boil>:nth-child(2){animation-delay:-.12s}.bs-b-boil>:nth-child(3){animation-delay:-.24s}
@keyframes bs-b-boil{0%{opacity:1}33.4%{opacity:0}}
.bs-b-bubble{position:absolute;left:50%;bottom:70%;width:130px;margin-left:-65px;padding:8px 11px 12px;color:var(--ce-text);font:italic 400 11.5px/1.32 var(--font-text);text-wrap:pretty}
.bs-b-tag{position:absolute;left:50%;top:94%;transform:translateX(-50%);display:flex;flex-direction:column;align-items:center;white-space:nowrap;color:var(--ce-text);font:italic 500 12px/1.2 var(--font-text)}
.bs-b-tag small{font:400 9.5px/1.3 var(--font-ui);font-style:normal;color:var(--ce-text-muted)}
`;
const WOBBLE_BOX =
  "M3 4 C30 1 70 3 97 2 C99 20 98 40 97 50 C70 52 40 49 30 51 L18 60 L20 51 C12 51 6 52 2 50 C1 35 3 18 3 4Z";

function wash(ink: Part["fill"] | Part["stroke"], body: string): string {
  switch (ink) {
    case "paper":
      return "#fffaf0";
    case "wood":
      return "#d6a46c";
    case "metal":
      return "#b9c1cf";
    case "ink":
    case "dark":
      return "var(--b-ink)";
    case "thread":
      return "var(--w-thread)";
    case "glass":
      return "rgba(200,228,238,.6)";
    case "body":
      return body;
    default:
      return ink ?? "none";
  }
}
/** Ink parts: the wash sits slightly off the line, the line is drawn twice like a quick pen. */
function InkParts({ parts, body }: { parts: Part[]; body: string }) {
  return (
    <>
      {parts.map((p) => (
        <g key={p.d}>
          {p.fill && (
            <path
              d={p.d}
              transform="translate(0.7 -0.5)"
              fillRule="evenodd"
              style={{ fill: wash(p.fill, body), opacity: 0.88 }}
            />
          )}
          <path
            d={p.d}
            fill="none"
            strokeLinecap="round"
            strokeLinejoin="round"
            style={{
              stroke: p.fill && !p.stroke ? "var(--b-ink)" : wash(p.stroke, body),
              strokeWidth: (p.w ?? 1) * 0.95,
            }}
          />
        </g>
      ))}
    </>
  );
}

export function StyleB({
  type,
  variant = 0,
  state,
  name,
  size = 64,
  lookAt = false,
}: BotViewProps) {
  const t = BOT[type];
  const v = variantOf(t, variant);
  const uid = useId().replace(/:/g, "");
  const reduced = useReduced();
  const ref = useRef<HTMLDivElement>(null);
  const px = svgWidth(t, size);
  const mood = MOOD[state];
  const blinkMode = reduced
    ? "off"
    : state === "blink"
      ? "demo"
      : state === "idle" || state === "queued" || state === "working"
        ? "random"
        : "off";
  const blink = useBlink(blinkMode) || (reduced && state === "blink");
  const gaze = useGaze(ref, lookAt && !reduced, GAZE[state]);
  const pupilX = useTransform(gaze.x, (g) => g * 1.6);
  const pupilY = useTransform(gaze.y, (g) => g * 1.4);
  const motionSet = useMemo(() => bodyMotion(state, reduced, 0.7), [state, reduced]);
  const text = useTypeOn(
    state === "hatch" ? name : t.work,
    state === "working" || state === "hatch",
    reduced,
    state === "hatch" ? 450 : 0,
    state === "working",
  );

  const geo = useMemo(() => {
    const pts = outline(t, 30);
    return {
      w: halfWidth(t),
      lines: ["a", "b", "c"].map((k) => smoothPath(jitter(pts, 0.85, `${t.id}${k}`))),
      wash: smoothPath(jitter(outline(t, 22), 1.2, `${t.id}w`)),
      ...face(t),
    };
  }, [t]);
  const { w, eyeY, eyeDx, mouthY } = geo;
  const boil = state === "working" && !reduced;
  const deep = `color-mix(in srgb, ${v.color} 70%, #1f2433)`;
  const shoulder = { l: [-w * 0.86, VIEW.cy + 8] as const, r: [w * 0.86, VIEW.cy + 7] as const };
  const hand = t.prop.at;
  const retiring = state === "retire";
  const line = (d: string) => (
    <path
      d={d}
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ stroke: "var(--b-ink)", strokeWidth: 1.5 }}
    />
  );

  return (
    <div
      ref={ref}
      role="img"
      aria-label={ariaLabel(t, name, state)}
      className="bs-b"
      style={{ position: "relative", width: px, height: (px * VIEW.h) / VIEW.w }}
    >
      <style href="bot-style-b" precedence="default">
        {CSS}
      </style>
      {state === "needs-you" && <NeedsYou reduced={reduced} />}
      {state === "hatch" && !reduced && <Splash color={v.color} />}
      {retiring && <Hole reduced={reduced} />}
      <div
        style={{
          position: "absolute",
          inset: 0,
          bottom: retiring ? "4.5%" : 0,
          overflow: retiring ? "hidden" : "visible",
        }}
      >
        <motion.div
          {...motionSet.place}
          style={{ width: "100%", height: "100%", transformOrigin: "50% 94%" }}
        >
          <motion.div
            {...motionSet.life}
            style={{ width: "100%", height: "100%", transformOrigin: "50% 94%" }}
          >
            <svg viewBox={VIEWBOX} width="100%" height="100%" overflow="visible" aria-hidden>
              <defs>
                <radialGradient id={`${uid}g`} cx="35%" cy="28%" r="80%">
                  <stop offset="0" stopColor={`color-mix(in srgb, ${v.color} 55%, #fffaf0)`} />
                  <stop offset="0.6" stopColor={v.color} />
                  <stop offset="1" stopColor={deep} />
                </radialGradient>
                <clipPath id={`${uid}c`}>
                  <path d={geo.wash} />
                </clipPath>
              </defs>
              <path
                d={`M${-w} ${VIEW.ground} q${w} 3 ${w * 2} 0`}
                fill="none"
                strokeLinecap="round"
                style={{ stroke: "var(--b-floor)", strokeWidth: 3 }}
              />
              {/* stick legs and arms */}
              {[-1, 1].map((s) => (
                <path
                  key={s}
                  d={`M${s * w * 0.35} ${VIEW.cy + 26} l${s * 1.5} 4 l${s * 3} 0`}
                  fill="none"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  style={{ stroke: "var(--b-ink)", strokeWidth: 1.5 }}
                />
              ))}
              <motion.g
                style={{ originX: 1, originY: 0 }}
                animate={
                  retiring && !reduced ? { rotate: [0, 125, 95, 125, 95, 0] } : { rotate: 0 }
                }
                transition={{ duration: RETIRE.waveEnd, times: [0, 0.2, 0.4, 0.6, 0.8, 1] }}
              >
                <path
                  d={`M${shoulder.l[0]} ${shoulder.l[1]} q-5 2 -8 8`}
                  fill="none"
                  strokeLinecap="round"
                  style={{ stroke: "var(--b-ink)", strokeWidth: 1.5 }}
                />
                <circle
                  cx={shoulder.l[0] - 8}
                  cy={shoulder.l[1] + 8.5}
                  r="2"
                  style={{ fill: v.color, stroke: "var(--b-ink)", strokeWidth: 1 }}
                />
              </motion.g>
              <path
                d={geo.lines[0]}
                style={{ fill: "none", stroke: "var(--b-halo)", strokeWidth: 3.6 }}
              />
              {/* watercolour: the wash is a separate shape that bleeds past the ink */}
              <path
                d={geo.wash}
                transform="translate(1.4 -0.8)"
                style={{ fill: `url(#${uid}g)`, opacity: 0.92 }}
              />
              <path
                d={geo.wash}
                transform="translate(1.4 -0.8)"
                style={{ fill: "none", stroke: deep, strokeWidth: 1.4, opacity: 0.35 }}
              />
              <g
                clipPath={`url(#${uid}c)`}
                style={{ stroke: "var(--b-graphite)", strokeWidth: 0.6, opacity: 0.55 }}
              >
                {Array.from({ length: 9 }, (_, i) => w * 0.15 + i * 3.4).map((x) => (
                  <path key={x} d={`M${x} ${VIEW.cy + 36} l14 -22`} />
                ))}
                {v.pattern === "stripes" &&
                  [16, 22, 28].map((y) => (
                    <path
                      key={y}
                      d={`M-30 ${y} q15 -2 30 0 t30 0`}
                      fill="none"
                      style={{ stroke: deep, strokeWidth: 2.2, opacity: 1 }}
                    />
                  ))}
                {v.pattern === "dots" &&
                  [-12, -2, 8, 16].map((x, i) => (
                    <circle
                      key={x}
                      cx={x}
                      cy={18 + (i % 2) * 7}
                      r="2"
                      style={{ fill: deep, stroke: "none", opacity: 1 }}
                    />
                  ))}
              </g>
              {boil ? (
                <g className="bs-b-boil">
                  {line(geo.lines[0] ?? "")}
                  {line(geo.lines[1] ?? "")}
                  {line(geo.lines[2] ?? "")}
                </g>
              ) : (
                line(geo.lines[0] ?? "")
              )}
              <InkParts parts={[...t.accessory, ...variantAccessory(t, v)]} body={v.color} />
              {v.persona && (
                <g transform={`translate(${-w * 0.42} 24)`}>
                  <circle r="5.6" style={{ fill: v.persona.color, opacity: 0.9 }} />
                  <circle
                    r="6"
                    cx="0.4"
                    cy="-0.3"
                    style={{ fill: "none", stroke: "var(--b-ink)", strokeWidth: 1 }}
                  />
                  <path d={v.persona.glyph} transform="scale(0.75)" style={{ fill: "#fffaf0" }} />
                </g>
              )}
              {/* face: ink dots with a glint, ink brows */}
              {[-1, 1].map((s) => (
                <g key={s} transform={`translate(${s * eyeDx} ${eyeY})`}>
                  <ellipse
                    cx={s * 3}
                    cy="5.5"
                    rx="3"
                    ry="1.8"
                    style={{ fill: "#e46a80", opacity: 0.32 }}
                  />
                  {mood.eyes === "open" && !blink ? (
                    <motion.g style={{ x: pupilX, y: pupilY }}>
                      <ellipse rx="2.4" ry="2.9" style={{ fill: "var(--b-ink)" }} />
                      <circle cx="0.8" cy="-1" r="0.8" style={{ fill: "#fffaf0" }} />
                    </motion.g>
                  ) : (
                    <path
                      d={mood.eyes === "happy" ? "M-2.8 1 Q0 -2.6 2.8 1" : "M-3 -0.4 Q0 2.2 3 -0.4"}
                      fill="none"
                      strokeLinecap="round"
                      style={{ stroke: "var(--b-ink)", strokeWidth: 1.4 }}
                    />
                  )}
                  <path
                    d={
                      mood.brows === "up"
                        ? "M-3 -6.8 Q0 -9 3 -7"
                        : mood.brows === "focus"
                          ? `M${-3 * s} -6.6 L${3 * s} -4.6`
                          : `M-2.4 -5.4 Q0 -6.4 2.4 -5.6`
                    }
                    fill="none"
                    strokeLinecap="round"
                    style={{ stroke: "var(--b-ink)", strokeWidth: mood.brows ? 1.3 : 0.8 }}
                  />
                </g>
              ))}
              <path
                d={MOUTH[mood.mouth].d}
                transform={`translate(0 ${mouthY})`}
                strokeLinecap="round"
                style={{
                  fill: MOUTH[mood.mouth].filled ? "var(--b-ink)" : "none",
                  stroke: "var(--b-ink)",
                  strokeWidth: 1.3,
                }}
              />
              <path
                d={`M${shoulder.r[0]} ${shoulder.r[1]} Q${(shoulder.r[0] + hand[0]) / 2} ${hand[1] + 3} ${hand[0]} ${hand[1]}`}
                fill="none"
                strokeLinecap="round"
                style={{ stroke: "var(--b-ink)", strokeWidth: 1.5 }}
              />
              <g transform={`translate(${hand[0]} ${hand[1]})`}>
                <motion.g
                  style={{ originX: t.prop.origin[0], originY: t.prop.origin[1] }}
                  animate={
                    boil
                      ? {
                          rotate: t.prop.work.rotate ?? 0,
                          x: t.prop.work.x ?? 0,
                          y: t.prop.work.y ?? 0,
                        }
                      : { rotate: 0, x: 0, y: 0 }
                  }
                  transition={
                    boil
                      ? {
                          duration: t.prop.work.duration,
                          repeat: Number.POSITIVE_INFINITY,
                          ease: "easeInOut",
                        }
                      : { duration: 0.2 }
                  }
                >
                  <InkParts parts={t.prop.parts} body={v.color} />
                  <circle r="2" style={{ fill: v.color, stroke: "var(--b-ink)", strokeWidth: 1 }} />
                </motion.g>
              </g>
            </svg>
          </motion.div>
        </motion.div>
      </div>
      {state === "working" && (
        <div className="bs-b-bubble">
          <svg
            viewBox="0 0 100 62"
            preserveAspectRatio="none"
            aria-hidden
            style={{
              position: "absolute",
              inset: "-2px 0 -6px",
              width: "100%",
              height: "calc(100% + 8px)",
              overflow: "visible",
            }}
          >
            <path
              d={WOBBLE_BOX}
              transform="translate(1 1)"
              style={{ fill: `color-mix(in srgb, ${v.color} 30%, transparent)` }}
            />
            <path
              d={WOBBLE_BOX}
              vectorEffect="non-scaling-stroke"
              strokeLinejoin="round"
              style={{ fill: "var(--b-bubble)", stroke: "var(--b-line)", strokeWidth: 1.3 }}
            />
          </svg>
          <span style={{ position: "relative" }}>
            {text}
            {text.length < t.work.length && (
              <span style={{ color: "var(--w-thread)", fontStyle: "normal" }}>|</span>
            )}
          </span>
        </div>
      )}
      {state === "queued" && <Queued reason={t.wait} reduced={reduced} />}
      {state === "sleeping" && <Zs reduced={reduced} />}
      {showsTag(state) && <Tag text={state === "hatch" ? text : name} />}
    </div>
  );
}

function Tag({ text }: { text: string }) {
  const [who, title] = text.split(", ");
  return (
    <span className="bs-b-tag">
      {who || " "}
      <svg
        viewBox="0 0 60 4"
        width="70"
        height="4"
        aria-hidden
        style={{ overflow: "visible", margin: "-1px 0 1px" }}
      >
        <path
          d="M1 2.5 C15 0.5 35 3.8 59 1.2"
          fill="none"
          strokeLinecap="round"
          style={{ stroke: "var(--w-thread)", strokeWidth: 1.3 }}
        />
      </svg>
      <small>{title ?? " "}</small>
    </span>
  );
}

/** The reserved "needs you" signal: an amber watercolour ring that pulses. Nothing else uses it. */
function NeedsYou({ reduced }: { reduced: boolean }) {
  const ring = (
    <svg
      viewBox="-30 -30 60 60"
      width="100%"
      height="100%"
      aria-hidden
      style={{ overflow: "visible" }}
    >
      <path
        d="M0 -27 C16 -28 28 -15 27 1 C27 16 15 27 -1 27 C-17 26 -28 15 -27 -1 C-27 -16 -15 -26 2 -27"
        fill="none"
        strokeLinecap="round"
        style={{ stroke: "var(--ce-cue-standby)", strokeWidth: 2.6 }}
      />
    </svg>
  );
  const box = {
    position: "absolute",
    left: "20%",
    right: "20%",
    top: "30%",
    bottom: "0%",
  } as const;
  return (
    <>
      <span style={{ ...box, opacity: 0.6 }}>{ring}</span>
      <motion.span
        style={box}
        animate={reduced ? { opacity: 0 } : { scale: [0.94, 1.2], opacity: [0.9, 0] }}
        transition={
          reduced
            ? { duration: 0 }
            : { duration: 1.6, repeat: Number.POSITIVE_INFINITY, ease: [0.23, 1, 0.32, 1] }
        }
      >
        {ring}
      </motion.span>
      <span
        aria-hidden
        style={{
          position: "absolute",
          left: "50%",
          top: "13%",
          transform: "translateX(-50%)",
          color: "var(--ce-cue-standby)",
          font: "italic 600 19px/1 var(--font-text)",
        }}
      >
        ?
      </span>
    </>
  );
}

function Queued({ reason, reduced }: { reason: string; reduced: boolean }) {
  return (
    <span
      style={{
        position: "absolute",
        left: "50%",
        bottom: "74%",
        transform: "translateX(-50%)",
        display: "flex",
        alignItems: "center",
        gap: 4,
        whiteSpace: "nowrap",
        color: "var(--ce-text-muted)",
        font: "italic 400 12px/1.2 var(--font-text)",
      }}
    >
      <svg viewBox="-7 -7 14 14" width="17" height="17" aria-hidden style={{ overflow: "visible" }}>
        <path
          d="M0 -5.8 C3.6 -6 6 -3.2 5.8 0.2 C5.6 3.6 3 6 -0.2 5.8 C-3.8 5.6 -6 3 -5.8 -0.4 C-5.6 -3.4 -3.4 -5.4 0.6 -5.9"
          fill="none"
          style={{ stroke: "var(--ce-text-muted)", strokeWidth: 1.1 }}
        />
        <path
          d="M0 0 L2.6 0.4"
          strokeLinecap="round"
          style={{ stroke: "var(--ce-text-muted)", strokeWidth: 1.2 }}
        />
        <motion.path
          d="M0 0 L0 -4"
          strokeLinecap="round"
          style={{ stroke: "var(--ce-text-muted)", strokeWidth: 1, originX: 0.5, originY: 1 }}
          animate={reduced ? { rotate: 60 } : { rotate: 360 }}
          transition={
            reduced
              ? { duration: 0 }
              : { duration: 3, repeat: Number.POSITIVE_INFINITY, ease: "linear" }
          }
        />
      </svg>
      {reason}…
    </span>
  );
}

function Zs({ reduced }: { reduced: boolean }) {
  return (
    <>
      {[0, 1, 2].map((i) => (
        <motion.span
          key={i}
          aria-hidden
          style={{
            position: "absolute",
            left: "64%",
            top: "24%",
            color: "var(--ce-text-muted)",
            font: `italic 500 ${11 + i * 3}px/1 var(--font-text)`,
          }}
          initial={false}
          animate={
            reduced
              ? { x: i * 7, y: -i * 9, opacity: 0.85 }
              : { x: [0, 7, 14], y: [0, -11, -22], opacity: [0, 1, 0] }
          }
          transition={
            reduced
              ? { duration: 0 }
              : { duration: 3, repeat: Number.POSITIVE_INFINITY, delay: i, ease: "easeOut" }
          }
        >
          z
        </motion.span>
      ))}
    </>
  );
}

/** Hatch: a wash blooms, an ink ring bursts and droplets fly. */
function Splash({ color }: { color: string }) {
  return (
    <span aria-hidden style={{ position: "absolute", left: "50%", top: "62%" }}>
      <motion.span
        style={{
          position: "absolute",
          width: 56,
          height: 56,
          left: -28,
          top: -28,
          borderRadius: "50%",
          background: color,
          opacity: 0.3,
        }}
        initial={{ scale: 0.4, opacity: 0.45 }}
        animate={{ scale: 1.5, opacity: 0 }}
        transition={{ duration: 0.9, ease: [0.23, 1, 0.32, 1] }}
      />
      <motion.span
        style={{
          position: "absolute",
          width: 46,
          height: 46,
          left: -23,
          top: -23,
          borderRadius: "50%",
          border: "1.5px solid var(--b-ink)",
        }}
        initial={{ scale: 0.5, opacity: 1 }}
        animate={{ scale: 1.6, opacity: 0 }}
        transition={{ duration: 0.55, delay: 0.1, ease: [0.23, 1, 0.32, 1] }}
      />
      {Array.from({ length: 7 }, (_, i) => {
        const a = (i / 7) * Math.PI * 2 + 0.3;
        return (
          <motion.span
            key={a}
            style={{
              position: "absolute",
              width: 3 + (i % 3),
              height: 3 + (i % 3),
              left: -2,
              top: -2,
              borderRadius: "50%",
              background: i % 2 ? "var(--b-ink)" : color,
            }}
            initial={{ x: 0, y: 0, opacity: 1 }}
            animate={{ x: Math.cos(a) * 36, y: Math.sin(a) * 30 + 6, opacity: 0 }}
            transition={{ duration: 0.7, delay: 0.1, ease: [0.23, 1, 0.32, 1] }}
          />
        );
      })}
    </span>
  );
}

/** Retire: an inked hole opens at the feet, the bot drops through, the hole irises closed. */
function Hole({ reduced }: { reduced: boolean }) {
  return (
    <motion.svg
      viewBox="-20 -5 40 10"
      preserveAspectRatio="none"
      aria-hidden
      style={{
        position: "absolute",
        left: "22%",
        right: "22%",
        top: "89%",
        height: 10,
        width: "56%",
        overflow: "visible",
      }}
      initial={{ scaleX: 0.1, opacity: 0 }}
      animate={
        reduced ? { opacity: 0 } : { scaleX: [0.1, 0.1, 1, 1, 0.1], opacity: [0, 0, 1, 1, 0] }
      }
      transition={{
        duration: RETIRE.holeClose,
        times: [
          0,
          RETIRE.holeOpen / RETIRE.holeClose - 0.12,
          RETIRE.holeOpen / RETIRE.holeClose,
          0.88,
          1,
        ],
      }}
    >
      <ellipse rx="19" ry="4.4" style={{ fill: "#1f2433" }} />
      <path
        d="M-19 0 Q0 7 19 0"
        fill="none"
        vectorEffect="non-scaling-stroke"
        style={{ stroke: "var(--b-halo)", strokeWidth: 1 }}
      />
    </motion.svg>
  );
}
