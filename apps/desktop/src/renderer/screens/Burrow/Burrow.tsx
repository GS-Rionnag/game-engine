/* <Burrow>: the studio build screen (Burrow spec §6, studio spec §6), composed from the Burrow building blocks.

   Data flow: `events` (a subscribe function) → useBurrowEvents (jitter buffer → burrowReducer, paced hatches and ≤ 3
   flights) → selectors → components. Customer actions leave through the callbacks; the screen never answers itself,
   except the one moment only it knows about (`ui.bot-left`: a retired or done Dot finished leaving).

   Layout (1280 × 800 baseline, down to 1100 × 720; the math is in layout.ts): a slim header (title · phase rail · cost
   meter and pause, or Play), the stage, and the collapsed message strip. The board has first claim on the stage: it
   is never covered and never narrower than its minimum. On the stage: the dataset drawer on the left edge, the Director
   top-left with the chat pill and the crowd strip under it, the board beside or below that corner, and one floating
   card on the right that hugs its content (the peek, or the critics' corner at real size). When the corner has no room
   it is a compact strip under the board that expands into that card's place. When the board would get too narrow, the
   drawer folds to its spine first; then the older of the chat thread and the card closes (the newest wins).

   The crew are Dots (particle swarms) on one WebGL stage laid over the whole stage, under the cards. The crowd
   simulation moves each Dot (it writes positions into a map the stage reads every frame: no React render per frame);
   working Dots stand at work spots on all four sides of the board. A new Dot pours out of the Director; a Dot whose
   work is done celebrates and flies home into the Director; a retired one scatters; then it leaves the crowd. Every
   Dot has a fresh id per spawn, so a re-spawned bot never inherits an old swarm.

   Work bubbles: at most 5 at once (the peeked Dot, then the Dots that changed state most recently, then the ones the
   Director wrote to last); the rest show "…". A 4 Hz pass reads each bubbled Dot's drawn centre and puts its bubble on
   the first free side, clear of the board, the cards, the chat and the other bubbles.

   Cost model (performance gate: 20 Dots + 3 flights at 60 fps): one WebGL draw call for every particle; the crowd's
   rAF loop and the swarm's write only `transform`s; events fold at most once a frame. */
import type {
  BotType,
  BriefEdits,
  CrewControlRequest,
  DatasetWorld,
  EvidenceRef,
  ListProjectFilesResponse,
  ProjectRef,
  StudioAnswer,
} from "@ce/contracts";
import { AnimatePresence, motion } from "motion/react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { BotState } from "../../burrow/bots/bot-look";
import { CrewControls } from "../../burrow/controls/CrewControls";
import { PhaseRail } from "../../burrow/controls/PhaseRail";
import { CriticsCorner } from "../../burrow/critics/CriticsCorner";
import {
  type CriticSpec,
  type CriticsPhase,
  phaseCaption,
  type Vote,
} from "../../burrow/critics/critics-model";
import type { Rect, Vec } from "../../burrow/crowd/crowd-sim";
import { useDotWander } from "../../burrow/crowd/useDotWander";
import type { WanderDot } from "../../burrow/crowd/wander";
import { CrowdStrip } from "../../burrow/director/CrowdStrip";
import type { StripState } from "../../burrow/director/crowd-strip-model";
import { DirectorChat, type DirectorChatRect } from "../../burrow/director/DirectorChat";
import { DotStage, type DotStageHandle, type StageDot } from "../../burrow/dots/DotStage";
import { dotLookOf } from "../../burrow/dots/dot-look";
import { DatasetDrawer } from "../../burrow/drawer/DatasetDrawer";
import { buildDrawer, type DrawerCard } from "../../burrow/drawer/drawer-model";
import type { Note } from "../../burrow/model/burrow-state";
import {
  briefSheet,
  buildStatus,
  type CrowdBot,
  chatHold,
  chatMessages,
  costView,
  criticsView,
  crowdBots,
  crowdStrip,
  currentRound,
  directorView,
  drawerOpened,
  pauseView,
  peekFor,
  phaseOrders,
  studioGame,
} from "../../burrow/model/selectors";
import type { LoadFileText, PeekFileWrite } from "../../burrow/peek/FileDiff";
import { PeekPanel } from "../../burrow/peek/PeekPanel";
import { Button } from "../../components/Button";
import { BudgetCard, PausedHeader, WaiverCard } from "../../studio/NeedsYouCards";
import { fuzzWaiver, gameFrameUrl, newestFileBy } from "../../studio/studio-model";
import { useMotionReduced } from "../../theme/use-motion-reduced";
import type { BurrowEventSource } from "./burrow-pump";
import {
  assignRest,
  assignSpots,
  type BubbleAsk,
  type BubbleSide,
  bubbleHeight,
  bubbleRect,
  DOT_BOX,
  DOT_BOX_DY,
  DOT_REACH,
  DRAWER_OPEN_W,
  DRAWER_SPINE_W,
  dotBoxAt,
  type Place,
  placeBubbles,
  placeOf,
  resolveStage,
  type StageLayout,
  sideOf,
  wanderField,
} from "./layout";
import { type NeedsItem, StudioBoard } from "./StudioBoard";
import { useBurrowEvents } from "./use-burrow-events";

/** A live studio build's side of the screen (R5): the customer's decisions, Peek's reads and the board's game. */
export interface BurrowStudio {
  /** The game being built (the board's play dists and Peek's reads are of this game). */
  ref: ProjectRef;
  answerRound: (round: number, answers: StudioAnswer[]) => Promise<void>;
  approveBrief: (version: number, edits?: BriefEdits) => Promise<void>;
  /** Pause, resume ("continue" after a budget pause), raise a limit, waive a finding. */
  crew: (op: CrewControlRequest["op"]) => Promise<void>;
  /** A file at a version (Peek's line diffs, from `readProjectFile`). */
  readFile: LoadFileText;
  /**
   * The game's files (`listProjectFiles`): Peek falls back to it for a bot whose last write is older than the recent
   * writes the screen keeps (a long build, or a build resumed after a restart).
   */
  listFiles?: () => Promise<ListProjectFilesResponse>;
  /** Stop the build (the budget card's "Stop build"). */
  stop: () => void;
  /** Leave this build for a new one (the unsupported card). */
  newBuild: () => void;
  /** The page of a play dist (default: its `ce-game:` page; stories hand in a stand-in). */
  gameUrl?: (distKey: string) => string;
}

export interface BurrowProps {
  /**
   * Where the events come from: `(onEvent) => unsubscribe`, called once per mount (`window.ce.onEvent` has this
   * shape). Keep it stable: a new function is a new stream and the screen starts over.
   */
  events: BurrowEventSource;
  /** The world's dataset, for the drawer and the peek panel's lore cards. Without it there is no drawer. */
  world?: DatasetWorld;
  /** The customer wrote to the Director; `botId` when it was an "Ask" from a Dot's peek panel. */
  onSendMessage: (text: string, botId?: string) => void;
  onPause: () => void;
  onResume: () => void;
  onStop: (orderId: string) => void;
  onRedo: (orderId: string, note: string) => void;
  /** The build finished: the header offers Play. */
  onPlay: () => void;
  /** The build's caps. The engine reports one cap (`cost.forecast.capUsd`, taken as the soft cap); default hard = 2×. */
  budget?: { softCapUsd?: number; hardCapUsd?: number };
  /** World name for the header. */
  worldName?: string;
  /** A live studio build: the board takes answers and approvals and shows the game; Peek shows file diffs. */
  studio?: BurrowStudio;
  className?: string;
}

/* ---------- sizes ---------- */

/** The crowd strip's width until it has been measured. */
const STRIP_W = 300;
/** Work bubbles shown at once; the rest of the working crew shows "…". */
const MAX_BUBBLES = 5;
/** A walking Dot this far from its work spot shows "…" until it gets there (the crowd spreads Dots that share a spot
 *  a little round it, so this is generous). */
