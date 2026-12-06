/* <Bot>: one Burrow crew member in Style B "Ink & wash" (Burrow spec §3, §6; DESIGN.md §2, §4, §8).

   Cost model (20 on screen): the body is static SVG, painted once. Everything that loops is a CSS animation of
   transform or opacity on its own HTML layer, so the compositor runs it with no main-thread work:
     breathing / bob / pacing  → .ce-bot__life / .ce-bot__pose
     blink                     → the eye band (BotFace)
     working outline boil      → a flip-book strip of three outline takes, steps(3) (≈ 6.7 fps, working only)
     working prop              → the prop layer
     needs-you pulse, z's, queued clock hand
   Gaze is a Motion spring that writes the pupils' transform only while they move. Hover lift + squash and the name
   tag are CSS (:hover / :focus-visible); the press hop is one Web Animation. No React render per frame.

   Layout: the root is the hit box (body + arms + feet, 64 × 66 bot units, 1 unit = --u px). The crowd loop moves
   bots by writing `transform` on the root (the forwarded ref); <Bot> never sets the root's transform. */
import type { BotType } from "@ce/contracts";
import {
  type CSSProperties,
  forwardRef,
  memo,
  type ReactNode,
  useEffect,
  useId,
  useRef,
} from "react";
import { useMotionReduced } from "../../theme/use-motion-reduced";
import { BotEyes, FaceInk } from "./BotFace";
import {
  ALL_PROPS,
  BOX,
  type BotState,
  botLabel,
  faceInk,
  geometry,
  type Ink,
  lookOf,
  MOOD,
  type Part,
  type Persona,
  personaOf,
  propKeyframes,
  REST_GAZE,
  rng,
  unitPx,
  VIEW,
  VIEWBOX,
  variantOf,
  variantParts,
} from "./bot-look";

export interface BotProps {
  type: BotType;
  /** Same-type copy number (0 = base look). */
  variant: number;
  state: BotState;
  /** The Director's funny name, ≤ 32 chars. */
  name: string;
  /** Role label for the tag and aria-label; defaults to the type's role ("Scribe"). Critics: the persona. */
  roleLabel?: string;
  /** Lead of its type (style-note owner): a small red-thread flag. */
  lead?: boolean;
  /** Queued only: why it waits ("quota", "waiting on Pip"). */
  waitReason?: string;
  /** Working only: the work bubble (≤ 3 lines; longer content is clamped). Read to screen readers as the
   *  button's description. */
  bubble?: ReactNode;
  /** Look direction, -1..1 per axis (e.g. towards the pointer). null/undefined rests per state. */
  gaze?: { x: number; y: number } | null;
  onActivate?: () => void;
  /** Hatching / retiring: fires when the bot's own part of that moment ends (settle squash / wave), at once under
   *  reduced motion. The surrounding <Hatch>/<Retire> run the pop, ring, shrink and hole. */
  onDone?: () => void;
  /** px for the body (≈ 56 units). Default 64. The Director is drawn 1.25× larger. */
  size?: number;
  className?: string;
  /** Positioning for the root (never `transform`: the crowd loop owns it). */
  style?: CSSProperties;
}

/* Box geometry in bot space → % of the hit box. */
const FEET = `50% ${(((VIEW.ground - BOX.y) / BOX.h) * 100).toFixed(2)}%`;
const LAYER_LEFT = VIEW.x - BOX.x; // art box offset inside the hit box, in units
const LAYER_TOP = VIEW.y - BOX.y;

