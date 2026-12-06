/* Style C, "Soft toys": chunky moulded vinyl/felt bodies with a soft gradient, a glossy highlight, a stitched seam
   and big glinting eyes. The squishiest material: squash and stretch run at full strength. */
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
.bs-c{--c-floor:rgba(28,33,48,.2);--c-rim:rgba(255,255,255,0);--c-ink:#232837}
[data-theme="dark"] .bs-c,.bs-c[data-theme="dark"]{--c-floor:rgba(0,0,0,.55);--c-rim:rgba(236,234,227,.42)}
.bs-c-bubble{position:absolute;left:50%;bottom:71%;width:138px;margin-left:-69px;padding:8px 10px;border-radius:14px;background:var(--ce-surface-raised);color:var(--ce-text);font:400 11.5px/1.32 var(--font-text);box-shadow:var(--ce-shadow-2);text-wrap:pretty}
.bs-c-bubble::after{content:"";position:absolute;left:50%;bottom:-5px;width:11px;height:11px;margin-left:-5px;border-radius:0 0 4px 0;background:inherit;transform:rotate(45deg)}
.bs-c-tag{position:absolute;left:50%;top:94%;transform:translateX(-50%);display:flex;align-items:center;gap:6px;white-space:nowrap;padding:3px 10px 3px 4px;border-radius:999px;background:var(--ce-surface-raised);color:var(--ce-text);font:600 10.5px/1.2 var(--font-ui);box-shadow:var(--ce-shadow-1)}
.bs-c-tag small{display:block;font:400 9.5px/1.2 var(--font-ui);color:var(--ce-text-muted)}
`;

function tone(ink: Part["fill"] | Part["stroke"], body: string): string {
  switch (ink) {
    case "paper":
      return "#fdfbf6";
    case "wood":
      return "#d9a46a";
    case "metal":
      return "#b7c0cf";
    case "ink":
    case "dark":
      return "var(--c-ink)";
    case "thread":
      return "var(--w-thread)";
    case "glass":
      return "rgba(214,238,246,.8)";
    case "body":
      return body;
    default:
      return ink ?? "none";
  }
}
/** Toy parts: moulded fills with a soft darker edge of their own colour (no ink lines), thin strokes go chunky. */
function ToyParts({ parts, body }: { parts: Part[]; body: string }) {
  return (
    <>
      {parts.map((p) =>
        p.fill ? (
          <path
            key={p.d}
            d={p.d}
            fillRule="evenodd"
            strokeLinejoin="round"
            style={{
              fill: tone(p.fill, body),
              stroke: `color-mix(in srgb, ${tone(p.fill, body)} 72%, #1c2130)`,
              strokeWidth: 1.1,
            }}
          />
        ) : (
          <path
            key={p.d}
            d={p.d}
            fill="none"
            strokeLinecap="round"
            strokeLinejoin="round"
            style={{ stroke: tone(p.stroke, body), strokeWidth: (p.w ?? 1) * 1.35 }}
          />
        ),
      )}
    </>
  );
}