const ARRIVED_PX = 90;
const BUBBLE_TICK_MS = 250;
/** Working Dots stand at their work spot; every other Dot at its own rest place (one Dot each, clear of
 *  everything), else by the Director. */
function targetOf(
  b: CrowdBot,
  l: StageLayout,
  spot: number | undefined,
  rest: Vec | undefined,
): Vec {
  if (b.state === "working") return l.workSpots[spot ?? 0] ?? l.queueSpot;
  return rest ?? l.queueSpot;
}

/** An element's content size, kept current by a ResizeObserver. `el` may come and go (conditional elements). */
function useSize(el: HTMLElement | null) {
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const w = Math.round(entry.contentRect.width);
      const h = Math.round(entry.contentRect.height);
      setSize((s) => (s.w === w && s.h === h ? s : { w, h }));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  return size;
}

/* ---------- message strip ---------- */

const KIND_WORD: Record<string, string> = {
  task: "task",
  result: "result",
  bounce: "sent back",
  say: "says",
  "heads-up": "heads-up",
  ask: "asks",
  consult: "answers",
};

function MessageStrip({
  notes,
  nameOf,
  reduced,
}: {
  notes: readonly Note[];
  nameOf: (id: string) => string;
  reduced: boolean;
}) {
  const [open, setOpen] = useState(false);
  const last = notes.at(-1);
  const listRef = useRef<HTMLOListElement>(null);
  const shown = open ? notes.slice(-80) : [];
  // biome-ignore lint/correctness/useExhaustiveDependencies: follow the newest note while the log is open
  useLayoutEffect(() => {
    const el = listRef.current;
    if (open && el) el.scrollTop = el.scrollHeight;
  }, [open, shown.length]);
  return (
    <div className="relative z-30 h-9 border-t border-line-soft bg-surface font-ui">
      <AnimatePresence>
        {open ? (
          <motion.div
            key="log"
            initial={reduced ? { opacity: 0 } : { opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reduced ? { opacity: 0 } : { opacity: 0, y: 6, transition: { duration: 0.15 } }}
            transition={{ duration: reduced ? 0.2 : 0.24, ease: [0.23, 1, 0.32, 1] }}
            className="absolute inset-x-3 bottom-full mb-2 rounded-lg border border-line bg-surface-raised shadow-3"
          >
            <ol
              ref={listRef}
              aria-label="Messages"
              data-testid="message-log"
              className="m-0 max-h-[min(260px,40vh)] list-none overflow-y-auto overscroll-contain p-2"
            >
              {shown.length === 0 ? (
                <li className="px-2 py-1 font-text text-ui-sm italic text-muted">
                  No messages between Dots yet.
                </li>
              ) : null}
              {shown.map((n) => (
                <li
                  key={n.seq}
                  className="grid grid-cols-[minmax(0,13rem)_minmax(0,1fr)] gap-3 rounded-sm px-2 py-1 text-ui-sm"
                >
                  <span className="truncate text-muted">
                    {nameOf(n.from)} → {nameOf(n.to)} · {KIND_WORD[n.kind] ?? n.kind}
                  </span>
                  <span className="min-w-0 font-text text-text">{n.text}</span>
                </li>
              ))}
            </ol>
          </motion.div>
        ) : null}
      </AnimatePresence>
      <button
        type="button"
        aria-expanded={open}
        data-testid="message-strip"
        onClick={() => setOpen((o) => !o)}
        className="flex h-full w-full cursor-pointer items-center gap-3 px-[22px] text-left text-ui-sm text-muted transition-colors duration-180 ease-out-strong hover:bg-line-soft focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-focus"
      >
        <span className="shrink-0 font-medium text-text">Messages</span>
        <span className="shrink-0 tabular-nums">{notes.length}</span>
        {last ? (
          <span className="min-w-0 truncate">
            {nameOf(last.from)} → {nameOf(last.to)}: <span className="font-text">{last.text}</span>
          </span>
        ) : (
          <span>Nothing sent yet</span>
        )}
        <span className="flex-1" />
        <Chevron up={!open} />
      </button>
    </div>
  );
}

function Chevron({ up, className = "" }: { up: boolean; className?: string }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 12 12"
      className={`size-3 shrink-0 transition-transform duration-180 ease-out-strong ${className}`}
      style={{ transform: up ? undefined : "rotate(180deg)" }}
      fill="none"
    >
      <path
        d="M2.5 7.5 6 4l3.5 3.5"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    </svg>
  );
}

/* ---------- critics ---------- */

type CriticsData = ReturnType<typeof criticsView>;

function criticsPhaseOf(v: CriticsData): CriticsPhase {
  if (v.critique) return "done";
  if (v.findings.some((f) => Object.keys(f.votes).length > 0)) return "voting";
  if (v.findings.length > 0) return "filing";
  return "playing";
}

const SEVERITY_ORDER: Record<string, number> = { blocker: 0, major: 1, minor: 2, nit: 3 };

/** What a finding points at, in a few words, for the strip's little screen (no screenshots reach it yet). */
function evidenceLabel(e: EvidenceRef | undefined): string {
  switch (e?.kind) {
    case "frame":
    case "region":
    case "text":
      return `Frame ${e.frame}`;
    case "shot":
      return "Screenshot";
    case "slug":
      return e.slug;
    case "file":
      return `${e.path.split("/").at(-1) ?? e.path}${e.line ? `:${e.line}` : ""}`;
    case "route":
      return "Winning route";
    case "state-diff":
      return `Frames ${e.fromFrame}–${e.toFrame}`;
    default:
      return "No shot";
  }
}

/** The critics' corner folded to a strip under the board: the screen, the grumbles meter and the top finding. */
function CriticsStrip({
  rect,
  data,
  phase,
  onExpand,
}: {
  rect: Rect;
  data: CriticsData;
  phase: CriticsPhase;
  onExpand: () => void;
}) {
  const open = data.findings.filter((f) => !f.resolved);
  const top = [...(open.length > 0 ? open : data.findings)].sort(
    (a, b) => (SEVERITY_ORDER[a.medianSeverity] ?? 9) - (SEVERITY_ORDER[b.medianSeverity] ?? 9),
  )[0];
  const g = data.grumbles;
  const fill = g.total > 0 ? g.open / g.total : 0;
  return (
    <button
      type="button"
      data-testid="burrow-critics-strip"
      aria-label="Open the critics' corner"
      onClick={onExpand}
      className="bw-card bw-crit-strip absolute flex items-center gap-3 px-2.5 text-left font-ui text-ui-sm"
      style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}
    >
      <span className="bw-crit-screen" data-testid="critics-strip-evidence" aria-hidden>
        {top ? evidenceLabel(top.evidence[0]) : "No shots yet"}
      </span>
      <span className="flex min-w-0 shrink-0 flex-col gap-1">
        <span className="whitespace-nowrap">
          <b className="font-semibold text-text">Critics' corner</b>{" "}
          <i className="font-text text-muted">· {phaseCaption(phase)}</i>
        </span>
        <span className="flex items-center gap-2 text-muted">
          <span className="bw-crit-meter" aria-hidden>
            <i style={{ transform: `scaleX(${fill})` }} />
          </span>
          <span className="tabular-nums">
            {g.open} open{g.resolved > 0 ? ` · ${g.resolved} fixed` : ""}
          </span>
        </span>
      </span>
      {top ? (
        <span className="flex min-w-0 flex-1 items-baseline gap-2 border-l border-line-soft pl-3">
          <b className="bw-crit-sev" data-sev={top.medianSeverity}>
            {top.medianSeverity}
          </b>
          <span className="min-w-0 truncate font-text text-text">{top.claim}</span>
        </span>
      ) : (
        <span className="min-w-0 flex-1 truncate border-l border-line-soft pl-3 font-text italic text-muted">
          Nothing filed yet
        </span>
      )}
      <Chevron up className="rotate-90 text-muted" />
    </button>
  );
}

