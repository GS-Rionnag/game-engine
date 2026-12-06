import { AnimatePresence, motion } from "motion/react";
import { memo, type ReactNode, useLayoutEffect, useMemo, useRef, useState } from "react";
import { TAMSIN_CREW } from "../../components/CrewCard";
import { useMotionReduced } from "../../components/Toast/use-motion-reduced";
import {
  type BoardLayout,
  boardLabel,
  castInitials,
  fitViewBox,
  layoutBoard,
  type Point,
} from "../../lib/live-build/layout";
import type { FocusNote } from "../../lib/live-build/model";
import type { ElementView, LiveView } from "../../lib/live-build/view";
import { useAnchorRegistry } from "./anchors";
import { nameOf, type WorldNames } from "./book-source";

/** Plan units per tile. */
const T = 32;
const SPRING_DEFAULT = { type: "spring", visualDuration: 0.35, bounce: 0 } as const;

interface BoardPaneProps {
  view: LiveView;
  names: WorldNames;
  /** Stage whose hand is on the board (designer, writer, builder); null hides the hand. */
  handStage: "designer" | "writer" | "builder" | null;
  /** Element the user asked to see (Enter on a quote). */
  activated: { key: string; at: number } | null;
  /** In place of the board (failure surface). */
  replacement?: ReactNode;
}

const label = (e: ElementView, names: WorldNames) => e.name ?? nameOf(names, e.id);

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

function Room({
  e,
  layout,
  names,
  k,
}: {
  e: ElementView;
  layout: BoardLayout;
  names: WorldNames;
  /** Screen-constant size factor (1 / plan scale, clamped). */
  k: number;
}) {
  const r = layout.rooms.get(e.key);
  if (!r) return null;
  const [x, y, w, h] = [r.x * T, r.y * T, r.w * T, r.h * T];
  const anchor = layout.points.get(e.key);
  const doors = layout.doors.filter((d) => d.roomKey === e.key);
  const common = {
    "data-board-anchor": e.key,
    "data-anchor-x": anchor ? anchor.x * T : undefined,
    "data-anchor-y": anchor ? anchor.y * T : undefined,
    "data-kind": "room",
  };
  if (e.phase === "draft")
    return (
      <g {...common} data-phase="draft" className="lb-fade">
        <rect x={x} y={y} width={w} height={h} rx={12} className="lb-pencil" />
        <text
          x={x + 10 * k}
          y={y + 18 * k}
          className="lb-room-label"
          style={{ fontSize: 10.5 * k }}
        >
          {label(e, names)}
        </text>
      </g>
    );
  return (
    <g {...common} data-phase="placed">
      <rect className="lb-pop" x={x} y={y} width={w} height={h} rx={12} fill="url(#lb-tile)" />
      <rect className="lb-wall lb-draw" x={x} y={y} width={w} height={h} rx={12} pathLength={1} />
      {doors.map((d) => {
        const horizontal = d.side === "north" || d.side === "south";
        const half = T * 0.45;
        return (
          <line
            key={`${d.side}${d.x}${d.y}`}
            className="lb-door lb-fade"
            x1={d.x * T - (horizontal ? half : 0)}
            y1={d.y * T - (horizontal ? 0 : half)}
            x2={d.x * T + (horizontal ? half : 0)}
            y2={d.y * T + (horizontal ? 0 : half)}
          />
        );
      })}
      <text
        x={x + 10 * k}
        y={y + 18 * k}
        className="lb-room-label lb-fade"
        style={{ fontSize: 10.5 * k }}
      >
        {label(e, names)}
      </text>
    </g>
  );
}

function IssueMarks({ e }: { e: ElementView }) {
  if (e.issue)
    return (
      <g data-issue={e.issue.id}>
        <circle r={20} className="lb-issue-ring lb-fade" />
        <g transform="translate(13 -13)" className="lb-pop">
          <circle r={6.5} fill="var(--ce-warning)" />
          <path
            d="M0 -3.2V0.6M0 2.6v.1"
            stroke="var(--ce-surface)"
            strokeWidth={1.6}
            strokeLinecap="round"
          />
        </g>
      </g>
    );
  if (e.resolved)
    return (
      <g transform="translate(13 -13)" className="lb-pop" data-resolved>
        <circle r={6.5} fill="var(--ce-success)" />
        <path
          d="M-2.6 0.2 -0.8 2 2.8 -1.8"
          fill="none"
          stroke="var(--ce-surface)"
          strokeWidth={1.5}
          strokeLinecap="round"
        />
      </g>
    );
  return null;
}

