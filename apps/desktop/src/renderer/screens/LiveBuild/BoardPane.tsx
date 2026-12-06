import { AnimatePresence, motion } from "motion/react";
import {
  memo,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { TAMSIN_CREW } from "../../components/CrewCard";
import {
  boardLabel,
  castInitials,
  fitPlan,
  type LabelItem,
  layoutBoard,
  type PlacedLabel,
  type Point,
  placeLabels,
  type Rect,
  roomLoad,
  type SpreadItem,
  spreadPieces,
} from "../../lib/live-build/layout";
import type { BoardElement, FocusNote } from "../../lib/live-build/model";
import type { ThreadHover } from "../../lib/live-build/threads";
import type { ElementView, LiveView } from "../../lib/live-build/view";
import { useMotionReduced } from "../../theme/use-motion-reduced";
import { type AnchorRegistry, useAnchorRegistry } from "./anchors";
import { nameOf, type WorldNames } from "./book-source";

const SPRING_DEFAULT = { type: "spring", visualDuration: 0.35, bounce: 0 } as const;

/** Piece sizes on screen, in px (the mockup's 40 px tokens, a little smaller to seat a busy court). */
const TOKEN_R = 19;
const OBJECT_HALF = 15;
const CLUE_R = 26;
/** Board names: 11.5 px Schibsted Grotesk 500 (DESIGN.md 2: never under 11 px). */
const LABEL_FONT = 11.5;
const ROOM_LABEL_FONT = 11.5;
/** Clear of the pane's own controls: "Show all threads" above, the checks and tally below. */
const MARGIN = { top: 48, bottom: 52, side: 26 } as const;

interface BoardPaneProps {
  view: LiveView;
  /**
   * Every element the build has planned so far, shown or not yet (the model, not the presentation): the plan is laid
   * out once from these, so pieces landing one by one never make the rooms or their neighbours move.
   */
  plan: readonly BoardElement[];
  names: WorldNames;
  /** Stage whose hand is on the board (designer, writer, builder); null hides the hand. */
  handStage: "designer" | "writer" | "builder" | null;
  /** Element the user asked to see (Enter on a quote). */
  activated: { key: string; at: number } | null;
  /** In place of the board (failure surface). */
  replacement?: ReactNode;
  /** A burst is landing at once: pieces that appear now cross-fade instead of popping (DESIGN.md 4.2). */
  flushing?: boolean;
  /** "Show all threads": every thread keeps its path, not only the newest and the pointed-at. */
  showAllThreads?: boolean;
  onShowAllThreads?: (on: boolean) => void;
}

/**
 * How a piece enters, decided once when it first renders and never changed after: changing an element's animation
 * restarts it. `still`: it was on the board when the screen mounted (the reveal remounts the screen at completion).
 * `xfade`: it landed in a burst applied at once. `play`: its own entrance.
 */
type Motion = "still" | "xfade" | "play";

/** Board names are measured once per string, in the board's label font. */
function useLabelMeasure(): (text: string) => number {
  return useMemo(() => {
    const cache = new Map<string, number>();
    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = document.createElement("canvas").getContext("2d");
      const family = getComputedStyle(document.documentElement).getPropertyValue("--font-ui");
      if (ctx) ctx.font = `500 ${LABEL_FONT}px ${family.trim() || "sans-serif"}`;
    } catch {
      ctx = null;
    }
    return (text: string) => {
      let w = cache.get(text);
      if (w === undefined) {
        w = ctx ? ctx.measureText(text).width : text.length * 6.4;
        cache.set(text, w);
      }
      return w;
    };
  }, []);
}

const label = (e: BoardElement, names: WorldNames) => e.name ?? nameOf(names, e.id);

/** The hover the panes share (a quote or a piece pointed at or focused). */
function useThreadHover(registry: AnchorRegistry | null): ThreadHover {
  return useSyncExternalStore(
    registry ? registry.subscribeHover : noopSubscribe,
    registry ? registry.hover : nullHover,
  );
}
const noopSubscribe = () => () => {};
const nullHover = () => null;

function Lattice() {
  return (
    <defs>
      <pattern id="lb-tile" width={24} height={24} patternUnits="userSpaceOnUse">
        <rect width={24} height={24} className="lb-ground" />
        <path d="M24 0H0V24" fill="none" className="lb-lattice-line" />
        <path d="M12 9.5 L14.5 12 L12 14.5 L9.5 12Z" className="lb-lattice-mark" />
        <circle cx={0} cy={0} r={2.2} className="lb-lattice-mark" />
      </pattern>
      <filter id="lb-shadow" x="-30%" y="-30%" width="160%" height="180%">
        <feDropShadow dx={0} dy={3} stdDeviation={3} className="lb-shadow-flood" />
      </filter>
    </defs>
  );
}