/* ---------- the screen ---------- */

/* Bubble geometry mirrors layout.ts `bubbleRect` with the Dot's box (DOT_BOX, centred DOT_BOX_DY above the Dot's
   centre). The follower layer's origin is the Dot's drawn centre. Top of the box: -76; bottom: +28. */
const CSS = `
.bw-follow{position:absolute;left:0;top:0;width:0;height:0}
.bw-bubble{position:absolute;box-sizing:border-box;width:172px;padding:7px 11px 8px;border:1px solid var(--ce-line);border-radius:12px;background:var(--ce-surface-raised);box-shadow:var(--ce-shadow-1);color:var(--ce-text);font:italic 400 12.5px/16.5px var(--font-text);text-wrap:pretty;opacity:0;scale:.94;transition:opacity .18s cubic-bezier(.23,1,.32,1),scale .18s cubic-bezier(.23,1,.32,1)}
.bw-bubble::after{content:"";position:absolute;width:9px;height:9px;box-sizing:border-box;background:var(--ce-surface-raised);border:solid var(--ce-line);border-width:0;rotate:45deg}
.bw-follow:is([data-bside=n],[data-bside=nw]) .bw-bubble::after{bottom:-5px;border-width:0 1px 1px 0}
.bw-follow:is([data-bside=s],[data-bside=sw]) .bw-bubble::after{top:-5px;border-width:1px 0 0 1px}
.bw-follow:is([data-bside=n],[data-bside=s]) .bw-bubble::after{left:33.5px}
.bw-follow:is([data-bside=nw],[data-bside=sw]) .bw-bubble::after{left:129.5px}
.bw-follow[data-bside=e] .bw-bubble::after{left:-5px;bottom:12px;border-width:0 0 1px 1px}
.bw-follow[data-bside=w] .bw-bubble::after{right:-5px;bottom:12px;border-width:1px 1px 0 0}
.bw-bubble>span{display:flex;flex-direction:column;justify-content:flex-end;max-height:49.5px;overflow:hidden}
.bw-follow[data-bside=n] .bw-bubble{left:-38px;bottom:82px;transform-origin:38px 100%}
.bw-follow[data-bside=nw] .bw-bubble{left:-134px;bottom:82px;transform-origin:134px 100%}
.bw-follow[data-bside=s] .bw-bubble{left:-38px;top:30px;transform-origin:38px 0}
.bw-follow[data-bside=sw] .bw-bubble{left:-134px;top:30px;transform-origin:134px 0}
.bw-follow[data-bside=e] .bw-bubble{left:24px;bottom:-7px;transform-origin:0 100%}
.bw-follow[data-bside=w] .bw-bubble{left:-196px;bottom:-7px;transform-origin:100% 100%}
.bw-follow:is([data-bside=n],[data-bside=nw],[data-bside=s],[data-bside=sw],[data-bside=e],[data-bside=w]) .bw-bubble{opacity:1;scale:1}
.bw-follow:not([data-bside]) .bw-bubble,.bw-follow[data-bside=none] .bw-bubble{visibility:hidden;transition:opacity .15s cubic-bezier(.23,1,.32,1),scale .15s cubic-bezier(.23,1,.32,1),visibility 0s .15s}
.bw-more{position:absolute;left:14px;top:-40px;display:none;place-items:center;min-width:24px;height:16px;padding:0 5px;border:1px solid var(--ce-line);border-radius:9px;background:var(--ce-surface-raised);box-shadow:var(--ce-shadow-1);color:var(--ce-text);font:italic 600 12px/1 var(--font-text)}
.bw-follow[data-more] .bw-more,.bw-follow[data-bside=none] .bw-more{display:grid}
.bw-ring{position:absolute;left:-30px;top:-30px;width:60px;height:60px;border-radius:50%;box-shadow:0 0 0 2px var(--ce-focus);opacity:.85}
.bw-card{border:1px solid var(--ce-line);border-radius:var(--radius-lg);background:var(--ce-surface);box-shadow:var(--ce-shadow-3)}
.bw-peek{position:absolute;z-index:20;pointer-events:none}
.bw-peek>[data-testid=peek-panel]{inset:0 0 auto 0;width:100%;min-width:0;max-width:none;max-height:100%;border:1px solid var(--ce-line);border-radius:var(--radius-lg);overflow:hidden;pointer-events:auto}
.bw-critics{position:absolute;z-index:15;overflow-y:auto;overscroll-behavior:contain;padding:10px 12px 12px}
.bw-critics .ce-corner{min-width:0}
.bw-critics .ce-tally b,.bw-critics .ce-tally small,.bw-critics .ce-corner__live{font-size:12px}
.bw-crit-strip{z-index:15;cursor:pointer;color:var(--ce-text);transition:background-color .18s cubic-bezier(.23,1,.32,1),transform .12s cubic-bezier(.23,1,.32,1)}
.bw-crit-strip:hover{background:var(--ce-surface-raised)}
.bw-crit-strip:active{transform:scale(.99)}
.bw-crit-strip:focus-visible{outline:2px solid var(--ce-focus);outline-offset:2px}
.bw-crit-screen{flex:none;display:grid;place-items:center;width:64px;height:38px;padding:0 4px;overflow:hidden;border:1.5px solid var(--ce-text);border-radius:var(--radius-sm);background:var(--ce-board-well);color:var(--ce-text-muted);font:600 10px/1.15 var(--font-ui);letter-spacing:.02em;text-align:center;overflow-wrap:anywhere}
.bw-crit-meter{position:relative;display:block;width:72px;height:7px;border-radius:99px;overflow:hidden;background:var(--ce-board-well);box-shadow:inset 0 0 0 1px var(--ce-line)}
.bw-crit-meter>i{position:absolute;inset:0;border-radius:inherit;background:var(--ce-danger);transform-origin:0 50%;transition:transform .4s cubic-bezier(.23,1,.32,1)}
.bw-crit-sev{flex:none;font:600 12px/1.2 var(--font-ui);letter-spacing:.03em;text-transform:uppercase;color:var(--ce-text-muted)}
.bw-crit-sev[data-sev=blocker]{color:var(--ce-danger)}
.bw-crit-sev[data-sev=major]{color:var(--ce-warning)}
.bw-stamp{rotate:-4deg}
.bw-paper-fields{mask-image:linear-gradient(to bottom,#000 calc(100% - 28px),transparent)}
.bw-screen{background:radial-gradient(120% 100% at 50% 0%,#3a2f6b 0%,#1d1838 55%,#120f24 100%);box-shadow:inset 0 0 0 1px rgba(255,255,255,.06),inset 0 -40px 80px rgba(201,196,255,.08)}
html[data-reduced-motion="true"] .bw-bubble,html[data-reduced-motion="true"] .bw-crit-meter>i{transition:none}
`;

type PanelStamp = { drawer: number; chat: number; panel: number };
type CriticsPref = "auto" | "expanded" | "folded";
const NO_IDS: ReadonlySet<string> = new Set();