export function StyleC({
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
  const pupilX = useTransform(gaze.x, (g) => g * 1.7);
  const pupilY = useTransform(gaze.y, (g) => g * 1.5);
  const motionSet = useMemo(() => bodyMotion(state, reduced, 1), [state, reduced]);
  const text = useTypeOn(
    state === "hatch" ? name : t.work,
    state === "working" || state === "hatch",
    reduced,
    state === "hatch" ? 450 : 0,
    state === "working",
  );

  const geo = useMemo(() => {
    const pts = outline(t, 40);
    const seam = pts.map(
      ([x, y]) => [x * 0.86, VIEW.cy + (y - VIEW.cy) * 0.88] as [number, number],
    );
    return { w: halfWidth(t), body: smoothPath(pts), seam: smoothPath(seam), ...face(t) };
  }, [t]);
  const { w, eyeY, eyeDx, mouthY } = geo;
  const shade = `color-mix(in srgb, ${v.color} 74%, #1c2130)`;
  const lift = `color-mix(in srgb, ${v.color} 62%, #ffffff)`;
  const hand = t.prop.at;
  const retiring = state === "retire";
  const working = state === "working" && !reduced;
  const nub = (x: number, y: number, r: number) => (
    <ellipse
      cx={x}
      cy={y}
      rx="4.4"
      ry="6.2"
      transform={`rotate(${r} ${x} ${y})`}
      style={{ fill: shade, stroke: "var(--c-rim)", strokeWidth: 0.8 }}
    />
  );

  return (
    <div
      ref={ref}
      role="img"
      aria-label={ariaLabel(t, name, state)}
      className="bs-c"
      style={{ position: "relative", width: px, height: (px * VIEW.h) / VIEW.w }}
    >
      <style href="bot-style-c" precedence="default">
        {CSS}
      </style>
      {state === "needs-you" && <NeedsYou reduced={reduced} />}
      {state === "hatch" && !reduced && <Sparkles color={v.color} />}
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
                <radialGradient id={`${uid}g`} cx="38%" cy="30%" r="78%">
                  <stop offset="0" stopColor={lift} />
                  <stop offset="0.55" stopColor={v.color} />
                  <stop offset="1" stopColor={shade} />
                </radialGradient>
                <clipPath id={`${uid}c`}>
                  <path d={geo.body} />
                </clipPath>
              </defs>
              <ellipse
                cx="0"
                cy={VIEW.ground + 0.5}
                rx={w * 0.9}
                ry="3.6"
                style={{ fill: "var(--c-floor)" }}
              />
              {[-1, 1].map((s) => (
                <ellipse
                  key={s}
                  cx={s * w * 0.42}
                  cy={VIEW.ground - 2.2}
                  rx="6.6"
                  ry="3.8"
                  style={{ fill: shade, stroke: "var(--c-rim)", strokeWidth: 0.8 }}
                />
              ))}
              <motion.g
                style={{ originX: 0.8, originY: 0.15 }}
                animate={
                  retiring && !reduced ? { rotate: [0, 130, 100, 130, 100, 0] } : { rotate: 0 }
                }
                transition={{ duration: RETIRE.waveEnd, times: [0, 0.2, 0.4, 0.6, 0.8, 1] }}
              >
                {nub(-w - 1, VIEW.cy + 12, 28)}
              </motion.g>
              <path
                d={geo.body}
                style={{ fill: `url(#${uid}g)`, stroke: "var(--c-rim)", strokeWidth: 1.2 }}
              />
              <g clipPath={`url(#${uid}c)`}>
                {v.pattern === "dots" &&
                  [-13, -3, 7, 17].flatMap((x, i) =>
                    [17, 27].map((y) => (
                      <circle
                        key={`${x}${y}`}
                        cx={x + (y === 27 ? 5 : 0)}
                        cy={y - (i % 2) * 2}
                        r="2.2"
                        style={{ fill: lift, opacity: 0.8 }}
                      />
                    )),
                  )}
                {v.pattern === "stripes" &&
                  [17, 25, 33].map((y) => (
                    <rect
                      key={y}
                      x="-30"
                      y={y}
                      width="60"
                      height="3.6"
                      rx="1.8"
                      style={{ fill: shade, opacity: 0.7 }}
                    />
                  ))}
                <ellipse
                  cx="0"
                  cy={VIEW.cy + VIEW.hh + 4}
                  rx={w * 1.1}
                  ry="10"
                  style={{ fill: shade, opacity: 0.35 }}
                />
              </g>
              <path
                d={geo.seam}
                fill="none"
                strokeDasharray="2 2.4"
                strokeLinecap="round"
                style={{ stroke: lift, strokeWidth: 0.9, opacity: 0.75 }}
              />
              <ellipse
                cx={-w * 0.42}
                cy={VIEW.cy - VIEW.hh * 0.55}
                rx={w * 0.26}
                ry="4.2"
                transform={`rotate(-28 ${-w * 0.42} ${VIEW.cy - VIEW.hh * 0.55})`}
                style={{ fill: "#ffffff", opacity: 0.5 }}
              />
              <circle
                cx={-w * 0.2}
                cy={VIEW.cy - VIEW.hh * 0.72}
                r="1.5"
                style={{ fill: "#ffffff", opacity: 0.7 }}
              />
              <ToyParts parts={[...t.accessory, ...variantAccessory(t, v)]} body={v.color} />
              {v.persona && (
                <g transform={`translate(${-w * 0.42} 25)`}>
                  <circle
                    r="6.6"
                    style={{ fill: "#fdfbf6", stroke: "rgba(0,0,0,.18)", strokeWidth: 0.8 }}
                  />
                  <circle r="5.2" style={{ fill: v.persona.color }} />
                  <path d={v.persona.glyph} transform="scale(0.8)" style={{ fill: "#fdfbf6" }} />
                  <ellipse cx="-1.8" cy="-3" rx="2" ry="1" style={{ fill: "#fff", opacity: 0.6 }} />
                </g>
              )}
              {/* face: big glossy eyes, round blush */}
              {[-1, 1].map((s) => (
                <g key={s} transform={`translate(${s * eyeDx} ${eyeY})`}>
                  <ellipse
                    cx={s * 3.4}
                    cy="6.4"
                    rx="3.2"
                    ry="2"
                    style={{ fill: "#ff8fa3", opacity: 0.45 }}
                  />
                  {mood.eyes === "open" && !blink ? (
                    <>
                      <ellipse rx="5" ry="5.6" style={{ fill: "#fdfbf6" }} />
                      <motion.g style={{ x: pupilX, y: pupilY }}>
                        <ellipse rx="3.3" ry="3.8" style={{ fill: "var(--c-ink)" }} />
                        <circle cx="1.2" cy="-1.5" r="1.3" style={{ fill: "#fff" }} />
                        <circle cx="-1.2" cy="1.4" r="0.6" style={{ fill: "#fff" }} />
                      </motion.g>
                    </>
                  ) : (
                    <path
                      d={
                        mood.eyes === "happy"
                          ? "M-3.6 1.4 Q0 -3.4 3.6 1.4"
                          : "M-3.8 -0.2 Q0 3 3.8 -0.2"
                      }
                      fill="none"
                      strokeLinecap="round"
                      style={{ stroke: "var(--c-ink)", strokeWidth: 2 }}
                    />
                  )}
                  {mood.brows && (
                    <path
                      d={
                        mood.brows === "up"
                          ? "M-3 -8.6 Q0 -10.6 3 -8.6"
                          : `M${-3 * s} -8.4 L${3 * s} -6.6`
                      }
                      fill="none"
                      strokeLinecap="round"
                      style={{ stroke: "var(--c-ink)", strokeWidth: 1.7 }}
                    />
                  )}
                </g>
              ))}
              <g transform={`translate(0 ${mouthY + 0.5})`}>
                <path
                  d={MOUTH[mood.mouth].d}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  style={{
                    fill: MOUTH[mood.mouth].filled ? "var(--c-ink)" : "none",
                    stroke: "var(--c-ink)",
                    strokeWidth: 1.8,
                  }}
                />
                {mood.mouth === "grin" && (
                  <ellipse cx="0" cy="2.6" rx="2.2" ry="1.3" style={{ fill: "#ff8fa3" }} />
                )}
              </g>
              {nub(hand[0] - 4, hand[1] + 1, -40)}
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
                  <ToyParts parts={t.prop.parts} body={v.color} />
                </motion.g>
              </g>
            </svg>
          </motion.div>
        </motion.div>
      </div>
      {state === "working" && (
        <div className="bs-c-bubble">
          {text}
          {text.length < t.work.length && <span style={{ color: "var(--w-thread)" }}>|</span>}
        </div>
      )}
      {state === "queued" && <Queued reason={t.wait} reduced={reduced} />}
      {state === "sleeping" && <Zs reduced={reduced} />}
      {showsTag(state) && <Tag text={state === "hatch" ? text : name} color={v.color} />}
    </div>
  );
}

function Tag({ text, color }: { text: string; color: string }) {
  const [who, title] = text.split(", ");
  return (
    <span className="bs-c-tag">
      <span
        style={{
          width: 14,
          height: 14,
          borderRadius: "50%",
          background: color,
          boxShadow: "inset 0 -2px 0 rgba(0,0,0,.18)",
        }}
      />
      <span>
        {who || " "}
        <small>{title ?? " "}</small>
      </span>
    </span>
  );
}

/** The reserved "needs you" signal: an amber halo that pulses. Nothing else uses it. */
function NeedsYou({ reduced }: { reduced: boolean }) {
  const box = {
    position: "absolute",
    left: "20%",
    right: "20%",
    top: "30%",
    bottom: "0%",
    borderRadius: "50%",
  } as const;
  return (
    <>
      <span
        aria-hidden
        style={{
          ...box,
          boxShadow:
            "0 0 0 3px var(--ce-cue-standby), 0 0 14px 2px color-mix(in srgb, var(--ce-cue-standby) 45%, transparent)",
          opacity: 0.75,
        }}
      />
      <motion.span
        aria-hidden
        style={{ ...box, border: "3px solid var(--ce-cue-standby)" }}
        animate={reduced ? { opacity: 0 } : { scale: [0.96, 1.22], opacity: [0.9, 0] }}
        transition={
          reduced
            ? { duration: 0 }
            : { duration: 1.6, repeat: Number.POSITIVE_INFINITY, ease: [0.23, 1, 0.32, 1] }
        }
      />
      <span
        aria-hidden
        style={{
          position: "absolute",
          left: "50%",
          top: "12%",
          width: 20,
          height: 20,
          marginLeft: -10,
          borderRadius: "50%",
          display: "grid",
          placeItems: "center",
          background: "var(--ce-cue-standby)",
          color: "#1c2130",
          font: "700 13px/1 var(--font-ui)",
          boxShadow: "inset 0 -2px 0 rgba(0,0,0,.18)",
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
        bottom: "75%",
        transform: "translateX(-50%)",
        display: "flex",
        alignItems: "center",
        gap: 5,
        whiteSpace: "nowrap",
        padding: "2px 9px 2px 3px",
        borderRadius: 999,
        background: "var(--ce-surface-raised)",
        color: "var(--ce-text-muted)",
        font: "500 10.5px/1.3 var(--font-ui)",
        boxShadow: "var(--ce-shadow-1)",
      }}
    >
      <svg viewBox="-8 -8 16 16" width="17" height="17" aria-hidden>
        <circle cx="-4.6" cy="-5.2" r="2.4" style={{ fill: "#c9cfdb" }} />
        <circle cx="4.6" cy="-5.2" r="2.4" style={{ fill: "#c9cfdb" }} />
        <circle r="6.2" style={{ fill: "#fdfbf6", stroke: "#9aa3b5", strokeWidth: 1.6 }} />
        <path
          d="M0 0 L3 0.6"
          strokeLinecap="round"
          style={{ stroke: "#232837", strokeWidth: 1.6 }}
        />
        <motion.path
          d="M0 0 L0 -4.2"
          strokeLinecap="round"
          style={{ stroke: "#232837", strokeWidth: 1.3, originX: 0.5, originY: 1 }}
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
            left: "64%",
            top: "24%",
            color: "var(--ce-text-muted)",
            font: `800 ${10 + i * 3}px/1 var(--font-ui)`,
          }}
          initial={false}
          animate={
            reduced
              ? { x: i * 7, y: -i * 9, opacity: 0.85 }
              : { x: [0, 7, 14], y: [0, -11, -22], opacity: [0, 1, 0], scale: [0.8, 1, 1.1] }
          }
          transition={
            reduced
              ? { duration: 0 }
              : { duration: 3, repeat: Number.POSITIVE_INFINITY, delay: i, ease: "easeOut" }
          }
        >
          Z
        </motion.span>
      ))}
    </>
  );
}

