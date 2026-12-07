/* <CriticsCorner>: the critics' huddle around a live thumbnail of the game (Burrow spec §3.1 "In the Burrow", §6).

   What you see, by phase:
     playing     the critics stand in a horseshoe under the thumbnail, all busy (outline boil, bob), looking at it
     filing      each finding drops a Polaroid on the table (≤ 3, newer on top, older ones settle) with a red circle
                 drawn round the evidence, and the critic's bubble opens and types the quip in
     voting      sealed-ballot bubbles overlap beside each critic, with a reaction (thumbs-up / frown / steam puff);
                 no severities are shown
     cross-exam  stance bubbles (backs / disputes / unsure) with the same reactions; a critic who disputes from above
                 the others' median puffs steam
     done        bubbles leave, the verdicts (tallies) appear for the first time, the grumbles meter has drained

   Choreography of one filed finding (t = 0 when its prop arrives): Polaroid drop + spring at 0 → circle draws at
   0.28 s (0.45 s) → bubble pops at 0.06 s → typing starts 0.14 s after the bubble mounts. Votes / stances stagger
   by 90 ms per critic; the reaction glyph pops 180 ms after its bubble; steam wisps rise once at 0.35 s.
   Exits are 150 ms. Only transform and opacity (and pathLength on the circle) animate; typing writes one text node.
   The grumbles fill is `scaleX` on a spring (0.8 s, no bounce) so it drains smoothly as fixes land.
   Reduced motion: static layout in its final pose: no pops, no typing, no draw, no steam travel.

   Props are all data: the host owns the protocol (phase, votes, positions, grumbles); this renders them. */