function Piece({
  e,
  p,
  names,
  initials,
  k,
}: {
  e: ElementView;
  p: Point;
  names: WorldNames;
  initials: string;
  k: number;
}) {
  const common = {
    "data-board-anchor": e.key,
    "data-anchor-x": p.x * T,
    "data-anchor-y": p.y * T,
    "data-kind": e.kind,
    "data-phase": e.phase,
    transform: `translate(${p.x * T} ${p.y * T}) scale(${k})`,
  };
  const draft = e.phase === "draft";
  const name = boardLabel(label(e, names), e.kind === "cast" ? "cast" : "object");
  switch (e.kind) {
    case "object":
      return (
        <g {...common}>
          {draft ? (
            <g className="lb-fade">
              <rect x={-10} y={-10} width={20} height={20} rx={5} className="lb-pencil" />
              <text y={23} className="lb-pencil-label">
                {name}
              </text>
            </g>
          ) : (
            <g className="lb-pop">
              <rect
                x={-10}
                y={-10}
                width={20}
                height={20}
                rx={5}
                className="lb-furn"
                filter="url(#lb-shadow)"
              />
              <path d="M0 -4.5 L3.4 0 L0 4.5 L-3.4 0Z" className="lb-furn-mark" />
              <text y={23} className="lb-label">
                {name}
              </text>
            </g>
          )}
          <IssueMarks e={e} />
        </g>
      );
    case "cast":
      return (
        <g {...common}>
          {draft ? (
            <g className="lb-fade">
              <circle r={14} className="lb-pencil" />
              <text
                y={5}
                className="lb-pencil-label"
                style={{ fontSize: 14, fontFamily: "var(--font-text)" }}
              >
                {initials}
              </text>
              <text y={28} className="lb-pencil-label">
                {name}
              </text>
            </g>
          ) : (
            <g className="lb-pop">
              <circle
                r={14}
                className="lb-token"
                data-player={e.role === "player"}
                filter="url(#lb-shadow)"
              />
              <text y={5} className="lb-initials" data-player={e.role === "player"}>
                {initials}
              </text>
              <text y={28} className="lb-label">
                {name}
              </text>
            </g>
          )}
          <IssueMarks e={e} />
        </g>
      );
    case "clue":
      return (
        <g {...common}>
          <circle r={21} className={draft ? "lb-pencil lb-fade" : "lb-clue-ring lb-pop"} />
          {draft ? null : (
            <path d="M15 -20.5 L18.5 -16 L15 -11.5 L11.5 -16Z" className="lb-furn-mark lb-pop" />
          )}
        </g>
      );
    case "dialogue":
      return (
        <g {...common}>
          <g transform="translate(-24 -26)" className="lb-pop">
            <rect width={17} height={12} rx={5} className="lb-token" style={{ strokeWidth: 1.1 }} />
            <path d="M5 11.5 L4 15.5 L9 11.5" className="lb-token" style={{ strokeWidth: 1.1 }} />
            <path
              d="M4.5 6h8"
              stroke="var(--lb-token-ring)"
              strokeWidth={1.1}
              strokeLinecap="round"
            />
          </g>
        </g>
      );
    default:
      return null;
  }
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

/** The Designer's sketches before its plan lands: ghost pieces gathered on the desk. */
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
              <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
                {items.map((s) => {
                  const n = nameOf(names, s.factId);
                  return (
                    <li
                      key={s.factId}
                      data-sketch={s.factId}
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
      initial={{ opacity: 0, scale: 0.96, x: at.x - 6, y: at.y - 8 }}
      animate={{ opacity: 1, scale: 1, x: at.x - 6, y: at.y - 8 }}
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

export const BoardPane = memo(function BoardPane({
  view,
  names,
  handStage,
  activated,
  replacement,
}: BoardPaneProps) {
  const reduced = useMotionReduced();
  const registry = useAnchorRegistry();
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

  // Layout only depends on where things are, not on their phase or issues.
  const shapeKey = view.elements
    .map(
      (e) =>
        `${e.key}@${e.placeId}${e.tile?.x},${e.tile?.y}${e.size?.w}x${e.size?.h}${e.exits?.length}`,
    )
    .join("|");
  // biome-ignore lint/correctness/useExhaustiveDependencies: keyed on shapeKey, the layout's real inputs
  const layout = useMemo(() => layoutBoard(view.elements), [shapeKey]);
  const vb = {
    x: layout.bounds.x * T,
    y: layout.bounds.y * T,
    w: layout.bounds.w * T,
    h: layout.bounds.h * T,
  };
  // Leave room for the tally and the checks list around the plan.
  const inner = { width: Math.max(1, size.width - 48), height: Math.max(1, size.height - 72) };
  const fitted = fitViewBox(inner, vb);
  const fit = { scale: fitted.scale, ox: fitted.ox + 24, oy: fitted.oy + 28 };
  // Pieces and labels keep a readable on-screen size however small the plan is drawn.
  const k = Math.min(1.7, Math.max(1, 1 / fit.scale));
  const toPane = (p: Point) => ({
    x: fit.ox + p.x * T * fit.scale,
    y: fit.oy + p.y * T * fit.scale,
  });

  // Before the overlay measures in the same commit (layout effects run in tree order), so knots never lag a frame.
  useLayoutEffect(() => {
    if (!registry) return;
    registry.boardEl = paneRef.current;
    registry.setBoard((key) => {
      const p = layout.points.get(key);
      const el = paneRef.current;
      if (!p || !el) return null;
      const r = el.getBoundingClientRect();
      const q = { x: fit.ox + p.x * T * fit.scale, y: fit.oy + p.y * T * fit.scale };
      return { x: r.left + q.x, y: r.top + q.y };
    });
    registry.notify();
  });

  const cast = view.elements.filter((e) => e.kind === "cast");
  const initials = new Map(
    castInitials(cast.map((e) => label(e, names))).map((ini, i) => [cast[i]?.key ?? "", ini]),
  );
  const visible = new Set(view.elements.map((e) => e.key));
  const order = { room: 0, object: 1, clue: 2, cast: 3, dialogue: 4 } as const;
  const pieces = view.elements
    .filter((e) => e.kind !== "room")
    .sort((a, b) => order[a.kind] - order[b.kind] || a.order - b.order);

  const focusKey =
    view.focus?.elementKey && visible.has(view.focus.elementKey) ? view.focus.elementKey : null;
  const focusPoint = focusKey ? layout.points.get(focusKey) : undefined;
  const pulses = [
    focusKey && focusPoint ? { id: `f${view.focus?.seq}`, p: focusPoint } : null,
    activated && layout.points.get(activated.key)
      ? { id: `a${activated.at}`, p: layout.points.get(activated.key) as Point }
      : null,
  ].filter((x): x is { id: string; p: Point } => x !== null);

  const issue = [...view.issues]
    .reverse()
    .find((i) => i.elementKey && layout.points.get(i.elementKey));
  const issuePoint = issue?.elementKey ? layout.points.get(issue.elementKey) : undefined;
  const issueEl = issue ? view.elements.find((e) => e.key === issue.elementKey) : undefined;
  const empty = view.elements.length === 0;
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
              <g transform={`translate(${fit.ox} ${fit.oy}) scale(${fit.scale})`}>
                {layout.corridors.map(([a, b]) => (
                  <path
                    key={`${a.x},${a.y}-${b.x},${b.y}`}
                    className="lb-corridor lb-fade"
                    d={`M${a.x * T} ${a.y * T} L${b.x * T} ${b.y * T}`}
                  />
                ))}
                {view.elements
                  .filter((e) => e.kind === "room")
                  .map((e) => (
                    <Room key={`${e.key}:${e.phase}`} e={e} layout={layout} names={names} k={k} />
                  ))}
                {pieces.map((e) => {
                  const p = layout.points.get(e.key);
                  return p ? (
                    <Piece
                      key={`${e.key}:${e.phase}`}
                      e={e}
                      p={p}
                      names={names}
                      initials={initials.get(e.key) ?? (e.kind === "cast" ? "?" : "")}
                      k={k}
                    />
                  ) : null;
                })}
                {pulses.map(({ id, p }) => (
                  <circle
                    key={id}
                    cx={p.x * T}
                    cy={p.y * T}
                    r={18 * k}
                    className="lb-focus-ring lb-pulse"
                  />
                ))}
              </g>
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
              <Hand key="hand" stage={handStage} at={toPane(focusPoint)} />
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
                  const q = toPane(issuePoint);
                  const left = q.x + 28 + 248 > size.width ? q.x - 28 - 248 : q.x + 28;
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
                  title={c.details}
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
                  <span>
                    <span className="sr-only">{c.ok ? "Passed: " : "Failed: "}</span>
                    {checkLabel(c.check, c.details)}
                  </span>
                </li>
              ))}
            </ul>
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