const CSS = `
:root,[data-theme="light"]{--cb-ink:#1f2433;--cb-floor:rgba(31,36,51,.16);--cb-bubble:rgba(255,255,255,.88);--cb-bubble-line:#1f2433;--cb-graphite:#5b6170;--cb-halo:none;--cb-halo-show:none;--cb-rim:none}
[data-theme="dark"]{--cb-floor:rgba(0,0,0,.45);--cb-bubble:#222a40;--cb-bubble-line:#8a92a8;--cb-graphite:#3a4058;--cb-halo:rgba(238,234,224,.82);--cb-halo-show:inline;--cb-rim:rgba(238,234,224,.82)}
.ce-bot{position:relative;will-change:transform;--cb-face:var(--cb-ink);--cb-glint:#fffaf0;--cb-spring:linear(0,.33 8%,.76 18%,1.05 30%,1.12 38%,1.08 50%,1.01 62%,.99 75%,1)}
.ce-bot .h{display:var(--cb-halo-show)}
.ce-bot[data-state=working],.ce-bot[data-state=needs-you]{z-index:1}
.ce-bot:hover,.ce-bot:focus-within{z-index:2}
.ce-bot__hit{appearance:none;position:absolute;inset:0;display:block;margin:0;padding:0;border:0;background:none;color:inherit;font:inherit;border-radius:calc(var(--u)*16);cursor:pointer;-webkit-tap-highlight-color:transparent}
.ce-bot__hit:focus-visible{outline:2px solid var(--ce-focus);outline-offset:2px}
.ce-bot__lift,.ce-bot__act,.ce-bot__pose,.ce-bot__life{position:absolute;inset:0;display:block;transform-origin:${FEET}}
.ce-bot__act{font-size:var(--u)}
.ce-bot__lift{transition:transform .45s var(--cb-spring)}
.ce-bot__layer{position:absolute;display:block;left:${LAYER_LEFT}em;top:${LAYER_TOP}em;width:${VIEW.w}em;height:${VIEW.h}em;overflow:visible;pointer-events:none}
.ce-bot__eyes{position:absolute;display:block;transform-origin:50% 50%}
.ce-bot__eyes[data-blink]{animation:ce-bot-blink var(--bp) linear var(--bd) infinite}
.ce-bot__gaze{position:absolute;inset:0;display:block}
.ce-bot__pupil{position:absolute;display:block;border-radius:50%;background:var(--cb-face)}
.ce-bot__pupil::after{content:"";position:absolute;left:2.4em;top:1.1em;width:1.6em;height:1.6em;border-radius:50%;background:var(--cb-glint)}
.ce-bot__mouth-hover{display:none}
.ce-bot__boil{overflow:hidden}
.ce-bot__strip{position:absolute;left:0;top:0;display:block;width:300em;height:104em;animation:ce-bot-boil .45s steps(3,end) infinite}
.ce-bot__tag{position:absolute;left:50%;top:100%;display:flex;flex-direction:column;align-items:center;white-space:nowrap;pointer-events:none;color:var(--ce-text);font:italic 500 12.5px/1.2 var(--font-text);opacity:0;transform:translate(-50%,3px);transition:opacity .18s cubic-bezier(.23,1,.32,1),transform .18s cubic-bezier(.23,1,.32,1)}
.ce-bot__tag small{font:400 11px/1.3 var(--font-ui);color:var(--ce-text-muted)}
.ce-bot:not([data-state=hatching]):not([data-state=retiring]) .ce-bot__hit:is(:hover,:focus-visible) .ce-bot__lift{transform:translateY(-2px)}
.ce-bot:not([data-state=hatching]):not([data-state=retiring]) .ce-bot__hit:is(:hover,:focus-visible) .ce-bot__act{animation:ce-bot-squash .45s cubic-bezier(.23,1,.32,1)}
.ce-bot__hit:is(:hover,:focus-visible) .ce-bot__tag{opacity:1;transform:translate(-50%,0)}
.ce-bot__hit:is(:hover,:focus-visible) .ce-bot__mouth{display:none}
.ce-bot__hit:is(:hover,:focus-visible) .ce-bot__mouth-hover{display:inline}
.ce-bot[data-state=idle] .ce-bot__life{animation:ce-bot-breathe 3.2s ease-in-out var(--ph) infinite}
.ce-bot[data-state=working] .ce-bot__life{animation:ce-bot-bob .7s ease-in-out var(--ph) infinite}
.ce-bot[data-state=queued] .ce-bot__life{animation:ce-bot-bob .45s ease-in-out infinite}
.ce-bot[data-state=needs-you] .ce-bot__life{animation:ce-bot-call 1.6s ease-in-out infinite}
.ce-bot[data-state=sleeping] .ce-bot__life{animation:ce-bot-snooze 4.2s ease-in-out var(--ph) infinite}
.ce-bot[data-state=hatching] .ce-bot__life{animation:ce-bot-settle .8s ease-out}
.ce-bot[data-state=working] .ce-bot__pose{transform:rotate(6deg);transition:transform .7s cubic-bezier(.23,1,.32,1)}
.ce-bot[data-state=sleeping] .ce-bot__pose{transform:translateY(2em) rotate(-4deg)}
.ce-bot[data-state=queued] .ce-bot__pose{animation:ce-bot-pace 4s linear var(--ph) infinite}
.ce-bot__arm{animation:ce-bot-wave .95s ease-in-out}
.ce-bot__ring,.ce-bot__pulse{position:absolute;left:10%;right:10%;top:22%;bottom:-2%;display:block}
.ce-bot__ring{opacity:.6}
.ce-bot__pulse{animation:ce-bot-pulse 1.6s cubic-bezier(.23,1,.32,1) infinite}
.ce-bot__ask{position:absolute;left:50%;bottom:100%;transform:translate(-50%,-2px);color:var(--ce-cue-standby);font:italic 600 19px/1 var(--font-text)}
.ce-bot__zs{position:absolute;left:66%;top:4%;display:block;opacity:0;color:var(--ce-text-muted);font-family:var(--font-text);font-style:italic;font-weight:500;line-height:1;animation:ce-bot-z 3.2s ease-out var(--ph) infinite}
.ce-bot__zs>span{position:absolute;left:0;bottom:0}
.ce-bot__wait{position:absolute;left:50%;bottom:calc(100% + 4px);transform:translateX(-50%);display:flex;align-items:center;gap:4px;white-space:nowrap;color:var(--ce-text-muted);font:italic 400 12.5px/1.2 var(--font-text)}
.ce-bot__clock{position:relative;display:block;width:17px;height:17px;flex:none}
.ce-bot__clock>*{position:absolute;inset:0}
.ce-bot__hand{transform:rotate(60deg);animation:ce-bot-spin 3s linear infinite}
.ce-bot__bubble{position:absolute;left:50%;bottom:calc(100% + 6px);width:172px;margin-left:-38px;padding:8px 12px 13px;box-sizing:border-box;color:var(--ce-text);font:italic 400 12.5px/1.32 var(--font-text);text-wrap:pretty}
.ce-bot__bubble>svg{position:absolute;left:0;top:-2px;width:100%;height:calc(100% + 6px);overflow:visible}
.ce-bot__bubble>div{position:relative;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;overflow:hidden}
.ce-bot[data-still] *,.ce-bot[data-still] *::after{animation:none!important;transition:none!important}
.ce-bot[data-still] .ce-bot__pulse{display:none}
.ce-bot[data-still] .ce-bot__zs{opacity:.85}
@keyframes ce-bot-breathe{50%{transform:scale(.9895,1.021)}}
@keyframes ce-bot-bob{50%{transform:translateY(-1.5em) scaleY(1.014)}}
@keyframes ce-bot-call{20%{transform:translateY(-3em) scaleY(1.028)}40%{transform:none}48%{transform:scaleY(.979)}60%{transform:none}}
@keyframes ce-bot-snooze{50%{transform:scale(1.014,.9655)}}
@keyframes ce-bot-settle{0%,30%{transform:none}45%{transform:scale(1.07,.902)}70%{transform:scale(.979,1.035)}100%{transform:none}}
@keyframes ce-bot-pace{0%,100%{transform:translateX(-5em)}47%{transform:translateX(5em)}50%{transform:translateX(5em) scaleX(-1)}97%{transform:translateX(-5em) scaleX(-1)}}
@keyframes ce-bot-squash{30%{transform:scale(1.035,.944)}65%{transform:scale(.979,1.042)}}
@keyframes ce-bot-wave{20%,60%{transform:rotate(125deg)}40%,80%{transform:rotate(95deg)}}
@keyframes ce-bot-blink{0%,46.1%,47.9%,88.1%,89.9%,100%{transform:none}47%,89%{transform:scaleY(.08)}}
@keyframes ce-bot-boil{to{transform:translateX(-300em)}}
@keyframes ce-bot-pulse{0%{transform:scale(.94);opacity:.9}100%{transform:scale(1.2);opacity:0}}
@keyframes ce-bot-spin{from{transform:rotate(0)}to{transform:rotate(360deg)}}
@keyframes ce-bot-z{0%{transform:translate(-4px,6px);opacity:0}30%,70%{opacity:1}100%{transform:translate(8px,-12px);opacity:0}}
${ALL_PROPS.map(propKeyframes).join("\n")}
`;