import type { FindingRecord, Severity } from "@ce/contracts";
import { AnimatePresence, motion } from "motion/react";
import { type CSSProperties, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { TypeOn } from "../../components/motion/TypeOn";
import { useMotionReduced } from "../../theme/use-motion-reduced";
import { Bot } from "../bots/Bot";
import { type BotState, personaOf } from "../bots/bot-look";
import { DotStage, type StageDot } from "../dots/DotStage";
import { useDotDetail } from "../dots/dot-detail";
import { SWARM_STYLES } from "../dots/swarm";
import {
  bubblesFor,
  type CornerBubble,
  type CriticSpec,
  type CriticsPhase,
  criticMoods,
  grumbleWord,
  layoutCritics,
  type Position,
  personaLabel,
  phaseCaption,
  polaroidCaption,
  type Reaction,
  tallies,
  type Vote,
  visiblePolaroids,
} from "./critics-model";
import { Polaroid } from "./Polaroid";

export interface CriticsCornerProps {
  critics: readonly CriticSpec[];
  /** The live game thumbnail (image URL or data URI). */
  thumbnail?: string;
  findings: readonly FindingRecord[];
  /** Screenshot images by shot id (URL or data URI), for findings with `shot` evidence. */
  shots?: Readonly<Record<string, string>>;
  phase: CriticsPhase;
  votes?: readonly Vote[];
  positions?: readonly Position[];
  /** 0–1: how much of the original grievance is still open. */
  grumbles: number;
  onOpenFinding?: (findingId: string) => void;
  /** How the critics are drawn: ink-and-wash bots (default) or Dots on one particle stage. */
  figures?: "bots" | "dots";
}

/** With Dot critics the Polaroids land higher and pile on the left (the flank critics stand under them). */
const DOT_POLAROID_SLOTS: readonly { x: number; y: number }[] = [
  { x: 16, y: 26 },
  { x: 84, y: 26 },
  { x: 19, y: 29 },
];

/** Critic Dots are three quarters of a crowd Dot (the corner is a small stage). Each stands on a spacer at its seat
 *  (feet at the slot), its centre `DOT_FEET` above the feet; the spacer reaches over the Dot's icon so bubbles open
 *  above it, about where the ink-and-wash bot's head was. */
const DOT_SCALE = 0.75;
const DOT_SPACER = { w: 44, h: 78 };
const DOT_FEET = 21;

interface CriticFigure {
  spec: CriticSpec;
  slot: { x: number; y: number };
  state: BotState;
  label: string;
  gaze: { x: number; y: number };
}

/** The critics as Dots: one stage over the corner's stage, each Dot at its seat. */
function CriticDots({ figures }: { figures: readonly CriticFigure[] }) {
  const host = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const detail = useDotDetail();
  const look = useMemo(() => {
    const base = SWARM_STYLES[detail];
    return { ...base, radius: base.radius * DOT_SCALE, size: base.size * 0.9 };
  }, [detail]);
  useLayoutEffect(() => {
    const el = host.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => {
      if (!e) return;
      const w = Math.round(e.contentRect.width);
      const h = Math.round(e.contentRect.height);
      setSize((s) => (s.w === w && s.h === h ? s : { w, h }));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const dots = useMemo<StageDot[]>(
    () =>
      figures.map((f) => ({
        id: f.spec.botId,
        type: "critic",
        variant: f.spec.variant,
        state: f.state,
        name: f.spec.name,
        roleLabel: f.label,
        x: (f.slot.x / 100) * size.w,
        y: (f.slot.y / 100) * size.h - DOT_FEET,
        gaze: f.gaze,
      })),
    [figures, size.w, size.h],
  );
  return (
    <div ref={host} className="ce-corner__dots" data-testid="critic-dots">
      {size.w > 0 ? (
        <DotStage
          dots={dots}
          look={look}
          decorative
          passThrough
          style={{ width: size.w, height: size.h }}
        />
      ) : null}
    </div>
  );
}

const CSS = `
.ce-corner{display:block;width:100%;min-width:560px;color:var(--ce-text);font:400 13.5px/1.3 var(--font-ui)}
.ce-corner__stage{position:relative;width:100%;aspect-ratio:16/9.6;overflow:hidden;border-radius:var(--radius-lg);background:radial-gradient(120% 90% at 50% 8%,var(--ce-surface-raised),var(--ce-board) 70%);box-shadow:inset 0 0 0 1px var(--ce-line-soft)}
.ce-corner__cap{position:absolute;left:14px;top:10px;z-index:50;margin:0;color:var(--ce-text-muted);font:italic 400 12.5px/1.2 var(--font-text)}
.ce-corner__cap b{font:600 12.5px/1.2 var(--font-ui);font-style:normal;color:var(--ce-text);letter-spacing:.01em}
.ce-corner__screen{position:absolute;left:50%;top:5%;width:37%;translate:-50% 0;aspect-ratio:16/10;overflow:hidden;border:2px solid var(--ce-text);border-radius:var(--radius-sm);background:repeating-linear-gradient(135deg,var(--ce-board-well) 0 7px,var(--ce-board) 7px 14px);box-shadow:var(--ce-shadow-2)}
.ce-corner__screen img{display:block;width:100%;height:100%;object-fit:cover;animation:ce-corner-fade .24s cubic-bezier(.23,1,.32,1)}
.ce-corner__empty{position:absolute;inset:0;display:grid;place-items:center;padding:12px;color:var(--ce-text-muted);font:italic 400 12.5px/1.3 var(--font-text);text-align:center}
.ce-corner__live{position:absolute;left:6px;top:6px;display:flex;align-items:center;gap:5px;padding:2px 7px 2px 6px;border-radius:99px;background:var(--ce-glass);color:var(--ce-text);font:600 10.5px/1.2 var(--font-ui);letter-spacing:.04em;text-transform:uppercase}
.ce-corner__live::before{content:"";width:6px;height:6px;border-radius:50%;background:var(--ce-cue-go)}
.ce-corner__critic{position:absolute;display:block;translate:-50% -100%}
.ce-corner__critic .ce-bot{display:block}
.ce-corner__dots{position:absolute;inset:0;z-index:35;pointer-events:none}
.ce-corner[data-figures=dots] .ce-corner__stage{aspect-ratio:16/11}
.ce-corner[data-figures=dots] .ce-corner__screen{top:34px}
.ce-corner[data-figures=dots] .ce-polaroid{scale:.8}
.ce-cb[data-below]{bottom:auto;top:calc(100% + 10px)}
.ce-cb[data-below]::after{bottom:auto;top:-6.5px;border-width:1.3px 0 0 1.3px}
.ce-corner__spacer{display:block;width:${DOT_SPACER.w}px;height:${DOT_SPACER.h}px}
.ce-cb{position:absolute;bottom:calc(100% + 6px);left:50%;box-sizing:border-box;padding:8px 12px;border:1.3px solid var(--cb-bubble-line);border-radius:14px 11px 15px 10px/11px 14px 10px 13px;background:var(--cb-bubble);box-shadow:2px 2px 0 color-mix(in srgb,var(--cb-tint) 34%,transparent);color:var(--ce-text);font:italic 400 12.5px/1.32 var(--font-text);text-wrap:pretty}
.ce-cb[data-kind=quip]{width:196px}
.ce-cb:not([data-kind=quip]){width:max-content;max-width:150px;padding:6px 12px 6px 10px;font-size:12px}
.ce-cb::after{content:"";position:absolute;left:var(--tail);bottom:-6.5px;width:10px;height:10px;margin-left:-5px;border:solid var(--cb-bubble-line);border-width:0 1.3px 1.3px 0;background:var(--cb-bubble);transform:rotate(45deg)}
.ce-cb[data-stack="1"]{filter:saturate(.8)}
.ce-cb[data-stack="1"]::after{display:none}
.ce-cb__body{position:relative;display:block}
.ce-cb__sizer{display:block;visibility:hidden}
.ce-cb__sizer::after{content:attr(data-text)}
.ce-cb__live{position:absolute;inset:0;display:block}
.ce-cb__react{position:absolute;right:-9px;top:-11px;display:grid;place-items:center;width:22px;height:22px;border-radius:50%;background:var(--ce-surface-raised);box-shadow:0 0 0 1.3px var(--cb-bubble-line)}
.ce-cb__steam{position:absolute;left:50%;bottom:100%;width:26px;height:20px;margin-left:-13px;overflow:visible;pointer-events:none}
.ce-meter{display:flex;align-items:center;gap:10px;min-width:0}
.ce-meter__label{font:600 12.5px/1.2 var(--font-ui)}
.ce-meter__track{position:relative;display:block;flex:none;width:168px;height:10px;border-radius:99px;overflow:hidden;background:var(--ce-board-well);box-shadow:inset 0 0 0 1px var(--ce-line)}
.ce-meter__fill{position:absolute;inset:0;display:block;border-radius:inherit;background:var(--ce-danger);transform-origin:0 50%}
.ce-meter__word{color:var(--ce-text-muted);font:italic 400 12.5px/1.2 var(--font-text)}
.ce-tallies{display:flex;flex-direction:column;gap:4px;min-width:0;margin:0;padding:0;list-style:none}
.ce-tally{appearance:none;display:flex;align-items:baseline;gap:8px;width:100%;margin:0;padding:3px 8px;border:0;border-left:3px solid var(--sev);border-radius:var(--radius-xs);background:var(--ce-surface);color:var(--ce-text);font:inherit;text-align:left;cursor:pointer;box-shadow:var(--ce-shadow-1);transition:background-color .18s cubic-bezier(.23,1,.32,1)}
.ce-tally:hover{background:var(--ce-surface-raised)}
.ce-tally:active{transform:scale(.99)}
.ce-tally:focus-visible{outline:2px solid var(--ce-focus);outline-offset:2px}
.ce-tally b{flex:none;font:600 11.5px/1.2 var(--font-ui);letter-spacing:.03em;text-transform:uppercase;min-width:6.2ch}
.ce-tally span{flex:1;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font:400 12.5px/1.3 var(--font-text)}
.ce-tally small{flex:none;color:var(--ce-text-muted);font:400 11.5px/1.2 var(--font-ui)}
.ce-corner[data-still] *{animation:none!important}
@keyframes ce-corner-fade{from{opacity:0}}
`;

const SEVERITY_VAR: Record<Severity, string> = {
  blocker: "var(--ce-danger)",
  major: "var(--ce-warning)",
  minor: "var(--ce-text-muted)",
  nit: "var(--ce-text-faint)",
};
const REACTION_LABEL: Record<Reaction, string> = {
  "thumbs-up": "thumbs up",
  frown: "frown",
  steam: "steaming: escalated",
  unsure: "unsure",
};
const EASE_OUT = [0.23, 1, 0.32, 1] as const;

/** Small hand-inked glyphs; each differs in shape, never colour alone. */
function Glyph({ kind }: { kind: Reaction }) {
  const pen = { fill: "none", stroke: "var(--ce-text)", strokeWidth: 1.3 } as const;
  return (
    <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden strokeLinecap="round">
      {kind === "thumbs-up" && (
        <>
          <path
            d="M3 9.2h2.8v7.3H3z"
            style={{ ...pen, fill: "color-mix(in srgb,var(--ce-success) 40%,transparent)" }}
          />
          <path
            d="M6.4 9.2 9.2 3.6c1.3-.2 2.2.8 1.9 2l-.6 2.6H15c1.1 0 1.9 1 1.7 2l-.9 5.4c-.2.9-.9 1.4-1.8 1.4H6.4z"
            style={{ ...pen, fill: "color-mix(in srgb,var(--ce-success) 40%,transparent)" }}
            strokeLinejoin="round"
          />
        </>
      )}
      {kind === "frown" && (
        <>
          <circle cx="10" cy="10" r="7.2" style={pen} />
          <path d="M7 7.6v1.2M13 7.6v1.2" style={{ ...pen, strokeWidth: 1.7 }} />
          <path d="M6.6 14c1.2-1.9 5.6-1.9 6.8 0" style={pen} />
        </>
      )}
      {kind === "steam" && (
        <>
          <circle
            cx="10"
            cy="10.6"
            r="6.6"
            style={{ ...pen, fill: "color-mix(in srgb,var(--ce-danger) 38%,transparent)" }}
          />
          <path d="M5.8 7.4 9 8.6M14.2 7.4 11 8.6" style={pen} />
          <path d="M7.4 14.1c1.4-1.2 3.8-1.2 5.2 0" style={pen} />
        </>
      )}
      {kind === "unsure" && (
        <>
          <circle cx="10" cy="10" r="7.2" style={pen} />
          <path d="M7.8 8.1c0-3 4.6-3 4.6-.2 0 1.6-2.4 1.7-2.4 3.4M10 14.2v.1" style={pen} />
        </>
      )}
    </svg>
  );
}

/** Three wisps that rise once from the bubble's edge: the escalation puff. */
function Steam({ reduced }: { reduced: boolean }) {
  return (
    <svg className="ce-cb__steam" viewBox="0 0 26 20" aria-hidden>
      {[
        { d: "M5 18c-3-3 2-5-1-8", dx: -2, delay: 0 },
        { d: "M13 18c-3-3 2-5-1-9", dx: 0, delay: 0.1 },
        { d: "M21 18c-3-3 2-5-1-8", dx: 2, delay: 0.2 },
      ].map(({ d, dx, delay }) => (
        <motion.path
          key={d}
          d={d}
          fill="none"
          strokeLinecap="round"
          style={{ stroke: "var(--ce-danger)", strokeWidth: 1.6 }}
          initial={reduced ? false : { opacity: 0, y: 3, x: 0 }}
          animate={
            reduced ? { opacity: 0.85, y: -2, x: dx } : { opacity: [0, 0.95, 0], y: -9, x: dx }
          }
          transition={
            reduced
              ? { duration: 0 }
              : { duration: 0.95, delay: 0.35 + delay, ease: EASE_OUT, times: [0, 0.3, 1] }
          }
        />
      ))}
    </svg>
  );
}

interface BubbleViewProps {
  bubble: CornerBubble;
  /** Where the speaker's head sits along the bubble's width, 0–1 (the tail points there). */
  tail: number;
  tint: string;
  /** Stagger index for votes and stances. */
  index: number;
  reduced: boolean;
  /** Under the critic's feet instead of over its head (a flank critic's ballot, clear of the Polaroids above). */
  below?: boolean;
}

function BubbleView({ bubble, tail, tint, index, reduced, below = false }: BubbleViewProps) {
  const quip = bubble.kind === "quip";
  const behind = bubble.stack > 0;
  const [typing, setTyping] = useState(false);
  const delay = quip ? 0.06 : index * 0.09;
  useEffect(() => {
    if (reduced || !quip) return;
    const t = setTimeout(() => setTyping(true), (delay + 0.14) * 1000);
    return () => clearTimeout(t);
  }, [reduced, quip, delay]);

  return (
    <motion.div
      className="ce-cb"
      data-testid="critic-bubble"
      data-kind={bubble.kind}
      data-stack={bubble.stack}
      data-finding={bubble.findingId}
      data-reaction={bubble.reaction ?? undefined}
      data-below={below || undefined}
      style={
        {
          "--tail": `${tail * 100}%`,
          "--cb-tint": tint,
          translate: `${-tail * 100}% 0`,
          transformOrigin: `${tail * 100}% 100%`,
          zIndex: behind ? 0 : 1,
        } as CSSProperties
      }
      initial={reduced ? false : { opacity: 0, scale: 0.82, y: 6 }}
      animate={{
        opacity: behind ? 0.9 : 1,
        scale: 1,
        y: behind ? -24 : 0,
        x: behind ? 16 : 0,
        rotate: behind ? 2.5 : quip ? -0.8 : -1.2,
      }}
      exit={reduced ? undefined : { opacity: 0, scale: 0.96, transition: { duration: 0.15 } }}
      transition={
        reduced
          ? { duration: 0 }
          : {
              type: "spring",
              visualDuration: 0.3,
              bounce: 0.18,
              delay,
              opacity: { duration: 0.18, delay, ease: EASE_OUT },
            }
      }
    >
      {quip ? (
        <span className="ce-cb__body">
          <span className="ce-cb__sizer" data-text={bubble.text} aria-hidden />
          <span className="ce-cb__live">
            <TypeOn text={reduced || typing ? bubble.text : ""} cps={70} />
          </span>
        </span>
      ) : (
        <span className="ce-cb__body">{bubble.text}</span>
      )}
      {bubble.reaction && (
        <motion.span
          className="ce-cb__react"
          role="img"
          aria-label={REACTION_LABEL[bubble.reaction]}
          data-testid="reaction"
          data-reaction={bubble.reaction}
          initial={reduced ? false : { scale: 0.3, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          transition={
            reduced
              ? { duration: 0 }
              : { type: "spring", visualDuration: 0.3, bounce: 0.4, delay: delay + 0.18 }
          }
        >
          <Glyph kind={bubble.reaction} />
          {bubble.reaction === "steam" && !behind && <Steam reduced={reduced} />}
        </motion.span>
      )}
    </motion.div>
  );
}

function GrumblesMeter({ value, reduced }: { value: number; reduced: boolean }) {
  const v = Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0));
  const word = grumbleWord(v);
  return (
    // biome-ignore lint/a11y/useSemanticElements: an animated custom bar; <meter> cannot be spring-driven or restyled this far
    <div
      className="ce-meter"
      role="meter"
      aria-label="Grumbles"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(v * 100)}
      aria-valuetext={word}
      data-testid="grumbles"
      data-value={v.toFixed(2)}
    >
      <span className="ce-meter__label">Grumbles</span>
      <span className="ce-meter__track" aria-hidden>
        <motion.span
          className="ce-meter__fill"
          initial={false}
          animate={{ scaleX: v }}
          transition={
            reduced ? { duration: 0 } : { type: "spring", visualDuration: 0.8, bounce: 0 }
          }
        />
      </span>
      <span className="ce-meter__word">{word}</span>
    </div>
  );
}

export function CriticsCorner({
  critics,
  thumbnail,
  findings,
  shots = {},
  phase,
  votes,
  positions,
  grumbles,
  onOpenFinding,
  figures = "bots",
}: CriticsCornerProps) {
  const reduced = useMotionReduced();
  // Dot critics stand a little lower than the ink-and-wash bots (their bubbles then clear the Polaroids).
  const slots = useMemo(
    () =>
      layoutCritics(critics.length).map((s) =>
        figures === "dots" ? { x: s.x, y: Math.min(s.y + 8, 92) } : s,
      ),
    [critics.length, figures],
  );
  const bubbles = useMemo(
    () => bubblesFor({ phase, critics, findings, votes, positions }),
    [phase, critics, findings, votes, positions],
  );
  const moods = useMemo(() => criticMoods(phase, critics, bubbles), [phase, critics, bubbles]);
  const polaroids = useMemo(() => visiblePolaroids(findings, shots), [findings, shots]);
  const verdicts = useMemo(() => tallies(phase, findings, votes), [phase, findings, votes]);
  const byId = useMemo(() => new Map(findings.map((f) => [f.id, f] as const)), [findings]);
  const dotFigures = useMemo<CriticFigure[]>(
    () =>
      critics.flatMap((c, i) => {
        const slot = slots[i];
        if (!slot) return [];
        return [
          {
            spec: c,
            slot,
            state: moods[c.botId] ?? "idle",
            label: personaLabel(c.persona),
            gaze: { x: Math.max(-1, Math.min(1, (50 - slot.x) / 30)), y: -0.7 },
          },
        ];
      }),
    [critics, slots, moods],
  );

  return (
    <section
      className="ce-corner"
      aria-label="Critics' corner"
      data-phase={phase}
      data-figures={figures}
      data-still={reduced || undefined}
    >
      <style href="ce-corner" precedence="default">
        {CSS}
      </style>
      <div className="ce-corner__stage">
        <p className="ce-corner__cap">
          <b>Critics' corner</b> · {phaseCaption(phase)}
        </p>

        <div className="ce-corner__screen" data-testid="thumbnail">
          {thumbnail ? (
            <img key={thumbnail} src={thumbnail} alt="Live thumbnail of the game" />
          ) : (
            <span className="ce-corner__empty">Waiting for the first frame…</span>
          )}
          {thumbnail && (phase === "playing" || phase === "filing") && (
            <span className="ce-corner__live">live</span>
          )}
        </div>

        <AnimatePresence>
          {polaroids.map((p) => {
            const f = byId.get(p.findingId);
            if (!f) return null;
            return (
              <Polaroid
                key={p.findingId}
                findingId={p.findingId}
                src={p.shotId ? shots[p.shotId] : undefined}
                note={p.note}
                region={p.region}
                claim={f.claim}
                caption={polaroidCaption(f)}
                slot={
                  figures === "dots"
                    ? (DOT_POLAROID_SLOTS[p.order % DOT_POLAROID_SLOTS.length] ?? p.slot)
                    : p.slot
                }
                age={p.age}
                tilt={p.tilt}
                order={p.order}
                onOpen={onOpenFinding}
              />
            );
          })}
        </AnimatePresence>

        {critics.map((c, i) => {
          const slot = slots[i];
          if (!slot) return null;
          const mine = bubbles.filter((b) => b.botId === c.botId);
          const label = personaLabel(c.persona);
          const tint = personaOf("critic", label)?.color ?? "#7d8597";
          // The tail points down at the critic's head; flank critics lean their bubble outward, off the thumbnail.
          const tail = slot.x < 30 ? 0.3 : slot.x > 70 ? 0.7 : 0.5;
          const gaze = {
            x: Math.max(-1, Math.min(1, (50 - slot.x) / 30)),
            y: -0.7,
          };
          return (
            <motion.div
              key={c.botId}
              className="ce-corner__critic"
              data-testid="critic"
              data-bot={c.botId}
              data-persona={c.persona}
              style={{ left: `${slot.x}%`, top: `${slot.y}%`, zIndex: mine.length > 0 ? 40 : 30 }}
              initial={reduced ? false : { opacity: 0, y: 14 }}
              animate={{ opacity: 1, y: 0 }}
              transition={
                reduced
                  ? { duration: 0 }
                  : { type: "spring", visualDuration: 0.35, bounce: 0, delay: i * 0.07 }
              }
            >
              {figures === "dots" ? (
                <span className="ce-corner__spacer" aria-hidden />
              ) : (
                <Bot
                  type="critic"
                  variant={c.variant}
                  state={moods[c.botId] ?? "idle"}
                  name={c.name}
                  roleLabel={label}
                  gaze={gaze}
                  size={66}
                />
              )}
              <AnimatePresence>
                {mine.map((b) => (
                  <BubbleView
                    key={b.id}
                    bubble={b}
                    tail={tail}
                    tint={tint}
                    index={i}
                    reduced={reduced}
                    below={figures === "dots" && b.kind !== "quip" && slot.x !== 50}
                  />
                ))}
              </AnimatePresence>
            </motion.div>
          );
        })}
        {figures === "dots" ? <CriticDots figures={dotFigures} /> : null}
      </div>

      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "flex-start",
          gap: "10px 24px",
          padding: "12px 4px 0",
        }}
      >
        <GrumblesMeter value={grumbles} reduced={reduced} />
        {verdicts && verdicts.length > 0 && (
          <ol className="ce-tallies" data-testid="tallies" style={{ flex: "1 1 280px" }}>
            {verdicts.map((t, i) => {
              const f = byId.get(t.findingId);
              return (
                <motion.li
                  key={t.findingId}
                  initial={reduced ? false : { opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={
                    reduced
                      ? { duration: 0 }
                      : { duration: 0.24, delay: 0.1 + i * 0.045, ease: EASE_OUT }
                  }
                >
                  <button
                    type="button"
                    className="ce-tally"
                    style={{ "--sev": SEVERITY_VAR[t.severity] } as CSSProperties}
                    onClick={() => onOpenFinding?.(t.findingId)}
                  >
                    <b>{t.severity}</b>
                    <span>{f?.claim ?? t.findingId}</span>
                    <small>
                      {t.findingId}
                      {t.dissent > 0 ? ` · ${t.dissent} dissent` : ""}
                    </small>
                  </button>
                </motion.li>
              );
            })}
          </ol>
        )}
      </div>
    </section>
  );
}
