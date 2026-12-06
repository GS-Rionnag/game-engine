/* Style A, "Paper cut-outs": flat layered card with deckled edges, brad-pinned arms, a hard offset paper shadow and
   red running stitches. Moves stiffly, like a paper puppet: it tilts and hinges more than it squashes. */
import { motion, useTransform } from "motion/react";
import { useMemo, useRef } from "react";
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
  polyPath,
  RETIRE,
  showsTag,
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
.bs-a{--a-cast:rgba(28,33,48,.2);--a-floor:rgba(28,33,48,.13);--a-rim:#fffdf8;--a-note:#fffdf7;--a-tape:rgba(195,36,46,.28)}
[data-theme="dark"] .bs-a,.bs-a[data-theme="dark"]{--a-cast:rgba(0,0,0,.5);--a-floor:rgba(0,0,0,.42);--a-rim:#eeeae0;--a-note:var(--ce-surface-raised);--a-tape:rgba(240,82,90,.4)}
.bs-a-note{position:absolute;left:50%;bottom:70%;width:128px;margin-left:-64px;padding:9px 9px 8px;background:var(--a-note);color:var(--ce-text);font:400 11.5px/1.32 var(--font-text);box-shadow:2px 3px 0 var(--a-cast);clip-path:polygon(0 0,100% 0,100% 92%,93% 100%,82% 94%,70% 100%,58% 95%,46% 100%,34% 94%,22% 100%,10% 95%,0 100%);text-wrap:pretty}
.bs-a-tape{position:absolute;top:-5px;left:50%;width:30px;height:10px;margin-left:-15px;background:var(--a-tape);transform:rotate(-4deg)}
.bs-a-tag{position:absolute;left:50%;top:95%;transform:translateX(-50%);display:flex;flex-direction:column;white-space:nowrap;padding:2px 7px 3px 12px;background:var(--a-note);color:var(--ce-text);font:600 10.5px/1.25 var(--font-ui);clip-path:polygon(7px 0,100% 0,100% 100%,7px 100%,0 50%);box-shadow:1px 2px 0 var(--a-cast)}
.bs-a-tag small{font:400 9.5px/1.2 var(--font-ui);color:var(--ce-text-muted)}
.bs-a-tag::before{content:"";position:absolute;left:5px;top:50%;width:3px;height:3px;margin-top:-1.5px;border-radius:50%;background:var(--w-thread)}
.bs-a-slip{position:absolute;left:50%;bottom:76%;transform:translateX(-50%) rotate(-3deg);display:flex;align-items:center;gap:4px;padding:2px 6px 2px 3px;background:var(--a-note);color:var(--ce-text-muted);font:500 10.5px/1.3 var(--font-ui);white-space:nowrap;box-shadow:1px 2px 0 var(--a-cast)}
`;

const INK = "#1c2130";
function paint(ink: Part["fill"] | Part["stroke"], body: string): string {
  switch (ink) {
    case "paper":
      return "#fbf7ee";
    case "wood":
      return "#c99a62";
    case "metal":
      return "#aab2c0";
    case "ink":
      return INK;
    case "thread":
      return "var(--w-thread)";
    case "glass":
      return "rgba(214,234,240,.75)";
    case "dark":
      return "#2a2f3c";
    case "body":
      return body;
    default:
      return ink ?? "none";
  }
}
/** Paper parts: fills are cut card with a hard offset shadow; outlines are dropped (paper has none). */
function PaperParts({ parts, body }: { parts: Part[]; body: string }) {
  return (
    <>
      {parts.map((p) =>
        p.fill ? (
          <g key={p.d}>
            <path d={p.d} transform="translate(0.9 1.2)" style={{ fill: "var(--a-cast)" }} />
            <path d={p.d} style={{ fill: paint(p.fill, body) }} fillRule="evenodd" />
          </g>
        ) : (
          <path
            key={p.d}
            d={p.d}
            fill="none"
            strokeLinecap="round"
            style={{ stroke: paint(p.stroke, body), strokeWidth: p.w ?? 1 }}
          />
        ),
      )}
    </>
  );
}

export function StyleA({
  type,
  variant = 0,
  state,
  name,
  size = 64,
  lookAt = false,
}: BotViewProps) {
  const t = BOT[type];
  const v = variantOf(t, variant);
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
  const pupilX = useTransform(gaze.x, (g) => g * 1.4);
  const pupilY = useTransform(gaze.y, (g) => g * 1.3);
  const motionSet = useMemo(() => bodyMotion(state, reduced, 0.4), [state, reduced]);
  const text = useTypeOn(
    state === "hatch" ? name : t.work,
    state === "working" || state === "hatch",
    reduced,
    state === "hatch" ? 450 : 0,
    state === "working",
  );

  const geo = useMemo(() => {
    const w = halfWidth(t);
    const pts = outline(t, 96);
    // scissor cut: a faceted outline with a slight wobble, not a fringe
    const body = polyPath(jitter(outline(t, 34), 0.55, `${t.id}a`));
    const { eyeY, eyeDx, mouthY } = face(t);
    const panel = polyPath(
      jitter(
        Array.from({ length: 40 }, (_, i) => {
          const a = (i / 40) * Math.PI * 2;
          return [Math.cos(a) * (eyeDx + 7), eyeY + 4 + Math.sin(a) * 10.5] as [number, number];
        }),
        0.5,
        `${t.id}p`,
      ),
    );
    const seam = pts
      .slice(58, 72)
      .map(([x, y]) => [x * 0.84, VIEW.cy + (y - VIEW.cy) * 0.86] as [number, number]);
    return {
      w,
      body,
      panel,
      seam: `M${seam.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join("L")}`,
      eyeY,
      eyeDx,
      mouthY,
    };
  }, [t]);
  const { w, eyeY, eyeDx, mouthY } = geo;
  const shade = `color-mix(in srgb, ${v.color} 78%, #1c2130)`;
  const light = `color-mix(in srgb, ${v.color} 45%, #fff8ec)`;
  const shoulder = { l: [-w * 0.8, VIEW.cy + 7] as const, r: [w * 0.8, VIEW.cy + 6] as const };
  const hand = t.prop.at;
  const retiring = state === "retire";
  const working = state === "working" && !reduced;

  return (
    <div
      ref={ref}
      role="img"
      aria-label={ariaLabel(t, name, state)}
      className="bs-a"
      style={{ position: "relative", width: px, height: (px * VIEW.h) / VIEW.w }}
    >
      <style href="bot-style-a" precedence="default">
        {CSS}
      </style>
      {state === "needs-you" && <NeedsYou reduced={reduced} />}
      {state === "hatch" && !reduced && <Burst color={v.color} />}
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
              <ellipse
                cx="0"
                cy={VIEW.ground}
                rx={w * 0.95}
                ry="3.2"
                style={{ fill: "var(--a-floor)" }}
              />
              {[-1, 1].map((s) => (
                <ellipse
                  key={s}
                  cx={s * w * 0.42}
                  cy={VIEW.ground - 2}
                  rx="5.5"
                  ry="3.2"
                  style={{ fill: shade }}
                />
              ))}
              {/* wave arm (left), pinned with a brass brad */}
              <motion.g
                style={{ originX: 1, originY: 0 }}
                animate={
                  retiring && !reduced ? { rotate: [0, 125, 95, 125, 95, 0] } : { rotate: 0 }
                }
                transition={{ duration: RETIRE.waveEnd, times: [0, 0.2, 0.4, 0.6, 0.8, 1] }}
              >
                <line
                  x1={shoulder.l[0]}
                  y1={shoulder.l[1]}
                  x2={shoulder.l[0] - 8}
                  y2={shoulder.l[1] + 8}
                  strokeLinecap="round"
                  style={{ stroke: shade, strokeWidth: 5.5 }}
                />
              </motion.g>
              <path d={geo.body} transform="translate(1.8 2.4)" style={{ fill: "var(--a-cast)" }} />
              <path
                d={geo.body}
                style={{ fill: "none", stroke: "var(--a-rim)", strokeWidth: 2.4 }}
              />
              <path d={geo.body} style={{ fill: v.color }} />
              <defs>
                <clipPath id={`a-clip-${t.id}-${v.index}`}>
                  <path d={geo.body} />
                </clipPath>
              </defs>
              <g clipPath={`url(#a-clip-${t.id}-${v.index})`}>
                {v.pattern === "dots" &&
                  [-14, -4, 6, 16].flatMap((x, i) =>
                    [16, 26].map((y) => (
                      <circle
                        key={`${x}${y}`}
                        cx={x + (y === 26 ? 5 : 0)}
                        cy={y - (i % 2) * 2}
                        r="1.8"
                        style={{ fill: shade }}
                      />
                    )),
                  )}
                {v.pattern === "stripes" &&
                  [17, 24, 31].map((y) => (
                    <rect
                      key={y}
                      x="-30"
                      y={y}
                      width="60"
                      height="3"
                      transform={`rotate(-6 0 ${y})`}
                      style={{ fill: light }}
                    />
                  ))}
              </g>
              <path
                d={geo.panel}
                transform="translate(0.8 1)"
                style={{ fill: "var(--a-cast)", opacity: 0.6 }}
              />
              <path d={geo.panel} style={{ fill: light }} />
              <path
                d={geo.seam}
                fill="none"
                strokeDasharray="2.4 2"
                strokeLinecap="round"
                style={{ stroke: "var(--w-thread)", strokeWidth: 1.1 }}
              />
              <PaperParts parts={[...t.accessory, ...variantAccessory(t, v)]} body={v.color} />
              {v.persona && (
                <g transform={`translate(${-w * 0.42} 24)`}>
                  <circle r="6.4" transform="translate(0.8 1)" style={{ fill: "var(--a-cast)" }} />
                  <circle r="6.4" style={{ fill: "#fbf7ee" }} />
                  <circle r="5" style={{ fill: v.persona.color }} />
                  <path d={v.persona.glyph} transform="scale(0.8)" style={{ fill: "#fbf7ee" }} />
                </g>
              )}
              {/* face: cut-out eye whites with ink pupils */}
              {[-1, 1].map((s) => (
                <g key={s} transform={`translate(${s * eyeDx} ${eyeY})`}>
                  {mood.eyes === "open" && !blink ? (
                    <>
                      <circle r="4.1" style={{ fill: "#fffdf7" }} />
                      <motion.circle r="2.3" style={{ fill: INK, x: pupilX, y: pupilY }} />
                    </>
                  ) : (
                    <path
                      d={mood.eyes === "happy" ? "M-3 1.2 Q0 -2.6 3 1.2" : "M-3 0 Q0 2.4 3 0"}
                      fill="none"
                      strokeLinecap="round"
                      style={{ stroke: INK, strokeWidth: 1.5 }}
                    />
                  )}
                  {mood.brows && (
                    <path
                      d={
                        mood.brows === "up"
                          ? "M-3 -6.5 Q0 -8.5 3 -6.5"
                          : `M${-3 * s} -7 L${3 * s} -5.4`
                      }
                      fill="none"
                      strokeLinecap="round"
                      style={{ stroke: INK, strokeWidth: 1.3 }}
                    />
                  )}
                  <circle
                    cx={s * 4}
                    cy="6"
                    r="2"
                    style={{ fill: "var(--w-thread)", opacity: 0.22 }}
                  />
                </g>
              ))}
              <path
                d={MOUTH[mood.mouth].d}
                transform={`translate(0 ${mouthY})`}
                strokeLinecap="round"
                style={{
                  fill: MOUTH[mood.mouth].filled ? INK : "none",
                  stroke: INK,
                  strokeWidth: 1.4,
                }}
              />
              {/* prop arm */}
              <line
                x1={shoulder.r[0]}
                y1={shoulder.r[1]}
                x2={hand[0]}
                y2={hand[1]}
                strokeLinecap="round"
                style={{ stroke: shade, strokeWidth: 5.5 }}
              />
              <circle cx={shoulder.l[0]} cy={shoulder.l[1]} r="1.4" style={{ fill: "#c9a24a" }} />
              <circle cx={shoulder.r[0]} cy={shoulder.r[1]} r="1.4" style={{ fill: "#c9a24a" }} />
              <g transform={`translate(${hand[0]} ${hand[1]})`}>
                <motion.g
                  style={{ originX: t.prop.origin[0], originY: t.prop.origin[1] }}
                  animate={
                    working
                      ? {
                          rotate: t.prop.work.rotate ?? 0,
                          x: t.prop.work.x ?? 0,
                          y: t.prop.work.y ?? 0,
                        }
                      : { rotate: 0, x: 0, y: 0 }
                  }
                  transition={
                    working
                      ? {
                          duration: t.prop.work.duration,
                          repeat: Number.POSITIVE_INFINITY,
                          ease: "easeInOut",
                        }
                      : { duration: 0.2 }
                  }
                >
                  <PaperParts parts={t.prop.parts} body={v.color} />
                </motion.g>
              </g>
            </svg>
          </motion.div>
        </motion.div>
      </div>
      {state === "working" && (
        <div className="bs-a-note">
          <span className="bs-a-tape" />
          {text}
          {text.length < t.work.length && <span style={{ color: "var(--w-thread)" }}>▍</span>}
        </div>
      )}
      {state === "queued" && <Queued reason={t.wait} reduced={reduced} />}
      {state === "sleeping" && <Zs reduced={reduced} />}
      {showsTag(state) && <Tag text={state === "hatch" ? text : name} />}
    </div>
  );
}

const RING = {
  position: "absolute",
  left: "18%",
  right: "18%",
  top: "30%",
  bottom: "0%",
  borderRadius: "50%",
  border: "2.5px solid var(--ce-cue-standby)",
} as const;
/** The reserved "needs you" signal: one amber ring that pulses. Nothing else uses amber or this motion. */
function NeedsYou({ reduced }: { reduced: boolean }) {
  return (
    <>
      <span aria-hidden style={{ ...RING, opacity: 0.55 }} />
      <motion.span
        aria-hidden
        style={RING}
        animate={reduced ? { opacity: 0.9 } : { scale: [0.92, 1.18], opacity: [0.9, 0] }}
        transition={
          reduced
            ? undefined
            : { duration: 1.6, repeat: Number.POSITIVE_INFINITY, ease: [0.23, 1, 0.32, 1] }
        }
      />
      <span
        aria-hidden
        style={{
          position: "absolute",
          left: "50%",
          top: "14%",
          width: 18,
          height: 18,
          marginLeft: -9,
          display: "grid",
          placeItems: "center",
          background: "var(--ce-cue-standby)",
          color: "#1c2130",
          font: "700 12px/1 var(--font-ui)",
          clipPath: "polygon(50% 0,100% 50%,50% 100%,0 50%)",
        }}
      >
        ?
      </span>
    </>
  );
}

function Tag({ text }: { text: string }) {
  const [who, title] = text.split(", ");
  return (
    <span className="bs-a-tag">
      {who || " "}
      <small>{title ?? " "}</small>
    </span>
  );
}

function Queued({ reason, reduced }: { reason: string; reduced: boolean }) {
  return (
    <span className="bs-a-slip">
      <svg viewBox="-7 -7 14 14" width="16" height="16" aria-hidden>
        <path
          d="M-3 -6.4 L-5.6 -4 M3 -6.4 L5.6 -4"
          strokeLinecap="round"
          style={{ stroke: INK, strokeWidth: 1.3 }}
        />
        <circle r="5.6" style={{ fill: "#fbf7ee", stroke: INK, strokeWidth: 1 }} />
        <line
          x1="0"
          y1="0"
          x2="2.8"
          y2="0"
          strokeLinecap="round"
          style={{ stroke: INK, strokeWidth: 1.2 }}
        />
        <motion.line
          x1="0"
          y1="0"
          x2="0"
          y2="-4"
          strokeLinecap="round"
          style={{ stroke: INK, strokeWidth: 0.9, originX: 0.5, originY: 1 }}
          animate={reduced ? { rotate: 60 } : { rotate: 360 }}
          transition={
            reduced
              ? { duration: 0 }
              : { duration: 3, repeat: Number.POSITIVE_INFINITY, ease: "linear" }
          }
        />
      </svg>
      {reason}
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
            left: "66%",
            top: "22%",
            color: "var(--ce-text-muted)",
            font: `700 ${9 + i * 2}px/1 var(--font-ui)`,
            textShadow: "1px 1px 0 var(--a-cast)",
          }}
          initial={false}
          animate={
            reduced
              ? { x: i * 6, y: -i * 8, opacity: 0.85 }
              : { x: [0, 6, 12], y: [0, -10, -20], opacity: [0, 1, 0] }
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

/** Hatch: a paper-punch confetti burst and a ring, once. */
function Burst({ color }: { color: string }) {
  return (
    <span aria-hidden style={{ position: "absolute", left: "50%", top: "62%" }}>
      <motion.span
        style={{
          position: "absolute",
          width: 44,
          height: 44,
          left: -22,
          top: -22,
          borderRadius: "50%",
          border: "2px dashed var(--w-thread)",
        }}
        initial={{ scale: 0.5, opacity: 1 }}
        animate={{ scale: 1.7, opacity: 0 }}
        transition={{ duration: 0.6, delay: 0.12, ease: [0.23, 1, 0.32, 1] }}
      />
      {Array.from({ length: 10 }, (_, i) => {
        const a = (i / 10) * Math.PI * 2;
        return (
          <motion.span
            key={a}
            style={{
              position: "absolute",
              width: 5,
              height: 5,
              left: -2.5,
              top: -2.5,
              borderRadius: i % 3 ? "50%" : 1,
              background: i % 2 ? color : "var(--w-thread)",
            }}
            initial={{ x: 0, y: 0, opacity: 1, rotate: 0 }}
            animate={{ x: Math.cos(a) * 38, y: Math.sin(a) * 32 + 8, opacity: 0, rotate: 180 }}
            transition={{ duration: 0.75, delay: 0.1, ease: [0.23, 1, 0.32, 1] }}
          />
        );
      })}
    </span>
  );
}

/** Retire: a small hole opens at the feet, the bot drops through, the hole irises closed. */
function Hole({ reduced }: { reduced: boolean }) {
  return (
    <motion.span
      aria-hidden
      style={{
        position: "absolute",
        left: "22%",
        right: "22%",
        top: "90%",
        height: 9,
        borderRadius: "50%",
        background: "#151a28",
        boxShadow: "0 -1.5px 0 var(--a-rim) inset",
      }}
      initial={{ scaleX: 0.1, scaleY: 0.3, opacity: 0 }}
      animate={
        reduced
          ? { scaleX: 1, scaleY: 1, opacity: 0 }
          : {
              scaleX: [0.1, 0.1, 1, 1, 0.1],
              scaleY: [0.3, 0.3, 1, 1, 0.3],
              opacity: [0, 0, 1, 1, 0],
            }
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
    />
  );
}