/** Speech-bubble outline (viewBox 0 0 100 62, stretched), tail bottom-left over the head. */
const WOBBLE_BOX =
  "M3 4 C30 1 70 3 97 2 C99 20 98 40 97 50 C70 52 40 49 30 51 L18 60 L20 51 C12 51 6 52 2 50 C1 35 3 18 3 4Z";
const RING =
  "M0 -27 C16 -28 28 -15 27 1 C27 16 15 27 -1 27 C-17 26 -28 15 -27 -1 C-27 -16 -15 -26 2 -27";

function wash(ink: Ink | `#${string}` | undefined, body: string): string {
  switch (ink) {
    case "paper":
      return "#fffaf0";
    case "wood":
      return "#d6a46c";
    case "metal":
      return "#b9c1cf";
    case "ink":
      return "var(--cb-ink)";
    case "thread":
      return "var(--w-thread)";
    case "glass":
      return "rgba(200,228,238,.6)";
    case "body":
      return body;
    case undefined:
      return "none";
    default:
      return ink;
  }
}

/** Inked parts: the wash sits slightly off the pen line. Dark mode adds a paper rim so ink never sinks into the
 *  canvas (fills: a stroke under the fill; off-body lines: a halo path). */
function InkParts({ parts, body }: { parts: readonly Part[]; body: string }) {
  return parts.map((p) => (
    <g key={p.d}>
      {p.rim && !p.fill && (
        <path
          className="h"
          d={p.d}
          style={{ fill: "none", stroke: "var(--cb-halo)", strokeWidth: (p.w ?? 1) + 1.8 }}
        />
      )}
      {p.fill && (
        <path
          d={p.d}
          transform="translate(0.7 -0.5)"
          fillRule="evenodd"
          style={{
            fill: wash(p.fill, body),
            opacity: 0.88,
            stroke: "var(--cb-rim)",
            strokeWidth: 2.2,
            paintOrder: "stroke",
          }}
        />
      )}
      <path
        d={p.d}
        style={{
          fill: "none",
          stroke: p.fill && !p.stroke ? "var(--cb-ink)" : wash(p.stroke, body),
          strokeWidth: (p.w ?? 1) * 0.95,
        }}
      />
    </g>
  ));
}