/** The plan in pane pixels: rooms, piece centres (spread apart), doors and corridors. */
interface PanePlan {
  rooms: Map<string, Rect>;
  points: Map<string, Point>;
  doors: { x: number; y: number; roomKey: string; horizontal: boolean }[];
  /** Door to door, with the rooms it joins (drawn once both rooms are on the board). */
  corridors: { id: string; a: Point; b: Point; rooms: [string, string] }[];
}

interface RoomProps {
  elKey: string;
  phase: ElementView["phase"];
  text: string;
  r: Rect;
  anchor: Point | undefined;
  doors: PanePlan["doors"];
  motion: Motion;
}

const Room = memo(
  function Room({ elKey, phase, text, r, anchor, doors, motion }: RoomProps) {
    const common = {
      "data-board-anchor": elKey,
      "data-anchor-x": anchor?.x,
      "data-anchor-y": anchor?.y,
      "data-kind": "room",
      "data-motion": motion,
    };
    const name = (
      <text
        x={r.x + 12}
        y={r.y + 18}
        className={`lb-room-label${phase === "placed" ? " lb-fade" : ""}`}
        style={{ fontSize: ROOM_LABEL_FONT }}
      >
        {text}
      </text>
    );
    if (phase === "draft")
      return (
        <g {...common} data-phase="draft" className="lb-fade">
          <rect x={r.x} y={r.y} width={r.w} height={r.h} rx={12} className="lb-pencil" />
          {name}
        </g>
      );
    return (
      <g {...common} data-phase="placed">
        <rect
          className="lb-pop"
          x={r.x}
          y={r.y}
          width={r.w}
          height={r.h}
          rx={12}
          fill="url(#lb-tile)"
        />
        <rect
          className="lb-wall lb-draw"
          x={r.x}
          y={r.y}
          width={r.w}
          height={r.h}
          rx={12}
          pathLength={1}
        />
        {doors.map((d) => (
          <line
            key={`${d.x},${d.y}`}
            className="lb-door lb-fade"
            x1={d.x - (d.horizontal ? 13 : 0)}
            y1={d.y - (d.horizontal ? 0 : 13)}
            x2={d.x + (d.horizontal ? 13 : 0)}
            y2={d.y + (d.horizontal ? 0 : 13)}
          />
        ))}
        {name}
      </g>
    );
  },
  (a, b) =>
    a.elKey === b.elKey &&
    a.phase === b.phase &&
    a.text === b.text &&
    a.motion === b.motion &&
    a.r.x === b.r.x &&
    a.r.y === b.r.y &&
    a.r.w === b.r.w &&
    a.r.h === b.r.h &&
    a.doors.length === b.doors.length &&
    a.doors.every((d, i) => d.x === b.doors[i]?.x && d.y === b.doors[i]?.y),
);

function IssueMarks({
  issueId,
  resolved,
  motion,
  r,
}: {
  issueId: string | null;
  resolved: boolean;
  motion: Motion | null;
  /** The piece's radius: the badge sits on its rim, up-right. */
  r: number;
}) {
  const at = `translate(${Math.round(r * 0.78)} ${-Math.round(r * 0.78)})`;
  if (issueId)
    return (
      <g data-issue={issueId} data-motion={motion ?? undefined}>
        <circle r={r + 5} className="lb-issue-ring lb-fade" />
        <g transform={at} className="lb-pop">
          <circle r={7} fill="var(--ce-warning)" />
          <path
            d="M0 -3.4V0.6M0 2.8v.1"
            stroke="var(--ce-surface)"
            strokeWidth={1.7}
            strokeLinecap="round"
          />
        </g>
      </g>
    );
  if (resolved)
    return (
      <g data-motion={motion ?? undefined}>
        <g transform={at} className="lb-pop" data-resolved>
          <circle r={7} fill="var(--ce-success)" />
          <path
            d="M-2.8 0.2 -0.9 2.1 3 -2"
            fill="none"
            stroke="var(--ce-surface)"
            strokeWidth={1.6}
            strokeLinecap="round"
          />
        </g>
      </g>
    );
  return null;
}

/** A cast member's name, where label placement put it; the full name is its tooltip when it had to be shortened. */
function PieceLabel({ l, className }: { l: PlacedLabel | undefined; className: string }) {
  if (!l) return null;
  return (
    <text
      x={l.x}
      y={l.y}
      className={className}
      data-label-side={l.side}
      style={{ textAnchor: l.anchor }}
    >
      {l.text !== l.full ? <title>{l.full}</title> : null}
      {l.text}
    </text>
  );
}

interface PieceProps {
  elKey: string;
  kind: ElementView["kind"];
  phase: ElementView["phase"];
  player: boolean;
  x: number;
  y: number;
  initials: string;
  /** Its name (objects and clues show it on hover, cast members always). */
  name: string;
  labelAt: PlacedLabel | undefined;
  motion: Motion;
  issueId: string | null;
  resolved: boolean;
  issueMotion: Motion | null;
}