/** Hatch: two soft rings and four-point sparkles in the bot's colour. */
function Sparkles({ color }: { color: string }) {
  return (
    <span aria-hidden style={{ position: "absolute", left: "50%", top: "62%" }}>
      {[0, 1].map((i) => (
        <motion.span
          key={i}
          style={{
            position: "absolute",
            width: 48,
            height: 48,
            left: -24,
            top: -24,
            borderRadius: "50%",
            border: `${3 - i}px solid ${color}`,
          }}
          initial={{ scale: 0.5, opacity: 0.9 }}
          animate={{ scale: 1.5 + i * 0.35, opacity: 0 }}
          transition={{ duration: 0.6, delay: 0.1 + i * 0.08, ease: [0.23, 1, 0.32, 1] }}
        />
      ))}
      {Array.from({ length: 6 }, (_, i) => {
        const a = (i / 6) * Math.PI * 2 - Math.PI / 2;
        return (
          <motion.svg
            key={a}
            viewBox="-5 -5 10 10"
            width="10"
            height="10"
            style={{ position: "absolute", left: -5, top: -5 }}
            initial={{ x: 0, y: 0, scale: 0.4, opacity: 1 }}
            animate={{ x: Math.cos(a) * 38, y: Math.sin(a) * 32, scale: 1, opacity: 0 }}
            transition={{ duration: 0.7, delay: 0.12, ease: [0.23, 1, 0.32, 1] }}
          >
            <path
              d="M0 -5 Q0.8 -0.8 5 0 Q0.8 0.8 0 5 Q-0.8 0.8 -5 0 Q-0.8 -0.8 0 -5Z"
              style={{ fill: i % 2 ? color : "var(--w-thread)" }}
            />
          </motion.svg>
        );
      })}
    </span>
  );
}

/** Retire: a soft hole opens, the toy drops through, the hole irises closed. */
function Hole({ reduced }: { reduced: boolean }) {
  return (
    <motion.span
      aria-hidden
      style={{
        position: "absolute",
        left: "22%",
        right: "22%",
        top: "90%",
        height: 10,
        borderRadius: "50%",
        background: "radial-gradient(closest-side, #0c0f18 60%, #1d2333)",
        boxShadow: "0 1px 0 var(--c-rim)",
      }}
      initial={{ scaleX: 0.1, scaleY: 0.3, opacity: 0 }}
      animate={
        reduced
          ? { opacity: 0 }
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