interface ArtProps {
  type: BotType;
  variant: number;
  state: BotState;
  lead: boolean;
  persona: Persona | undefined;
  boil: boolean;
  uid: string;
  onDone: () => void;
}

/** Everything static about a bot, plus the CSS-driven layers. Memoised: a gaze change never re-renders it. */
const BotArt = memo(function BotArt({
  type,
  variant,
  state,
  lead,
  persona,
  boil,
  uid,
  onDone,
}: ArtProps) {
  const look = lookOf(type);
  const v = variantOf(type, variant);
  const g = geometry(type);
  const { w } = g;
  const extra = variantParts(type, v);
  const mood = MOOD[state];
  const deep = `color-mix(in srgb, ${v.color} 70%, #1f2433)`;
  const sl = [-w * 0.86, VIEW.cy + 8] as const;
  const sr = [w * 0.86, VIEW.cy + 7] as const;
  const hand = look.prop.at;
  const retiring = state === "retiring";
  const legs = `M${-w * 0.35} ${VIEW.cy + 26}l-1.5 4l-3 0M${w * 0.35} ${VIEW.cy + 26}l1.5 4l3 0`;
  const leftArm = `M${sl[0]} ${sl[1]}q-5 2 -8 8`;
  const rightArm = `M${sr[0]} ${sr[1]}Q${(sr[0] + hand[0]) / 2} ${hand[1] + 3} ${hand[0]} ${hand[1]}`;
  const pen = { fill: "none", stroke: "var(--cb-ink)", strokeWidth: 1.5 } as const;
  const halo = { fill: "none", stroke: "var(--cb-halo)", strokeWidth: 3.6 } as const;
  const flagX = -w * 0.55 - 5;
  const flagY = g.top - 13;
  const leadParts: Part[] = lead
    ? [
        { d: `M${-w * 0.55} ${VIEW.cy - 8}L${flagX} ${flagY}`, stroke: "ink", w: 1.3, rim: true },
        {
          d: `M${flagX} ${flagY}L${flagX - 12} ${flagY + 3.5}L${flagX - 0.8} ${flagY + 7}Z`,
          fill: "thread",
          stroke: "ink",
          w: 0.9,
        },
      ]
    : [];
  const armLayer = (
    <>
      <path className="h" d={leftArm} style={halo} />
      <path d={leftArm} style={pen} />
      <circle
        cx={sl[0] - 8}
        cy={sl[1] + 8.5}
        r="2"
        style={{ fill: v.color, stroke: "var(--cb-ink)", strokeWidth: 1 }}
      />
    </>
  );
  const pivot = [hand[0] + look.prop.pivot[0] - VIEW.x, hand[1] + look.prop.pivot[1] - VIEW.y];

  return (
    <>
      <svg
        className="ce-bot__layer"
        viewBox={VIEWBOX}
        aria-hidden
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <defs>
          <radialGradient id={`${uid}g`} cx="35%" cy="28%" r="80%">
            <stop offset="0" stopColor={`color-mix(in srgb, ${v.color} 55%, #fffaf0)`} />
            <stop offset="0.6" stopColor={v.color} />
            <stop offset="1" stopColor={deep} />
          </radialGradient>
          <clipPath id={`${uid}c`}>
            <path d={g.wash} />
          </clipPath>
        </defs>
        <path
          d={`M${-w} ${VIEW.ground}q${w} 3 ${w * 2} 0`}
          style={{ fill: "none", stroke: "var(--cb-floor)", strokeWidth: 3 }}
        />
        <InkParts parts={leadParts} body={v.color} />
        <path className="h" d={`${legs}${rightArm}`} style={halo} />
        <path d={legs} style={pen} />
        {!retiring && armLayer}
        <path className="h" d={g.lines[0]} style={{ ...halo, strokeWidth: 4.2 }} />
        {/* watercolour: a separate shape that bleeds past the ink */}
        <path
          d={g.wash}
          transform="translate(1.4 -0.8)"
          style={{ fill: `url(#${uid}g)`, opacity: 0.92 }}
        />
        <path
          d={g.wash}
          transform="translate(1.4 -0.8)"
          style={{ fill: "none", stroke: deep, strokeWidth: 1.4, opacity: 0.35 }}
        />
        <g clipPath={`url(#${uid}c)`}>
          <path
            d={g.hatch}
            style={{ fill: "none", stroke: "var(--cb-graphite)", strokeWidth: 0.6, opacity: 0.55 }}
          />
          {v.pattern === "dots" && <path d={extra.pattern} style={{ fill: deep }} />}
          {v.pattern === "stripes" && (
            <path d={extra.pattern} style={{ fill: "none", stroke: deep, strokeWidth: 2.2 }} />
          )}
        </g>
        {!boil && <path d={g.lines[0]} style={pen} />}
      </svg>
      {boil && (
        // One animated element: the three takes side by side, stepped through a clip.
        <span className="ce-bot__layer ce-bot__boil">
          <svg
            className="ce-bot__strip"
            viewBox={`${VIEW.x} ${VIEW.y} ${VIEW.w * 3} ${VIEW.h}`}
            aria-hidden
          >
            {g.lines.map((d, i) => (
              <path
                key={d}
                d={d}
                transform={`translate(${VIEW.w * i} 0)`}
                strokeLinejoin="round"
                style={pen}
              />
            ))}
          </svg>
        </span>
      )}
      <svg
        className="ce-bot__layer"
        viewBox={VIEWBOX}
        aria-hidden
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <InkParts parts={look.accessory} body={v.color} />
        <InkParts parts={extra.head} body={v.color} />
        {persona && (
          <g transform={`translate(${-w * 0.42} 24)`}>
            <circle r="5.6" style={{ fill: persona.color, opacity: 0.92 }} />
            <circle
              r="6"
              cx="0.4"
              cy="-0.3"
              style={{ fill: "none", stroke: "var(--cb-ink)", strokeWidth: 1 }}
            />
            <path
              d={persona.glyph}
              transform="scale(0.75)"
              fillRule="evenodd"
              style={{ fill: "#fffaf0" }}
            />
          </g>
        )}
        <FaceInk type={type} mood={mood} />
        <path d={rightArm} style={pen} />
      </svg>
      {retiring && (
        <svg
          className="ce-bot__layer ce-bot__arm"
          viewBox={VIEWBOX}
          aria-hidden
          strokeLinecap="round"
          style={{ transformOrigin: `${sl[0] - VIEW.x}em ${sl[1] - VIEW.y}em` }}
          onAnimationEnd={(e) => {
            if (e.target === e.currentTarget) onDone();
          }}
        >
          {armLayer}
        </svg>
      )}
      <span
        className="ce-bot__layer"
        style={{
          transformOrigin: `${pivot[0]}em ${pivot[1]}em`,
          animation: boil
            ? `ce-bot-prop-${look.prop.id} ${look.prop.work.duration}s ease-in-out infinite`
            : undefined,
        }}
      >
        <svg
          viewBox={VIEWBOX}
          width="100%"
          height="100%"
          overflow="visible"
          aria-hidden
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <g transform={`translate(${hand[0]} ${hand[1]})`}>
            <InkParts parts={look.prop.parts} body={v.color} />
            <circle r="2" style={{ fill: v.color, stroke: "var(--cb-ink)", strokeWidth: 1 }} />
          </g>
        </svg>
      </span>
    </>
  );
});