/**
 * One piece on the plan, in pane pixels. Memoized on what it draws, so a placement renders only the new piece (and
 * whatever the spread had to move), not the whole board.
 */
const Piece = memo(function Piece({
  elKey,
  kind,
  phase,
  player,
  x,
  y,
  initials,
  name,
  labelAt,
  motion,
  issueId,
  resolved,
  issueMotion,
}: PieceProps) {
  const common = {
    "data-board-anchor": elKey,
    "data-anchor-x": x,
    "data-anchor-y": y,
    "data-kind": kind,
    "data-phase": phase,
    "data-motion": motion,
    transform: `translate(${x} ${y})`,
  };
  const draft = phase === "draft";
  const marks = (r: number) => (
    <IssueMarks issueId={issueId} resolved={resolved} motion={issueMotion} r={r} />
  );
  const H = OBJECT_HALF;
  switch (kind) {
    case "object":
      return (
        <g {...common}>
          <title>{name}</title>
          {draft ? (
            <rect x={-H} y={-H} width={H * 2} height={H * 2} rx={7} className="lb-pencil lb-fade" />
          ) : (
            <g className="lb-pop">
              <rect
                x={-H}
                y={-H}
                width={H * 2}
                height={H * 2}
                rx={7}
                className="lb-furn"
                filter="url(#lb-shadow)"
              />
              <path d="M0 -6.5 L4.8 0 L0 6.5 L-4.8 0Z" className="lb-furn-mark" />
            </g>
          )}
          {marks(H + 3)}
        </g>
      );
    case "cast":
      return (
        <g {...common}>
          {draft ? (
            <g className="lb-fade">
              <circle r={TOKEN_R} className="lb-pencil" />
              <text y={6} className="lb-initials lb-initials-pencil">
                {initials}
              </text>
              <PieceLabel l={labelAt} className="lb-pencil-label" />
            </g>
          ) : (
            <g className="lb-pop">
              <circle
                r={TOKEN_R}
                className="lb-token"
                data-player={player}
                filter="url(#lb-shadow)"
              />
              <text y={6} className="lb-initials" data-player={player}>
                {initials}
              </text>
              <PieceLabel l={labelAt} className="lb-label" />
            </g>
          )}
          {marks(TOKEN_R)}
        </g>
      );
    case "clue":
      return (
        <g {...common}>
          <circle r={CLUE_R} className={draft ? "lb-pencil lb-fade" : "lb-clue-ring lb-pop"} />
          {draft ? null : (
            <path
              d="M18.4 -24 L22.4 -18.4 L18.4 -12.8 L14.4 -18.4Z"
              className="lb-furn-mark lb-pop"
            />
          )}
        </g>
      );
    case "dialogue":
      // A speech mark above the speaker.
      return (
        <g {...common}>
          <g transform={`translate(-9 ${-TOKEN_R - 18})`} className="lb-pop">
            <rect
              width={18}
              height={12.5}
              rx={5}
              className="lb-token"
              style={{ strokeWidth: 1.2 }}
            />
            <path d="M5 12 L4.5 16 L9.5 12" className="lb-token" style={{ strokeWidth: 1.2 }} />
            <path
              d="M5 6.25h8"
              stroke="var(--lb-token-ring)"
              strokeWidth={1.2}
              strokeLinecap="round"
            />
          </g>
        </g>
      );
    default:
      return null;
  }
});

/** A piece's name, raised while its piece or its quote is pointed at (objects and clues carry no standing label). */
function NameTag({ x, y, text, width }: { x: number; y: number; text: string; width: number }) {
  return (
    <g transform={`translate(${x} ${y})`} className="lb-tag" data-name-tag={text}>
      <rect x={-width / 2 - 8} y={-11.5} width={width + 16} height={23} rx={7} />
      <text y={4}>{text}</text>
    </g>
  );
}

/** Short words for a check result; the full sentence is its tooltip. */
function checkLabel(check: string | undefined, details: string): string {
  switch (check) {
    case "solvable":
    case "culprit":
      return "Can be solved";
    case "dialogue-integrity":
      return "Every conversation ends";
    case "clue-placement":
    case "clues":
      return "Clues where planned";
    case "path":
      return "Every room reachable";
    default:
      return details;
  }
}