export function Burrow({
  events,
  world,
  onSendMessage,
  onPause,
  onResume,
  onStop,
  onRedo,
  onPlay,
  budget,
  worldName,
  studio,
  className = "",
}: BurrowProps) {
  const reduced = useMotionReduced();
  const { state, hatched, quiet, flights, meta, epoch, act } = useBurrowEvents(events, reduced);

  /* --- derived views --- */
  const bots = useMemo(() => crowdBots(state), [state]);
  const director = useMemo(() => directorView(state), [state]);
  const strip = useMemo(() => crowdStrip(state), [state]);
  const critics = useMemo(() => criticsView(state), [state]);
  const cost = useMemo(() => costView(state), [state]);
  const orders = useMemo(() => phaseOrders(state), [state]);
  const hold = useMemo(() => chatHold(state), [state]);
  const brief = useMemo(() => briefSheet(state), [state]);
  const play = useMemo(() => buildStatus(state, "play"), [state]);
  const test = useMemo(() => buildStatus(state, "test"), [state]);
  const round = useMemo(() => currentRound(state), [state]);
  /** Fuzz findings the customer waived here (the engine records waivers with no event). */
  const [waived, setWaived] = useState<ReadonlySet<string>>(() => new Set());
  const waiver = useMemo(() => fuzzWaiver(state, waived), [state, waived]);
  const game = studioGame(state);
  const messages = chatMessages(state);
  const working = bots.some((b) => b.state === "working");
  const finished = state.phase === "completed";
  const directorHere = state.director.spawnSeq >= 0 || state.phase !== "idle";

  const criticIds = useMemo(
    () => new Set(bots.filter((b) => b.type === "critic").map((b) => b.id)),
    [bots],
  );
  const criticsOn = criticIds.size > 0 || critics.findings.length > 0;

  /* --- who has the room --- */
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [stageEl, setStageEl] = useState<HTMLDivElement | null>(null);
  const size = useSize(stageEl);
  const attachStage = useCallback((el: HTMLDivElement | null) => {
    stageRef.current = el;
    setStageEl(el);
  }, []);
  const [drawerWish, setDrawerWish] = useState(false);
  const [peekId, setPeekId] = useState<string | null>(null);
  const [criticsPref, setCriticsPref] = useState<CriticsPref>("auto");
  const [chatWish, setChatWish] = useState(false);
  const [stamps, setStamps] = useState<PanelStamp>({ drawer: 0, chat: 0, panel: 0 });
  const stampN = useRef(0);
  const stamp = useCallback(
    (k: keyof PanelStamp) => setStamps((s) => ({ ...s, [k]: ++stampN.current })),
    [],
  );
  const [chatRect, setChatRect] = useState<DirectorChatRect | null>(null);
  const [pillBottom, setPillBottom] = useState<number | null>(null);
  const [stripEl, setStripEl] = useState<HTMLDivElement | null>(null);
  const stripW = useSize(stripEl).w || STRIP_W;
  const askedPanel = peekId ? "peek" : criticsPref === "expanded" && criticsOn ? "critics" : null;
  const stage = useMemo(
    () =>
      resolveStage({
        w: size.w,
        h: size.h,
        drawer: world ? (drawerWish ? "open" : "closed") : "none",
        panel: askedPanel,
        chatOpen: chatWish,
        ...(chatRect?.expanded ? { chatH: chatRect.height } : {}),
        pillBottom,
        stripW,
        criticsOn,
        criticsAuto: criticsPref === "auto",
        stamps,
      }),
    [
      size.w,
      size.h,
      world,
      drawerWish,
      askedPanel,
      chatWish,
      chatRect,
      pillBottom,
      stripW,
      criticsOn,
      criticsPref,
      stamps,
    ],
  );
  const layout = stage.layout;
  // What lost the room closes for real (the drawer only folds: it comes back when there is room).
  useLayoutEffect(() => {
    if (chatWish && !stage.chatOpen) setChatWish(false);
    if (askedPanel === "peek" && stage.panel !== "peek") setPeekId(null);
    if (askedPanel === "critics" && stage.panel !== "critics") setCriticsPref("auto");
  }, [stage, chatWish, askedPanel]);

  const onChatRect = useCallback((r: DirectorChatRect) => {
    setChatRect((prev) =>
      prev &&
      prev.x === r.x &&
      prev.y === r.y &&
      prev.width === r.width &&
      prev.height === r.height &&
      prev.expanded === r.expanded
        ? prev
        : r,
    );
    if (!r.expanded) setPillBottom(Math.round(r.y + r.height));
  }, []);
  const onChatExpanded = useCallback(
    (open: boolean) => {
      setChatWish(open);
      if (open) stamp("chat");
    },
    [stamp],
  );
  const onDrawerOpenChange = useCallback(
    (open: boolean) => {
      setDrawerWish(open);
      if (open) stamp("drawer");
    },
    [stamp],
  );
  const openPeek = useCallback(
    (id: string) => {
      setPeekId(id);
      setCriticsPref((p) => (p === "expanded" ? "auto" : p));
      stamp("panel");
    },
    [stamp],
  );
  const expandCritics = useCallback(() => {
    setPeekId(null);
    setCriticsPref("expanded");
    stamp("panel");
  }, [stamp]);

  /* --- the crowd --- */
  const buildRef = useRef(state.buildId);
  buildRef.current = state.buildId;
  // Dots whose hatch has played, per build: a new build hatches its crew again.
  const [entered, setEntered] = useState<{ build: string | null; ids: ReadonlySet<string> }>({
    build: null,
    ids: NO_IDS,
  });
  const enteredIds = entered.build === state.buildId ? entered.ids : NO_IDS;
  const roaming = useMemo(
    () => bots.filter((b) => hatched.has(b.id) && !criticIds.has(b.id)),
    [bots, hatched, criticIds],
  );
  // A fresh Dot id per spawn: a bot spawned again (another build, a re-hire) never inherits an old swarm.
  // Idle Dots with no room left to stand are tucked into the Director (they fly home, as a done Dot does) and come
  // back out, as a fresh Dot, when a place frees up. `gen` counts those returns; `gone` holds the ones inside.
  const [tuck, setTuck] = useState<{
    build: string | null;
    gen: ReadonlyMap<string, number>;
    gone: ReadonlySet<string>;
  }>({ build: null, gen: new Map(), gone: NO_IDS });
  const tuckGen = tuck.build === state.buildId ? tuck.gen : null;
  const tuckGone = tuck.build === state.buildId ? tuck.gone : NO_IDS;
  const dotIdOf = useCallback(
    (botId: string) => {
      if (botId === state.director.id) return `${state.buildId ?? "-"}/director`;
      const b = state.bots[botId];
      const g = tuckGen?.get(botId) ?? 0;
      return `${state.buildId ?? "-"}/${botId}#${b?.spawnSeq ?? 0}${g ? `.${g}` : ""}`;
    },
    [state.buildId, state.bots, state.director.id, tuckGen],
  );
  const dotStage = useRef<DotStageHandle>(null);
  /** Where each Dot stands, by Dot id: the crowd writes it every frame, the stage reads it every frame. */
  const positions = useRef(new Map<string, Vec>()).current;
  const dotIdRef = useRef(dotIdOf);
  dotIdRef.current = dotIdOf;
  const workingKey = roaming
    .filter((b) => b.state === "working")
    .map((b) => b.id)
    .join("|");
  const spotsRef = useRef(new Map<string, number>());
  const spotOf = useMemo(() => {
    const a = assignSpots(
      spotsRef.current,
      workingKey ? workingKey.split("|") : [],
      layout.workSpots.length,
    );
    spotsRef.current = a;
    return a;
  }, [workingKey, layout.workSpots.length]);
  const restKey = roaming
    .filter(
      (b) =>
        b.state === "queued" ||
        b.state === "idle" ||
        b.state === "failed" ||
        b.state === "sleeping",
    )
    .map((b) => `${b.id}:${b.state === "queued" ? "q" : "i"}`)
    .join("|");
  const usedSpotsKey = [...new Set(spotOf.values())].sort((a, b) => a - b).join(",");
  // Where idle and queued Dots may stand: the open rest grid first, then the work spots nobody is working at.
  // Idle Dots spread round the board first (the open space under and east of it, then the free work spots, south and
  // east before north and west), and only then into the column under the Director.
  const places = useMemo<Place[]>(() => {
    const used = new Set(usedSpotsKey ? usedSpotsKey.split(",").map(Number) : []);
    const { board } = layout;
    const open = (p: Vec) => p.y > board.y + board.h || p.x > board.x + board.w;
    const sideRank: Record<string, number> = { s: 0, e: 1, n: 2, w: 3 };
    const free = layout.workSpots
      .filter((_, i) => !used.has(i))
      .sort((a, b) => (sideRank[a.side] ?? 4) - (sideRank[b.side] ?? 4));
    return [
      ...layout.restSpots.filter(open).map(placeOf),
      ...free.map(placeOf),
      ...layout.restSpots.filter((p) => !open(p)).map(placeOf),
    ];
  }, [layout, usedSpotsKey]);
  const restRef = useRef(new Map<string, string>());
  const restOf = useMemo(() => {
    const entries = restKey ? restKey.split("|").map((e) => e.split(":")) : [];
    const a = assignRest(
      restRef.current,
      entries.filter((e) => e[1] === "q").map((e) => e[0] as string),
      entries.filter((e) => e[1] === "i").map((e) => e[0] as string),
      places,
      layout.director,
    );
    restRef.current = new Map([...a].map(([id, p]) => [id, p.key]));
    return a;
  }, [restKey, places, layout.director]);
  const tucked = useMemo(() => {
    const out = new Set<string>();
    for (const e of restKey ? restKey.split("|") : []) {
      const id = e.split(":")[0] as string;
      if (!restOf.has(id)) out.add(id);
    }
    return out;
  }, [restKey, restOf]);
  // A tucked Dot that has room again comes back out of the Director as a fresh Dot (a new id: it hatches).
  const wasTucked = useRef<ReadonlySet<string>>(NO_IDS);
  useLayoutEffect(() => {
    const back = [...wasTucked.current].filter((id) => !tucked.has(id));
    wasTucked.current = tucked;
    if (back.length === 0) return;
    setTuck((t) => {
      const same = t.build === buildRef.current;
      const gen = new Map(same ? t.gen : []);
      const gone = new Set(same ? t.gone : []);
      for (const id of back) {
        gen.set(id, (gen.get(id) ?? 0) + 1);
        gone.delete(id);
      }
      return { build: buildRef.current, gen, gone };
    });
    setEntered((e) => {
      const ids = new Set(e.build === buildRef.current ? e.ids : []);
      for (const id of back) ids.delete(id);
      return { build: buildRef.current, ids };
    });
  }, [tucked]);
  // A leaving Dot (done, retired or tucked) stops where it stood while it plays its exit.
  const heldAt = useRef(new Map<string, Vec>()).current;
  /**
   * Where each Dot stands. Dots fly rather than walk: the swarm's centre springs to its target, so a Dot changing
   * place streams there as a comet over the others (walking, a crowd of parked Dots walled the walkers in). Working
   * Dots stand at their work spot, queued and idle ones at their own rest place.
   */
  const targets = useMemo(() => {
    const live = new Set(roaming.map((b) => dotIdOf(b.id)));
    for (const id of heldAt.keys()) if (!live.has(id)) heldAt.delete(id);
    const out = new Map<string, Vec>();
    for (const b of roaming) {
      const id = dotIdOf(b.id);
      if (b.state === "done" || b.state === "retiring" || tucked.has(b.id)) {
        let at = heldAt.get(id);
        if (!at) {
          const c = dotStage.current?.centre(id) ?? positions.get(id);
          at = c ? { x: c.x, y: c.y } : { x: layout.spawn.x, y: layout.spawn.y };
          heldAt.set(id, at);
        }
        out.set(id, at);
        continue;
      }
      out.set(id, targetOf(b, layout, spotOf.get(b.id), restOf.get(b.id)?.at));
    }
    return out;
  }, [roaming, layout, spotOf, restOf, tucked, dotIdOf, heldAt, positions]);
  /*
   * Idle, queued and napping Dots drift gently round their rest place (U7): `useDotWander` writes their points into
   * `positions` itself, inside private cells clear of the board, the Director's corner, the chat, every working Dot and
   * the bubbles as placed. Reduced motion: they stand at their rest place. The targets below skip them.
   */
  const wanderers = useMemo<WanderDot[]>(() => {
    const out: WanderDot[] = [];
    for (const b of roaming) {
      if (b.state !== "idle" && b.state !== "sleeping" && b.state !== "queued") continue;
      if (tucked.has(b.id)) continue;
      const rest = restOf.get(b.id);
      if (!rest) continue;
      out.push({ id: dotIdOf(b.id), home: rest.at, mood: b.state === "sleeping" ? "nap" : "idle" });
    }
    return out;
  }, [roaming, tucked, restOf, dotIdOf]);
  const wandering = useMemo(() => new Set(wanderers.map((w) => w.id)), [wanderers]);
  const [bubbleRects, setBubbleRects] = useState<Rect[]>([]);
  const wanderUsed = useMemo(
    () => (usedSpotsKey ? usedSpotsKey.split(",").map(Number) : []),
    [usedSpotsKey],
  );
  const field = useMemo(
    () => wanderField(layout, wanderUsed, bubbleRects),
    [layout, wanderUsed, bubbleRects],
  );
  useDotWander({ dots: wanderers, field, reach: DOT_REACH, positions, reduced });
  // The stage reads `positions` every frame; under reduced motion it draws once more after a change.
  useLayoutEffect(() => {
    for (const id of [...positions.keys()]) if (!targets.has(id)) positions.delete(id);
    for (const [id, p] of targets) if (!wandering.has(id)) positions.set(id, { x: p.x, y: p.y });
    dotStage.current?.kick();
  }, [targets, positions, wandering]);

  const [highlight, setHighlight] = useState<StripState | null>(null);
  const highlighted = useCallback(
    (b: CrowdBot) => {
      if (!highlight) return false;
      if (highlight === "napping") return b.state === "idle" || b.state === "sleeping";
      return b.state === highlight;
    },
    [highlight],
  );

  /* --- work bubbles: which few, and on which side --- */
  const changedAt = useRef(new Map<string, { state: string; tick: number }>());
  const tick = useRef(0);
  const recency = useMemo(() => {
    for (const b of bots) {
      const prev = changedAt.current.get(b.id);
      if (!prev || prev.state !== b.state)
        changedAt.current.set(b.id, { state: b.state, tick: ++tick.current });
    }
    return new Map([...changedAt.current].map(([id, v]) => [id, v.tick]));
  }, [bots]);
  const directorWrote = useMemo(() => {
    const out = new Map<string, number>();
    for (let i = state.notes.length - 1; i >= 0; i--) {
      const n = state.notes[i];
      if (n && n.from === state.director.id && !out.has(n.to)) out.set(n.to, n.seq);
    }
    return out;
  }, [state.notes, state.director.id]);
  const bubbled = useMemo(
    () =>
      roaming
        .filter((b) => b.state === "working" && b.bubble)
        .sort(
          (a, b) =>
            Number(b.id === peekId) - Number(a.id === peekId) ||
            (recency.get(b.id) ?? 0) - (recency.get(a.id) ?? 0) ||
            (directorWrote.get(b.id) ?? -1) - (directorWrote.get(a.id) ?? -1),
        )
        .slice(0, MAX_BUBBLES)
        .map((b) => b.id),
    [roaming, peekId, recency, directorWrote],
  );
  const bubbledKey = bubbled.join("|");
  const bubbleSet = useMemo(() => new Set(bubbledKey ? bubbledKey.split("|") : []), [bubbledKey]);
  const followEls = useRef(new Map<string, HTMLDivElement>()).current;
  const drawerW = world ? (stage.drawerShown ? DRAWER_OPEN_W : DRAWER_SPINE_W) : 0;
  useLayoutEffect(() => {
    if (!bubbledKey) {
      setBubbleRects((was) => (was.length === 0 ? was : []));
      return;
    }
    const ids = bubbledKey.split("|");
    // The Director's corner as its parts (the Director, the pill or thread, the crowd strip), not one box round them.
    const obstacles: Rect[] = [
      layout.board,
      ...(layout.criticsStrip ? [layout.criticsStrip] : []),
      { x: layout.director.x - 40, y: layout.director.y - 100, w: 80, h: 140 },
      chatRect
        ? { x: chatRect.x, y: chatRect.y, w: chatRect.width, h: chatRect.height }
        : { x: layout.zone.x, y: layout.anchor.y, w: layout.zone.w, h: 40 },
      ...(pillBottom !== null
        ? [{ x: layout.zone.x + 8, y: pillBottom + 8, w: stripW, h: 26 }]
        : []),
    ];
    const bounds = {
      x: drawerW + 4,
      y: 4,
      w: (layout.panel ? layout.panel.x - 8 : layout.w - 4) - drawerW - 4,
      h: layout.h - 8,
    };
    const current = new Map<string, BubbleSide | null>();
    const write = (el: HTMLElement | undefined, side: string) => {
      if (el && el.dataset.bside !== side) el.dataset.bside = side;
    };
    const run = () => {
      // Every Dot, icon and all, is in the way of every bubble but its own.
      const dotBoxes = new Map<string, Rect>();
      for (const did of [...positions.keys(), dotIdRef.current(state.director.id)]) {
        const c = dotStage.current?.centre(did);
        if (!c) continue;
        dotBoxes.set(did, dotStage.current?.extent(did) ?? dotBoxAt(c));
      }
      const asks: BubbleAsk[] = [];
      for (const id of ids) {
        const did = dotIdRef.current(id);
        const el = followEls.get(did);
        const c = dotStage.current?.centre(did);
        if (!el || !c) continue;
        const at = { x: c.x, y: c.y };
        const spot = layout.workSpots[spotOf.get(id) ?? -1];
        if (!reduced && spot && Math.hypot(at.x - spot.x, at.y - spot.y) > ARRIVED_PX) {
          current.set(id, null);
          write(el, "none"); // still walking over: "…" until it gets there
          continue;
        }
        asks.push({
          id,
          at: { x: at.x, y: at.y - DOT_BOX_DY },
          box: DOT_BOX,
          h: bubbleHeight(el.textContent ?? ""),
          side: sideOf(at, layout.board),
          current: current.get(id) ?? null,
          ...(dotBoxes.has(did) ? { own: dotBoxes.get(did) } : {}),
        });
      }
      // The bubbles as placed: wandering Dots keep clear of them (U7).
      const rects: Rect[] = [];
      for (const [id, side] of placeBubbles(asks, [...obstacles, ...dotBoxes.values()], bounds)) {
        current.set(id, side);
        write(followEls.get(dotIdRef.current(id)), side ?? "none");
        const ask = side ? asks.find((a) => a.id === id) : undefined;
        if (side && ask) rects.push(bubbleRect(side, ask.at, ask.box, ask.h));
      }
      setBubbleRects((was) => (JSON.stringify(was) === JSON.stringify(rects) ? was : rects));
    };
    run();
    const t = setInterval(run, BUBBLE_TICK_MS);
    return () => clearInterval(t);
  }, [
    bubbledKey,
    layout,
    chatRect,
    pillBottom,
    stripW,
    drawerW,
    spotOf,
    reduced,
    followEls,
    positions,
    state.director.id,
  ]);

  /* --- the Dots --- */
  const directorDotId = dotIdOf(state.director.id);
  const botOfDot = useMemo(() => {
    const m = new Map<string, string>([[directorDotId, state.director.id]]);
    for (const b of roaming) m.set(dotIdOf(b.id), b.id);
    return m;
  }, [roaming, dotIdOf, directorDotId, state.director.id]);
  const dots = useMemo<StageDot[]>(() => {
    const out: StageDot[] = [];
    if (directorHere && size.w > 0)
      out.push({
        id: directorDotId,
        type: "director",
        variant: director.variant,
        state: director.state,
        name: director.name,
        x: layout.director.x,
        y: layout.director.y,
      });
    for (const b of roaming) {
      if (tuckGone.has(b.id)) continue; // inside the Director
      const fresh = !enteredIds.has(b.id) && !quiet.has(b.id) && !reduced;
      const st: BotState =
        b.state === "retiring" || b.state === "done"
          ? b.state
          : tucked.has(b.id)
            ? "done" // no room to stand: home into the Director
            : fresh
              ? "hatching"
              : b.state;
      out.push({
        id: dotIdOf(b.id),
        type: b.type,
        variant: b.variant,
        state: st,
        name: b.name,
        lead: b.lead,
        // Where it stands (a new Dot pours out of the Director straight to this place).
        ...(targets.get(dotIdOf(b.id)) ?? { x: layout.spawn.x, y: layout.spawn.y }),
        ...(b.waitReason ? { waitReason: b.waitReason } : {}),
      });
    }
    return out;
  }, [
    directorHere,
    size.w,
    directorDotId,
    director,
    layout.director.x,
    layout.director.y,
    layout.spawn.x,
    layout.spawn.y,
    targets,
    roaming,
    enteredIds,
    tucked,
    tuckGone,
    quiet,
    reduced,
    dotIdOf,
  ]);
  const botById = useMemo(() => new Map(roaming.map((b) => [b.id, b])), [roaming]);
  const renderFollower = useCallback(
    (d: StageDot) => {
      const botId = botOfDot.get(d.id);
      const b = botId ? botById.get(botId) : undefined;
      if (!b) return null;
      const ring = highlighted(b);
      const talking = b.state === "working" && !!b.bubble;
      if (!ring && !talking) return null;
      const shown = bubbleSet.has(b.id);
      return (
        <div
          className="bw-follow"
          data-bot={b.id}
          data-more={(talking && !shown) || undefined}
          ref={(el) => {
            if (el) followEls.set(d.id, el);
            else followEls.delete(d.id);
          }}
        >
          {ring ? <span className="bw-ring" aria-hidden /> : null}
          {talking ? (
            <>
              {shown ? (
                <p className="bw-bubble m-0" data-testid="dot-bubble">
                  {/* The newest words: when the text runs past three lines, the oldest line goes. */}
                  <span>
                    <span>{b.bubble}</span>
                  </span>
                </p>
              ) : null}
              <span className="bw-more" aria-hidden>
                …
              </span>
            </>
          ) : null}
        </div>
      );
    },
    [botOfDot, botById, highlighted, bubbleSet, followEls],
  );
  const onSettled = useCallback(
    (dotId: string) => {
      const botId = botOfDot.get(dotId);
      if (!botId || botId === state.director.id) return;
      const b = botById.get(botId);
      if (b && (b.state === "retiring" || b.state === "done")) {
        act({ type: "ui.bot-left", botId });
        setPeekId((p) => (p === botId ? null : p));
        return;
      }
      if (tucked.has(botId)) {
        setTuck((t) => {
          const same = t.build === buildRef.current;
          const gone = new Set(same ? t.gone : []);
          gone.add(botId);
          return { build: buildRef.current, gen: same ? t.gen : new Map(), gone };
        });
        return;
      }
      setEntered((e) => {
        const build = buildRef.current;
        const ids = new Set(e.build === build ? e.ids : []);
        ids.add(botId);
        return { build, ids };
      });
    },
    [botOfDot, botById, act, state.director.id, tucked],
  );
  const onActivateDot = useCallback(
    (dotId: string) => {
      const botId = botOfDot.get(dotId);
      if (botId) openPeek(botId);
    },
    [botOfDot, openPeek],
  );

  /* --- flights: each new send flies once (the pump caps them at 3 in the air) --- */
  const flown = useRef(new Set<string>());
  const flownEpoch = useRef(epoch);
  useEffect(() => {
    if (flownEpoch.current !== epoch) {
      flownEpoch.current = epoch;
      flown.current.clear();
    }
    for (const f of flights) {
      if (flown.current.has(f.key)) continue;
      flown.current.add(f.key);
      dotStage.current?.send(dotIdRef.current(f.from), dotIdRef.current(f.to));
    }
  }, [flights, epoch]);

  /* --- names --- */
  const nameOf = useCallback(
    (id: string) =>
      id === "customer"
        ? "You"
        : id === "engine"
          ? "Studio"
          : id === state.director.id
            ? state.director.name
            : (state.bots[id]?.name ?? id),
    [state.bots, state.director],
  );

  /* --- drawer --- */
  const drawerModel = useMemo(() => (world ? buildDrawer(world) : null), [world]);
  const opened = drawerOpened(state);
  // While the drawer has no room it must not open itself for a card: the reading plays only when it fits, and a card
  // skipped meanwhile is not replayed later.
  const skippedOpen = useRef(-1);
  const mayOpen = stage.drawerShown || stage.drawerFits;
  if (!mayOpen && opened) skippedOpen.current = Math.max(skippedOpen.current, opened.seq);
  const drawerOpenedProp =
    mayOpen && opened && opened.seq > skippedOpen.current ? opened : undefined;
  const flyTo = useCallback(
    () =>
      stageRef.current?.querySelector<HTMLElement>("[data-burrow-board]")?.getBoundingClientRect(),
    [],
  );

  /* --- peek --- */
  const peek = useMemo(() => (peekId ? peekFor(state, peekId) : null), [state, peekId]);
  const peekCards = useMemo<DrawerCard[]>(
    () =>
      peek && drawerModel
        ? peek.loreSlugs.flatMap((s) => {
            const c = drawerModel.bySlug.get(s);
            return c ? [c] : [];
          })
        : [],
    [peek, drawerModel],
  );
  const lastPeek = useRef(peek);
  if (peek) lastPeek.current = peek;
  const shownPeek = peek ?? lastPeek.current;
  // The card's column stays put while the card plays its exit.
  const lastPanel = useRef<Rect | null>(null);
  if (stage.panel === "peek" && layout.panel) lastPanel.current = layout.panel;
  const peekRect = lastPanel.current;

  /* --- cost --- */
  const [warnDismissed, setWarnDismissed] = useState(false);
  const soft = budget?.softCapUsd ?? cost.capUsd ?? 5;
  const hard = Math.max(soft, budget?.hardCapUsd ?? soft * 2);

  /* --- the studio's side: Peek's file, the board's game, the needs-you cards --- */
  const recentFile = useMemo<PeekFileWrite | undefined>(() => {
    if (!studio || !shownPeek) return undefined;
    const w = state.studio.recentWrites.findLast((x) => x.botId === shownPeek.bot.id);
    if (!w) return undefined;
    if (w.deleted) return { path: w.path, hash: w.prevHash ?? "", deleted: true };
    if (w.hash === undefined) return undefined;
    return {
      path: w.path,
      hash: w.hash,
      ...(w.prevHash !== undefined ? { prevHash: w.prevHash } : {}),
      ...(w.created ? { created: true } : {}),
    };
  }, [studio, shownPeek, state.studio.recentWrites]);
  // No recent write for the bot: its orders' newest live file from the game's listing (once per bot shown).
  const [listedFile, setListedFile] = useState<{ botId: string; file?: PeekFileWrite } | null>(
    null,
  );
  const peekBotId = shownPeek?.bot.id;
  const listFiles = studio?.listFiles;
  const listedFor = listedFile?.botId;
  // Read through a ref: a new order event must not cancel the listing in flight and ask again.
  const ordersRef = useRef(state.orders);
  ordersRef.current = state.orders;
  useEffect(() => {
    if (!listFiles || peekBotId === undefined || recentFile || listedFor === peekBotId) return;
    const orders = new Set(
      Object.values(ordersRef.current)
        .filter((o) => o.botId === peekBotId)
        .map((o) => o.id),
    );
    if (orders.size === 0) return;
    let live = true;
    listFiles().then(
      ({ files }) => {
        if (!live) return;
        const newest = newestFileBy(files, orders);
        setListedFile({ botId: peekBotId, ...(newest ? { file: newest } : {}) });
      },
      () => {
        if (live) setListedFile({ botId: peekBotId });
      },
    );
    return () => {
      live = false;
    };
  }, [listFiles, peekBotId, recentFile, listedFor]);
  const peekFile =
    recentFile ?? (listedFile && listedFor === peekBotId ? listedFile.file : undefined);
  const gameSrc =
    studio && play.dist
      ? (studio.gameUrl?.(play.dist.key) ?? gameFrameUrl(studio.ref, play.dist.key))
      : undefined;
  // The needs-you queue: the budget first (the crew is stopped), then a fuzz waiver.
  const needs: NeedsItem[] = [];
  if (studio && state.paused?.reason === "budget") {
    needs.push({
      id: "budget",
      label: "Paused at your budget",
      node: (
        <BudgetCard
          spentUsd={cost.spentUsd}
          {...(budget?.hardCapUsd !== undefined ? { hardCapUsd: budget.hardCapUsd } : {})}
          onContinue={() => studio.crew("resume")}
          onRaise={async (cap) => {
            await studio.crew({ raise: { hardCapUsd: cap } });
            await studio.crew("resume");
          }}
          onStop={studio.stop}
        />
      ),
    });
  }
  if (studio && waiver) {
    needs.push({
      id: "waiver",
      label: "Random play won the game",
      node: (
        <WaiverCard
          waiver={waiver}
          onWaive={async (findingId, reason) => {
            await studio.crew({ waive: { findingId, reason } });
            setWaived((w) => new Set([...w, findingId]));
          }}
        />
      ),
    });
  }

  const title =
    meta.title ??
    game?.title ??
    brief.record?.brief.title ??
    (state.phase === "idle" ? "A new game" : "Building…");
  const criticSpecs = useMemo<CriticSpec[]>(
    () =>
      bots
        .filter((b) => b.type === "critic")
        .flatMap((b) => {
          const persona = state.bots[b.id]?.persona;
          return persona ? [{ botId: b.id, persona, name: b.name, variant: b.variant }] : [];
        }),
    [bots, state.bots],
  );
  const votes = useMemo<Vote[]>(
    () =>
      critics.findings.flatMap((f) =>
        Object.entries(f.votes).map(([persona, severity]) => ({
          findingId: f.id,
          persona: persona as Vote["persona"],
          severity,
        })),
      ),
    [critics.findings],
  );
  const criticsPhase = criticsPhaseOf(critics);
  const criticsPanel = stage.critics === "panel" && layout.panel ? layout.panel : null;

  return (
    <div
      data-testid="burrow"
      data-phase={state.phase}
      className={`grid h-full min-h-[640px] min-w-[1100px] grid-rows-[72px_minmax(0,1fr)_auto] bg-canvas text-text ${className}`}
    >
      <style href="burrow-screen" precedence="default">
        {CSS}
      </style>

      {/* Header: what is being built, the plan, the meter. */}
      <header
        data-testid="burrow-header"
        className="relative z-30 flex min-w-0 items-center gap-5 overflow-hidden border-b border-line-soft px-[22px] py-[5px]"
      >
        {/* The title gives way first (one line, the full title in its tooltip), so the phase rail's labels always
            fit: at the 1100 px minimum the rail needs about 31 rem. */}
        <div
          className="min-w-0 max-w-[clamp(9rem,calc(100vw-59rem),15rem)] shrink"
          data-truncate-ok=""
        >
          <p className="m-0 truncate text-ui-sm text-muted" title={worldName ?? "Studio"}>
            {worldName ?? "Studio"}
          </p>
          <h1
            className="m-0 truncate font-text text-heading font-normal leading-tight"
            title={title}
          >
            {title}
          </h1>
        </div>
        <PhaseRail orders={orders} className="min-w-0 flex-1" />
        {finished ? (
          <Button
            data-testid="play-now"
            variant="primary"
            size="lg"
            onClick={onPlay}
            className="shrink-0"
          >
            Play the game
          </Button>
        ) : studio && state.paused ? (
          // A live build's pause in one line: CrewControls stacks its banner under the meter, past the 72 px header.
          // A budget pause is decided on the board (the budget card).
          <PausedHeader
            className="w-[22rem] shrink-0"
            paused={state.paused}
            spentUsd={cost.spentUsd}
            onResume={onResume}
          />
        ) : (
          <CrewControls
            className="w-[22rem] shrink-0"
            spentUsd={cost.spentUsd}
            forecastUsd={cost.forecastUsd}
            softCapUsd={soft}
            hardCapUsd={hard}
            warn={warnDismissed ? null : cost.warn}
            paused={pauseView(state)}
            onPause={onPause}
            onResume={onResume}
            onDismissWarn={() => setWarnDismissed(true)}
          />
        )}
      </header>

      {/* The stage. */}
      <div
        ref={attachStage}
        data-testid="burrow-stage"
        data-layout={layout.mode}
        className="relative min-h-0 overflow-hidden"
      >
        {world ? (
          <DatasetDrawer
            world={world}
            open={stage.drawerShown}
            onOpenChange={onDrawerOpenChange}
            {...(drawerOpenedProp ? { opened: drawerOpenedProp } : {})}
            flyTo={flyTo}
          />
        ) : null}

        {size.w > 0 ? (
          // When the room changes (a card opens, the drawer folds) the board glides to its new place rather than
          // jumping (a transform; its size settles at once). Reduced motion: it moves at once.
          <motion.div
            data-burrow-board=""
            data-testid="burrow-board"
            data-min-width={layout.boardMin}
            // Above the Dots' stage (z 5): a Dot's swarm or trail passing the board goes behind it, never over the
            // live game or a card the customer is reading.
            className="absolute top-0 left-0 z-[6] grid"
            style={{ width: layout.board.w, height: layout.board.h }}
            initial={false}
            animate={{ x: layout.board.x, y: layout.board.y }}
            transition={
              reduced ? { duration: 0 } : { type: "spring", visualDuration: 0.45, bounce: 0 }
            }
          >
            <StudioBoard
              brief={brief}
              play={play}
              test={test}
              {...(game?.title ? { title: game.title } : {})}
              {...((meta.pitch ?? game?.pitch) ? { pitch: meta.pitch ?? game?.pitch } : {})}
              {...(studio
                ? {
                    round,
                    onAnswer: studio.answerRound,
                    onApprove: studio.approveBrief,
                    onNewBuild: studio.newBuild,
                    unsupported: state.failReason === "unsupported",
                  }
                : {})}
              {...(gameSrc ? { gameSrc } : {})}
              {...(game?.viewport ? { viewport: game.viewport } : {})}
              needs={needs}
            />
          </motion.div>
        ) : null}

        {size.w > 0 ? (
          <DotStage
            ref={dotStage}
            dots={dots}
            positions={positions}
            renderFollower={renderFollower}
            onSettled={onSettled}
            onActivate={onActivateDot}
            passThrough
            className="!absolute left-0 top-0 z-[5]"
            style={{ width: size.w, height: size.h }}
          />
        ) : null}

        {criticsPanel ? (
          <section
            data-testid="burrow-critics"
            aria-label="Critics"
            className="bw-card bw-critics"
            style={{
              left: criticsPanel.x,
              top: criticsPanel.y,
              width: criticsPanel.w,
              maxHeight: criticsPanel.h,
            }}
          >
            <button
              type="button"
              aria-label="Fold the critics' corner"
              data-testid="critics-fold"
              onClick={() => setCriticsPref("folded")}
              className="absolute right-2 top-2 z-[60] grid size-7 place-items-center rounded-md text-muted transition-[transform,background-color,color] duration-120 ease-out-strong hover:bg-accent-wash hover:text-accent active:scale-[.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
            >
              <Chevron up={false} />
            </button>
            <CriticsCorner
              critics={criticSpecs}
              findings={critics.findings}
              phase={criticsPhase}
              votes={votes}
              grumbles={
                critics.grumbles.total > 0 ? critics.grumbles.open / critics.grumbles.total : 0
              }
              figures="dots"
            />
          </section>
        ) : null}

        {stage.critics === "strip" && layout.criticsStrip ? (
          <CriticsStrip
            rect={layout.criticsStrip}
            data={critics}
            phase={criticsPhase}
            onExpand={expandCritics}
          />
        ) : null}

        {directorHere && size.w > 0 ? (
          <DirectorChat
            messages={messages}
            onSend={(text) => onSendMessage(text)}
            busy={working}
            hold={hold}
            anchor={layout.anchor}
            onRectChange={onChatRect}
            expanded={stage.chatOpen}
            onExpandedChange={onChatExpanded}
          />
        ) : null}

        {directorHere && pillBottom !== null ? (
          <div
            ref={setStripEl}
            data-testid="burrow-status"
            className="absolute z-10 transition-opacity duration-150 ease-out-strong"
            style={{
              left: layout.zone.x + 8,
              top: pillBottom + 8,
              opacity: stage.chatOpen ? 0 : 1,
              pointerEvents: stage.chatOpen ? "none" : undefined,
            }}
          >
            <CrowdStrip
              members={strip.members}
              highlighted={highlight}
              onHighlight={setHighlight}
            />
          </div>
        ) : null}

        {shownPeek && peekRect ? (
          <div
            className="bw-peek"
            style={{ left: peekRect.x, top: peekRect.y, width: peekRect.w, height: peekRect.h }}
          >
            <PeekPanel
              open={peek !== null && stage.panel === "peek"}
              bot={{ ...shownPeek.bot, roleLabel: roleOf(shownPeek.bot.type) }}
              {...(shownPeek.order
                ? {
                    order: {
                      ...shownPeek.order,
                      task: shownPeek.order.task ?? "",
                    },
                  }
                : {})}
              output={shownPeek.output}
              loreCards={peekCards}
              {...(studio && peekFile ? { file: peekFile, loadText: studio.readFile } : {})}
              avatar={<PeekDot bot={shownPeek.bot} />}
              onStop={() => shownPeek.order && onStop(shownPeek.order.id)}
              onRedo={(note) => shownPeek.order && onRedo(shownPeek.order.id, note)}
              onAsk={(text) => onSendMessage(text, shownPeek.bot.id)}
              onClose={() => setPeekId(null)}
            />
          </div>
        ) : null}
      </div>

      <MessageStrip notes={state.notes} nameOf={nameOf} reduced={reduced} />
    </div>
  );
}

const roleOf = (type: BotType) => dotLookOf(type).label;

/** The peeked bot as a small still Dot (its own little stage; a picture, never a second control). */
function PeekDot({
  bot,
}: {
  bot: { id: string; type: BotType; variant: number; name: string; state: BotState };
}) {
  const state: BotState =
    bot.state === "queued" || bot.state === "needs-you" || bot.state === "hatching"
      ? "idle"
      : bot.state === "working"
        ? "working"
        : bot.state === "failed"
          ? "failed"
          : bot.state === "sleeping"
            ? "sleeping"
            : "idle";
  const dots = useMemo<StageDot[]>(
    () => [
      {
        id: `peek/${bot.id}`,
        type: bot.type,
        variant: bot.variant,
        state,
        name: bot.name,
        x: 30,
        y: 50,
      },
    ],
    [bot.id, bot.type, bot.variant, bot.name, state],
  );
  return <DotStage dots={dots} decorative still style={{ width: 60, height: 76 }} />;
}