/** A Burrow bot: a button that wears its state. See the file header for the cost model. */
export const Bot = forwardRef<HTMLDivElement, BotProps>(function Bot(
  {
    type,
    variant,
    state,
    name,
    roleLabel,
    lead = false,
    waitReason,
    bubble,
    gaze,
    onActivate,
    onDone,
    size = 64,
    className,
    style,
  },
  ref,
) {
  const reduced = useMotionReduced();
  const uid = `cb${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const u = unitPx(type, size);
  const mood = MOOD[state];
  const persona = personaOf(type, roleLabel);
  const label = botLabel({ type, name, state, role: roleLabel, lead, waitReason });
  const act = useRef<HTMLSpanElement>(null);
  const done = useRef(onDone);
  useEffect(() => {
    done.current = onDone;
  }, [onDone]);
  const fireDone = useRef(() => done.current?.()).current;
  useEffect(() => {
    if (reduced && (state === "hatching" || state === "retiring")) done.current?.();
  }, [reduced, state]);

  const pale = faceInk(variantOf(type, variant).color);
  const phase = -Math.round(rng(`phase:${name}`)() * 300) / 100;
  const showBubble = state === "working" && bubble != null && bubble !== false;
  const bubbleId = `${uid}b`;

  const activate = () => {
    const el = act.current;
    if (!reduced && el && typeof el.animate === "function") {
      const hop = 7 * u;
      el.animate(
        [
          { transform: "none" },
          { transform: `translateY(${u}px) scale(1.056,.916)`, offset: 0.18 },
          { transform: `translateY(${-hop}px) scale(.965,1.056)`, offset: 0.5 },
          { transform: "translateY(0) scale(1.035,.951)", offset: 0.82 },
          { transform: "none" },
        ],
        { duration: 550, easing: "ease-out" },
      );
    }
    onActivate?.();
  };

  return (
    <div
      ref={ref}
      className={className ? `ce-bot ${className}` : "ce-bot"}
      data-state={state}
      data-type={type}
      data-variant={variant}
      data-lead={lead || undefined}
      data-still={reduced || undefined}
      style={
        {
          ...style,
          "--u": `${u}px`,
          "--ph": `${phase}s`,
          ...(pale ? { "--cb-face": pale.face, "--cb-glint": pale.glint } : null),
          width: BOX.w * u,
          height: BOX.h * u,
        } as CSSProperties
      }
    >
      <style href="ce-bot" precedence="default">
        {CSS}
      </style>
      {showBubble && (
        <div className="ce-bot__bubble" id={bubbleId}>
          <svg viewBox="0 0 100 62" preserveAspectRatio="none" aria-hidden>
            <path
              d={WOBBLE_BOX}
              transform="translate(1 1)"
              style={{
                fill: `color-mix(in srgb, ${variantOf(type, variant).color} 30%, transparent)`,
              }}
            />
            <path
              d={WOBBLE_BOX}
              vectorEffect="non-scaling-stroke"
              strokeLinejoin="round"
              style={{
                fill: "var(--cb-bubble)",
                stroke: "var(--cb-bubble-line)",
                strokeWidth: 1.3,
              }}
            />
          </svg>
          <div>{bubble}</div>
        </div>
      )}
      {state === "queued" && (
        <span className="ce-bot__wait" aria-hidden>
          <span className="ce-bot__clock">
            <svg viewBox="-7 -7 14 14" overflow="visible" aria-hidden>
              <path
                d="M0 -5.8 C3.6 -6 6 -3.2 5.8 0.2 C5.6 3.6 3 6 -0.2 5.8 C-3.8 5.6 -6 3 -5.8 -0.4 C-5.6 -3.4 -3.4 -5.4 0.6 -5.9 M0 0 L2.6 0.4"
                strokeLinecap="round"
                style={{ fill: "none", stroke: "var(--ce-text-muted)", strokeWidth: 1.1 }}
              />
            </svg>
            <svg className="ce-bot__hand" viewBox="-7 -7 14 14" overflow="visible" aria-hidden>
              <path
                d="M0 0 L0 -4"
                strokeLinecap="round"
                style={{ stroke: "var(--ce-text-muted)", strokeWidth: 1 }}
              />
            </svg>
          </span>
          {waitReason?.trim() || "waiting"}…
        </span>
      )}
      <button
        type="button"
        className="ce-bot__hit"
        aria-label={label}
        aria-describedby={showBubble ? bubbleId : undefined}
        onClick={activate}
      >
        <span className="ce-bot__lift">
          <span className="ce-bot__act" ref={act}>
            {state === "needs-you" && (
              <>
                <span className="ce-bot__ring" aria-hidden>
                  <Ring />
                </span>
                <span className="ce-bot__pulse" aria-hidden>
                  <Ring />
                </span>
              </>
            )}
            <span className="ce-bot__pose">
              <span
                className="ce-bot__life"
                onAnimationEnd={(e) => {
                  if (e.target === e.currentTarget && state === "hatching") fireDone();
                }}
              >
                <BotArt
                  type={type}
                  variant={variant}
                  state={state}
                  lead={lead}
                  persona={persona}
                  boil={state === "working" && !reduced}
                  uid={uid}
                  onDone={fireDone}
                />
                {mood.eyes === "open" && (
                  <span className="ce-bot__layer">
                    <BotEyes
                      type={type}
                      seed={name}
                      gaze={gaze ?? REST_GAZE[state]}
                      blink={!reduced}
                      reduced={reduced}
                    />
                  </span>
                )}
              </span>
            </span>
            {state === "sleeping" && (
              // One drifting cluster per sleeper (one animated element, not three).
              <span className="ce-bot__zs" aria-hidden>
                {[0, 1, 2].map((i) => (
                  <span
                    key={i}
                    style={{
                      fontSize: 10 + i * 3,
                      transform: `translate(${i * 6}px, ${-i * 8}px)`,
                    }}
                  >
                    z
                  </span>
                ))}
              </span>
            )}
            {state === "needs-you" && (
              <span className="ce-bot__ask" aria-hidden>
                ?
              </span>
            )}
          </span>
        </span>
        <span className="ce-bot__tag" aria-hidden>
          {name}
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
          <small>
            {roleLabel?.trim() || lookOf(type).role}
            {lead ? " · lead" : ""}
          </small>
        </span>
      </button>
    </div>
  );
});

/** The reserved "needs you" ring: amber (cue standby), used by no other state. */
function Ring() {
  return (
    <svg viewBox="-30 -30 60 60" width="100%" height="100%" overflow="visible" aria-hidden>
      <path
        d={RING}
        strokeLinecap="round"
        style={{ fill: "none", stroke: "var(--ce-cue-standby)", strokeWidth: 2.6 }}
      />
    </svg>
  );
}