/** The Designer's sketches before its plan lands: ghost pieces gathered on the desk, each tied in pencil. */
function SketchTray({ sketches, names }: { sketches: FocusNote[]; names: WorldNames }) {
  const kinds = ["place", "cast", "object"] as const;
  return (
    <motion.div
      key="tray"
      className="absolute inset-0 grid place-items-center p-8"
      exit={{ opacity: 0, transition: { duration: 0.15 } }}
    >
      <div className="w-full max-w-[560px]">
        <p className="m-0 font-text text-heading text-text">Sketching the plan</p>
        <p className="mt-1 mb-5 font-text text-read text-muted">
          The Designer is deciding where everyone stands. Pieces land here first, in pencil.
        </p>
        {kinds.map((kind) => {
          const items = sketches.filter((s) => s.kind === kind);
          if (items.length === 0) return null;
          return (
            <div key={kind} className="mb-4">
              <p className="m-0 mb-2 text-ui-sm font-medium text-muted">
                {kind === "place" ? "Rooms" : kind === "cast" ? "Cast" : "Objects"}
              </p>
              <ul className="m-0 flex list-none flex-wrap gap-x-3 gap-y-2 p-0">
                {items.map((s) => {
                  const n = nameOf(names, s.factId);
                  return (
                    <li
                      key={s.factId}
                      data-sketch={s.factId}
                      data-sketch-key={`${kind === "place" ? "room" : kind}:${s.factId}`}
                      className="lb-pop inline-flex h-8 items-center gap-2 rounded-sm border border-dashed border-line bg-surface/60 pr-2.5 pl-1.5 text-ui-sm text-text"
                    >
                      <span
                        aria-hidden
                        className={`grid size-5 place-items-center border border-dashed border-muted font-text text-[12px] text-muted ${
                          kind === "cast"
                            ? "rounded-full"
                            : kind === "object"
                              ? "rounded-[4px]"
                              : "h-4 w-6 rounded-[3px]"
                        }`}
                      >
                        {kind === "cast" ? (castInitials([n])[0] ?? "") : null}
                      </span>
                      {n}
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        })}
      </div>
    </motion.div>
  );
}

/** The agent at work: a small card in hand and a name pill (DESIGN.md 6). Not rendered under reduced motion. */
function Hand({ stage, at }: { stage: "designer" | "writer" | "builder"; at: Point }) {
  const role = TAMSIN_CREW[stage];
  const red = role.suit === "heart" || role.suit === "diamond";
  return (
    <motion.div
      aria-hidden
      data-testid="board-hand"
      className="pointer-events-none absolute top-0 left-0 z-[7] flex items-start gap-1.5"
      // Up-right of the piece: clear of its name below, its knots up-left and a speech mark above.
      initial={{ opacity: 0, scale: 0.96, x: at.x + 16, y: at.y - 34 }}
      animate={{ opacity: 1, scale: 1, x: at.x + 16, y: at.y - 34 }}
      exit={{ opacity: 0, transition: { duration: 0.15 } }}
      transition={{ ...SPRING_DEFAULT, opacity: { duration: 0.18 } }}
    >
      <span className="grid h-[22px] w-4 -rotate-8 place-items-center rounded-[3px] border border-(--w-card-edge) bg-card-face shadow-2">
        <svg
          aria-hidden
          width={9}
          height={9}
          viewBox="-10 -10 20 20"
          className={red ? "fill-card-red" : "fill-card-ink"}
        >
          <path d="M0 -9.5 L7 0 L0 9.5 L-7 0Z" />
        </svg>
      </span>
      <span
        className={`mt-3 rounded-[7px] px-2 py-[5px] text-[11.5px] leading-none font-medium whitespace-nowrap text-on-accent shadow-2 transition-colors duration-240 ${
          stage === "writer" ? "bg-thread" : "bg-accent-fill"
        }`}
      >
        {role.name}
      </span>
    </motion.div>
  );
}

/**
 * The plan in pane pixels: rooms fitted to the pane (stretched a little to fill it), pieces at their tiles and then
 * spread so no two footprints (piece and name) touch. Clues and speech marks sit on their host.
 */
function panePlan(
  plan: readonly BoardElement[],
  size: { width: number; height: number },
  names: WorldNames,
  measure: (text: string) => number,
): PanePlan {
  const layout = layoutBoard(plan, { load: roomLoad(plan) });
  const box = {
    x: MARGIN.side,
    y: MARGIN.top,
    width: Math.max(1, size.width - MARGIN.side * 2),
    height: Math.max(1, size.height - MARGIN.top - MARGIN.bottom),
  };
  const fit = fitPlan(layout.bounds, box, { maxStretch: 1.8, maxTile: 56 });
  const px = (p: Point) => ({ x: fit.ox + p.x * fit.sx, y: fit.oy + p.y * fit.sy });
  const rooms = new Map<string, Rect>();
  for (const [key, r] of layout.rooms) {
    const a = px(r);
    rooms.set(key, { x: a.x, y: a.y, w: r.w * fit.sx, h: r.h * fit.sy });
  }
  const roomOf = new Map(
    plan.filter((e) => e.kind === "room").map((e) => [e.placeId ?? e.id, e.key]),
  );
  const hostsClue = new Set(plan.filter((e) => e.kind === "clue").map((e) => e.hostKey));
  const talks = new Set(plan.filter((e) => e.kind === "dialogue").map((e) => e.hostKey));
  const items: SpreadItem[] = [];
  for (const e of plan) {
    if (e.kind !== "cast" && e.kind !== "object") continue;
    const p = layout.points.get(e.key);
    if (!p) continue;
    const q = px(p);
    const roomKey = e.placeId ? roomOf.get(e.placeId) : undefined;
    const ring = hostsClue.has(e.key) ? CLUE_R + 1 : 0;
    const half = e.kind === "cast" ? TOKEN_R : OBJECT_HALF;
    const name = e.kind === "cast" ? measure(boardLabel(label(e, names), "cast")) / 2 + 2 : 0;
    const side = Math.max(half, ring, name);
    items.push({
      key: e.key,
      ...q,
      left: side,
      right: side,
      top: Math.max(half + (talks.has(e.key) ? 18 : 0), ring),
      bottom: e.kind === "cast" ? Math.max(TOKEN_R + 18, ring) : Math.max(half, ring),
      room: roomKey ? rooms.get(roomKey) : undefined,
    });
  }
  const spread = spreadPieces(items, { gap: 8, nameBand: 26, pad: 8 });
  const points = new Map<string, Point>();
  for (const [key, p] of layout.points) points.set(key, spread.get(key) ?? px(p));
  for (const e of plan)
    if ((e.kind === "clue" || e.kind === "dialogue") && e.hostKey) {
      const host = points.get(e.hostKey);
      if (host) points.set(e.key, host);
    }
  return {
    rooms,
    points,
    doors: layout.doors.map((d) => ({
      ...px(d),
      roomKey: d.roomKey,
      horizontal: d.side === "north" || d.side === "south",
    })),
    corridors: layout.corridors.map(([a, b], i) => {
      const at = (p: Point) => layout.doors.find((d) => d.x === p.x && d.y === p.y)?.roomKey ?? "";
      return { id: `c${i}`, a: px(a), b: px(b), rooms: [at(a), at(b)] };
    }),
  };
}

/** Each cast member's name, placed clear of its neighbours (pane px). Objects and clues carry no standing label. */
function castLabels(
  elements: readonly ElementView[],
  geo: PanePlan,
  names: WorldNames,
  measure: (text: string) => number,
): Map<string, PlacedLabel> {
  const roomOf = new Map(
    elements.filter((e) => e.kind === "room").map((e) => [e.placeId ?? e.id, e.key]),
  );
  const obstacles = elements.flatMap((e) => {
    const r = e.kind === "room" ? geo.rooms.get(e.key) : undefined;
    if (!r) return [];
    // The room's name, top-left inside its wall.
    const x0 = r.x + 12;
    const y0 = r.y + 7;
    return [{ x0, x1: x0 + measure(label(e, names)), y0, y1: y0 + 15 }];
  });
  const pieces = elements.filter((e) => e.kind === "object");
  const items: LabelItem[] = [];
  for (const e of elements) {
    if (e.kind !== "cast") continue;
    const p = geo.points.get(e.key);
    if (!p) continue;
    const roomKey = e.placeId ? roomOf.get(e.placeId) : undefined;
    items.push({
      key: e.key,
      x: p.x,
      y: p.y,
      half: TOKEN_R,
      text: boardLabel(label(e, names), "cast"),
      room: roomKey ? geo.rooms.get(roomKey) : undefined,
      // Knots sit up-left of a piece, the issue badge up-right.
      marks: [
        { x0: -24, x1: -6, y0: -24, y1: -6 },
        { x0: 8, x1: 22, y0: -22, y1: -8 },
      ],
    });
  }
  // Objects are obstacles for names (as pieces of their own size).
  const objectBoxes = pieces.flatMap((e) => {
    const p = geo.points.get(e.key);
    return p
      ? [
          {
            x0: p.x - OBJECT_HALF,
            x1: p.x + OBJECT_HALF,
            y0: p.y - OBJECT_HALF,
            y1: p.y + OBJECT_HALF,
          },
        ]
      : [];
  });
  return placeLabels(items, { measure, obstacles: [...obstacles, ...objectBoxes] });
}

/** Elements whose name is raised for the current hover: the pointed-at piece, or every piece a hovered quote ties. */
function hoveredKeys(hover: ThreadHover, elements: readonly ElementView[]): Set<string> {
  if (!hover) return new Set();
  if ("elementKey" in hover) return new Set([hover.elementKey]);
  return new Set(elements.filter((e) => e.restsOn.includes(hover.factId)).map((e) => e.key));
}

export const BoardPane = memo(function BoardPane({
  view,
  plan,
  names,
  handStage,
  activated,
  replacement,
  flushing = false,
  showAllThreads = false,
  onShowAllThreads,
}: BoardPaneProps) {
  const reduced = useMotionReduced();
  const measure = useLabelMeasure();
  const motions = useRef(new Map<string, Motion>());
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
  }, []);
  const motionOf = (id: string): Motion => {
    let m = motions.current.get(id);
    if (!m) {
      m = !mounted.current ? "still" : flushing ? "xfade" : "play";
      motions.current.set(id, m);
    }
    return m;
  };
  // Decide every visible thing's entrance now, even before the plan can draw (the pane may not be measured yet).
  for (const e of view.elements) motionOf(`${e.key}:${e.phase}`);
  for (const c of view.checks) motionOf(`check:${c.seq}`);
  const registry = useAnchorRegistry();
  const hover = useThreadHover(registry);
  const paneRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });

  useLayoutEffect(() => {
    const el = paneRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      if (!entry) return;
      setSize({ width: entry.contentRect.width, height: entry.contentRect.height });
      registry?.notify();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [registry]);

  // The whole plan, laid out once per plan and pane size (not per placement).
  const fontsKey = names.facts.size;
  // biome-ignore lint/correctness/useExhaustiveDependencies: names only change the measured widths (fontsKey)
  const geo = useMemo(
    () => panePlan(plan, size, names, measure),
    [plan, size.width, size.height, fontsKey, measure],
  );
  const visible = new Set(view.elements.map((e) => e.key));
  const visibleRef = useRef(visible);
  visibleRef.current = visible;

  // Before the overlay measures in the same commit (layout effects run in tree order), so knots never lag a frame.
  useLayoutEffect(() => {
    if (!registry) return;
    registry.boardEl = paneRef.current;
    registry.setBoard((key) => {
      const el = paneRef.current;
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const p = visibleRef.current.has(key) ? geo.points.get(key) : undefined;
      if (p) return { x: r.left + p.x, y: r.top + p.y };
      // A Designer's sketch, before its piece is on the plan: the thread ties to the sketch's left edge. Once the
      // plan has begun to land the sketches are on their way out (exiting), and their threads wait for the pieces.
      if (visibleRef.current.size > 0) return null;
      const chip = el.querySelector(`[data-sketch-key="${CSS.escape(key)}"]`);
      if (!chip) return null;
      const c = chip.getBoundingClientRect();
      return { x: c.left + 2, y: c.top + c.height / 2, exact: true };
    });
    registry.notify();
  });

  const cast = view.elements.filter((e) => e.kind === "cast");
  const initials = new Map(
    castInitials(cast.map((e) => label(e, names))).map((ini, i) => [cast[i]?.key ?? "", ini]),
  );
  const labelSig = view.elements
    .filter((e) => e.kind === "cast" || e.kind === "object" || e.kind === "room")
    .map((e) => e.key)
    .join("|");
  // biome-ignore lint/correctness/useExhaustiveDependencies: labels depend on which pieces are shown and where
  const labels = useMemo(
    () => castLabels(view.elements, geo, names, measure),
    [labelSig, geo, names, measure],
  );
  const order = { room: 0, object: 1, clue: 2, cast: 3, dialogue: 4 } as const;
  const pieces = view.elements
    .filter((e) => e.kind !== "room")
    .sort((a, b) => order[a.kind] - order[b.kind] || a.order - b.order);

  const focusKey =
    view.focus?.elementKey && visible.has(view.focus.elementKey) ? view.focus.elementKey : null;
  const focusPoint = focusKey ? geo.points.get(focusKey) : undefined;
  const pulses = [
    focusKey && focusPoint ? { id: `f${view.focus?.seq}`, p: focusPoint } : null,
    activated && geo.points.get(activated.key)
      ? { id: `a${activated.at}`, p: geo.points.get(activated.key) as Point }
      : null,
  ].filter((x): x is { id: string; p: Point } => x !== null);

  // Names raised for what is pointed at: objects and clues (cast names always show).
  const raised = hoveredKeys(hover, view.elements);
  const tags = view.elements.flatMap((e) => {
    if (!raised.has(e.key) || (e.kind !== "object" && e.kind !== "clue")) return [];
    const p = geo.points.get(e.key);
    if (!p) return [];
    const host = e.hostKey ? view.elements.find((h) => h.key === e.hostKey) : undefined;
    const text =
      e.kind === "clue" ? `A clue, at ${host ? label(host, names) : "here"}` : label(e, names);
    const lift = e.kind === "clue" ? CLUE_R : OBJECT_HALF;
    const y = p.y - lift - 17 < 16 ? p.y + lift + 17 : p.y - lift - 17;
    return [{ key: e.key, x: p.x, y, text, width: measure(text) }];
  });

  const issue = [...view.issues]
    .reverse()
    .find((i) => i.elementKey && geo.points.get(i.elementKey));
  const issuePoint = issue?.elementKey ? geo.points.get(issue.elementKey) : undefined;
  const issueEl = issue ? view.elements.find((e) => e.key === issue.elementKey) : undefined;
  const empty = view.elements.length === 0;
  // A narrow pane can't seat the three check names beside the tally: the checks show as marks and a count.
  const compactChecks = size.width > 0 && size.width < 880;
  const anyPlaced = view.elements.some((e) => e.phase === "placed");

  return (
    <section
      ref={paneRef}
      aria-label="The game taking shape"
      data-testid="board-pane"
      className="relative min-h-0 overflow-hidden rounded-r-lg border border-line-soft bg-board"
    >
      {replacement ? (
        <div className="absolute inset-0 grid place-items-center p-8">{replacement}</div>
      ) : (
        <>
          {size.width > 0 && !empty ? (
            <svg
              aria-hidden
              data-testid="board-plan"
              className="absolute inset-0 size-full"
              // Pointing at a piece lights its threads (the overlay above takes no pointer events).
              onPointerOver={(ev) => {
                const key = (ev.target as Element)
                  .closest("[data-board-anchor]")
                  ?.getAttribute("data-board-anchor");
                registry?.setHover(key ? { elementKey: key } : null);
              }}
              onPointerLeave={() => registry?.setHover(null)}
              viewBox={`0 0 ${size.width} ${size.height}`}
            >
              <Lattice />
              {geo.corridors.map(({ id, a, b, rooms }) =>
                visible.has(rooms[0]) && visible.has(rooms[1]) ? (
                  <path
                    key={id}
                    data-motion={motionOf(`corridor:${rooms.join(">")}`)}
                    className="lb-corridor lb-fade"
                    d={`M${a.x} ${a.y} L${b.x} ${b.y}`}
                  />
                ) : null,
              )}
              {view.elements
                .filter((e) => e.kind === "room")
                .map((e) => {
                  const r = geo.rooms.get(e.key);
                  return r ? (
                    <Room
                      key={`${e.key}:${e.phase}`}
                      elKey={e.key}
                      phase={e.phase}
                      text={label(e, names)}
                      r={r}
                      anchor={geo.points.get(e.key)}
                      doors={geo.doors.filter((d) => d.roomKey === e.key)}
                      motion={motionOf(`${e.key}:${e.phase}`)}
                    />
                  ) : null;
                })}
              {pieces.map((e) => {
                const p = geo.points.get(e.key);
                return p ? (
                  <Piece
                    key={`${e.key}:${e.phase}`}
                    elKey={e.key}
                    kind={e.kind}
                    phase={e.phase}
                    player={e.role === "player"}
                    x={p.x}
                    y={p.y}
                    initials={initials.get(e.key) ?? (e.kind === "cast" ? "?" : "")}
                    name={label(e, names)}
                    labelAt={labels.get(e.key)}
                    motion={motionOf(`${e.key}:${e.phase}`)}
                    issueId={e.issue?.id ?? null}
                    resolved={e.resolved}
                    issueMotion={
                      e.issue
                        ? motionOf(`issue:${e.key}:${e.issue.id}`)
                        : e.resolved
                          ? motionOf(`resolved:${e.key}`)
                          : null
                    }
                  />
                ) : null;
              })}
              {pulses.map(({ id, p }) => (
                <circle
                  key={id}
                  cx={p.x}
                  cy={p.y}
                  r={TOKEN_R + 6}
                  className="lb-focus-ring lb-pulse"
                />
              ))}
              {tags.map((t) => (
                <NameTag key={t.key} x={t.x} y={t.y} text={t.text} width={t.width} />
              ))}
            </svg>
          ) : null}

          <AnimatePresence>
            {empty && view.sketches.length > 0 ? (
              <SketchTray sketches={view.sketches} names={names} />
            ) : null}
          </AnimatePresence>
          {empty && view.sketches.length === 0 ? (
            <p className="absolute inset-0 m-0 grid place-items-center px-10 text-center font-text text-read text-muted">
              The Designer lays the game out here, then the Builder inks it in.
            </p>
          ) : null}

          <AnimatePresence>
            {handStage && focusPoint && !reduced ? (
              <Hand key="hand" stage={handStage} at={focusPoint} />
            ) : null}
          </AnimatePresence>

          <AnimatePresence>
            {issue && issuePoint ? (
              <motion.div
                key={issue.id}
                role="note"
                data-testid="issue-card"
                className="absolute z-[6] flex max-w-[248px] gap-2 rounded-md border border-line-soft bg-surface-raised px-3 py-2.5 shadow-2"
                style={(() => {
                  const q = issuePoint;
                  const left = q.x + 32 + 248 > size.width ? q.x - 32 - 248 : q.x + 32;
                  return {
                    left: Math.max(8, left),
                    top: Math.max(8, Math.min(q.y - 18, size.height - 160)),
                  };
                })()}
                initial={reduced ? { opacity: 0 } : { opacity: 0, y: 4 }}
                animate={{
                  opacity: 1,
                  y: 0,
                  transition: { duration: 0.24, ease: [0.23, 1, 0.32, 1] },
                }}
                exit={{ opacity: 0, transition: { duration: 0.15 } }}
              >
                <svg
                  aria-hidden
                  viewBox="0 0 12 12"
                  className="mt-px size-3 shrink-0 fill-none stroke-warning"
                  strokeWidth={1.3}
                >
                  <path d="M6 1.4 11 10.4H1z" strokeLinejoin="round" />
                  <path d="M6 4.8v2.6M6 8.9v.1" strokeLinecap="round" />
                </svg>
                <span className="min-w-0 text-ui-sm text-text">
                  <span className="block font-medium">
                    {issueEl ? label(issueEl, names) : "Canon"}: check this against the book
                  </span>
                  <span className="mt-0.5 line-clamp-3 block text-muted">{issue.message}</span>
                </span>
              </motion.div>
            ) : null}
          </AnimatePresence>

          {view.checks.length > 0 ? (
            <ul
              aria-label="Checks"
              className="lb-glass absolute bottom-3 left-3.5 z-[5] m-0 flex list-none items-center gap-3 rounded-[8px] border border-line-soft bg-(--ce-glass) p-0 px-2.5 py-[6px] backdrop-blur-[8px]"
            >
              {view.checks.map((c) => (
                <li
                  key={c.seq}
                  title={
                    compactChecks ? `${checkLabel(c.check, c.details)}: ${c.details}` : c.details
                  }
                  data-motion={motionOf(`check:${c.seq}`)}
                  className="lb-pop flex items-center gap-1.5 text-ui-sm font-medium text-text"
                >
                  <span
                    aria-hidden
                    className={`grid size-3.5 place-items-center rounded-full ${c.ok ? "bg-success" : "bg-danger"}`}
                  >
                    <svg
                      aria-hidden
                      viewBox="0 0 10 10"
                      className="size-2.5 fill-none stroke-surface"
                      strokeWidth={1.6}
                      strokeLinecap="round"
                    >
                      {c.ok ? <path d="M2.4 5.2 4.2 7 7.6 3.2" /> : <path d="M3 3l4 4M7 3 3 7" />}
                    </svg>
                  </span>
                  <span className={compactChecks ? "sr-only" : undefined}>
                    <span className="sr-only">{c.ok ? "Passed: " : "Failed: "}</span>
                    {checkLabel(c.check, c.details)}
                  </span>
                </li>
              ))}
              {compactChecks ? (
                <li aria-hidden className="text-ui-sm font-medium text-text">
                  {view.checks.filter((c) => c.ok).length} of {view.checks.length} checks passed
                </li>
              ) : null}
            </ul>
          ) : null}

          {view.elements.some((e) => e.restsOn.length > 0) && onShowAllThreads ? (
            <button
              type="button"
              data-testid="show-all-threads"
              aria-pressed={showAllThreads}
              onClick={() => onShowAllThreads(!showAllThreads)}
              className="lb-glass absolute top-3 right-3.5 z-[5] flex items-center gap-2 rounded-[8px] border border-line-soft bg-(--ce-glass) px-2.5 py-[6px] text-ui-sm font-medium text-muted backdrop-blur-[8px] transition-[color,transform] duration-180 ease-(--ease-out-strong) hover:text-text active:scale-[.97] aria-pressed:text-text"
            >
              <svg aria-hidden viewBox="0 0 16 10" className="h-2.5 w-4 overflow-visible">
                <path
                  d="M1 8C5 8 7 2 15 2"
                  fill="none"
                  strokeWidth={1.3}
                  strokeLinecap="round"
                  className={`stroke-thread transition-opacity duration-180 ${showAllThreads ? "" : "opacity-45"}`}
                />
                <circle cx={15} cy={2} r={2} className="fill-thread" />
              </svg>
              Show all threads
            </button>
          ) : null}

          {anyPlaced || view.elements.length > 0 ? (
            <p
              data-testid="tally"
              aria-live="off"
              className="lb-glass absolute right-3.5 bottom-3 z-[5] m-0 flex items-center gap-2.5 rounded-[8px] border border-line-soft bg-(--ce-glass) px-2.5 py-[7px] text-ui-sm font-medium text-muted backdrop-blur-[8px]"
            >
              <span
                aria-hidden
                className="size-2 rounded-full bg-thread shadow-[0_0_0_3px_var(--w-thread-wash)]"
              />
              <span>
                <b className="font-semibold text-text tabular-nums">{view.counters.tied}</b> placed{" "}
                {view.counters.tied === 1 ? "thing" : "things"} tied to the book
              </span>
              <span aria-hidden className="text-faint">
                /
              </span>
              <span>
                <b className="font-semibold text-text tabular-nums">{view.counters.loose}</b> loose
              </span>
            </p>
          ) : null}
        </>
      )}
    </section>
  );
});
