/* The dataset drawer (Burrow spec §6): an edge drawer of index cards grouped by kind. It never covers the board: it
   reports the strip it occupies at rest (`onRectChange`) and the host reflows around it; it slides with transform only.

   `opened` (from `dataset.opened`) plays one choreographed sequence per new `seq`:
     open (if closed) → spring-scroll the card into view (interruptible) → highlighter stroke across the field →
     the card lifts and a ghost copy flies to `flyTo(slug)` on the M7 thread curve, drawing the red thread behind it →
     the ghost lands and fades, the thread lets go, the card settles back.
   Bursts queue: at most one sequence plays, repeats of a slug coalesce, a backlog shortens the beats. Reduced motion:
   the drawer opens and scrolls instantly, the highlight is static, the flight is a crossfade at the target. */
import type { DatasetWorld } from "@ce/contracts";
import {
  type AnimationPlaybackControls,
  animate,
  type MotionValue,
  motion,
  motionValue,
  useMotionValue,
  useTransform,
  type ValueAnimationTransition,
} from "motion/react";
import {
  type KeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { type FlightPath, leanAt, type Point, pointAt } from "../../components/motion/flight-path";
import { drawDuration, threadPath } from "../../lib/live-build/threads";
import { useMotionReduced } from "../../theme/use-motion-reduced";
import {
  buildDrawer,
  CHOREO,
  type DrawerCard,
  enqueueOpen,
  filterGroups,
  highlightFor,
  type OpenRequest,
  paceFor,
  pointAtX,
  type QueuedOpen,
  scrollTargetFor,
  threadCurve,
} from "./drawer-model";
import { type CardHighlight, DrawerStyles, IndexCard } from "./IndexCard";

/** Drawer width including the spine, and the spine alone (what stays on screen when closed). */
const DRAWER_W = 320;
const SPINE_W = 30;
/** The ghost lands at this scale (or smaller, to fit the target). */
const GHOST_SCALE = 0.42;
const EASE_DRAWER = [0.32, 0.72, 0, 1] as const;
const EASE_IN_OUT_STRONG = [0.77, 0, 0.175, 1] as const;
const EASE_OUT_STRONG = [0.23, 1, 0.32, 1] as const;

export interface DatasetDrawerProps {
  world: DatasetWorld;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The latest `dataset.opened`. Each new `seq` must reach a render; it plays once. */
  opened?: { slug: string; field?: string; botId: string; seq: number };
  /** Viewport rect the card flies to (the board region or the bot). No rect: the card lifts and settles in place. */
  flyTo?: (slug: string) => DOMRect | undefined;
  /** A sequence finished (also called for every `seq` that was coalesced into it). */
  onSequenceDone?: (seq: number) => void;
  /** Viewport rect the drawer occupies at rest (full width open, the spine closed). Reflow the board around it. */
  onRectChange?: (rect: DOMRect) => void;
  /** Speeds the choreography up. 1 = real time; tests pass ~6. */
  timeScale?: number;
}

interface FlightState {
  card: DrawerCard;
  /** The source card's viewport rect at lift-off. */
  rect: DOMRect;
  path: FlightPath;
  /** The ghost's scale on arrival. */
  scale: number;
  /** The thread is clipped to the right of this x (it leaves from the drawer's edge, as M7 threads leave the book pane). */
  clipX: number;
  highlight: CardHighlight;
  crossfade: boolean;
  token: number;
}

class Aborted extends Error {}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Aborted());
    const t = setTimeout(resolve, Math.max(0, ms));
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        reject(new Aborted());
      },
      { once: true },
    );
  });
}

const nextFrame = (signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(new Aborted());
    requestAnimationFrame(() => (signal.aborted ? reject(new Aborted()) : resolve()));
  });

/** Runs a Motion animation to completion; aborting stops it and rejects. */
function run(
  value: MotionValue<number>,
  to: number,
  options: ValueAnimationTransition<number>,
  signal: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Aborted());
    const controls = animate(value, to, { ...options, onComplete: () => resolve() });
    signal.addEventListener(
      "abort",
      () => {
        controls.stop();
        reject(new Aborted());
      },
      { once: true },
    );
  });
}

/**
 * A spring scroll to one target, in the manner of `useSpringAutoScroll`: a MotionValue written to `scrollTop`, and
 * the user is never fought: a wheel, touch, key or a scroll that is not ours stops it at once (the promise resolves).
 */
function useSpringScroll(ref: React.RefObject<HTMLElement | null>) {
  const [position] = useState(() => motionValue(0));
  const controls = useRef<AnimationPlaybackControls | null>(null);
  const settle = useRef<(() => void) | null>(null);
  const own = useRef<number | null>(null);

  const stop = useCallback(() => {
    controls.current?.stop();
    controls.current = null;
    own.current = null;
    settle.current?.();
    settle.current = null;
  }, []);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const off = position.on("change", (v) => {
      own.current = v;
      el.scrollTop = v;
    });
    const onScroll = () => {
      if (own.current !== null && Math.abs(el.scrollTop - own.current) > 2) stop();
    };
    const opts = { passive: true } as const;
    el.addEventListener("wheel", stop, opts);
    el.addEventListener("touchstart", stop, opts);
    el.addEventListener("keydown", stop);
    el.addEventListener("scroll", onScroll, opts);
    return () => {
      off();
      el.removeEventListener("wheel", stop);
      el.removeEventListener("touchstart", stop);
      el.removeEventListener("keydown", stop);
      el.removeEventListener("scroll", onScroll);
      stop();
    };
  }, [ref, position, stop]);

  const scrollTo = useCallback(
    (target: number, speed: number) =>
      new Promise<void>((resolve) => {
        const el = ref.current;
        stop();
        if (!el) return resolve();
        settle.current = resolve;
        position.jump(el.scrollTop);
        controls.current = animate(position, target, {
          type: "spring",
          visualDuration: 0.35 / speed,
          bounce: 0,
          restDelta: 0.5,
          onComplete: () => {
            controls.current = null;
            settle.current = null;
            resolve();
          },
        });
      }),
    [ref, position, stop],
  );

  return { scrollTo, stop };
}

/* ---------- the flight overlay ---------- */

function CardFlight({
  flight,
  progress,
  ghostOpacity,
  threadOpacity,
}: {
  flight: FlightState;
  progress: MotionValue<number>;
  ghostOpacity: MotionValue<number>;
  threadOpacity: MotionValue<number>;
}) {
  const { path, rect, scale, crossfade } = flight;
  const from = path.from;
  const pose = useTransform(progress, (p) => {
    if (crossfade) return { x: path.to.x - from.x, y: path.to.y - from.y, r: 0, s: scale };
    const pt = pointAt(path, p);
    return {
      x: pt.x - from.x,
      // Leaves from the lifted pose (5 px up), lands level.
      y: pt.y - from.y - 5 * (1 - p),
      r: -1.4 + leanAt(path, p) * 0.25 + 4 * Math.sin(Math.PI * p),
      s: 1 - (1 - scale) * p,
    };
  });
  const x = useTransform(pose, (v) => v.x);
  const y = useTransform(pose, (v) => v.y);
  const rotate = useTransform(pose, (v) => v.r);
  const s = useTransform(pose, (v) => v.s);
  const knot = useTransform(progress, (p) =>
    crossfade ? 1 : Math.min(1, Math.max(0, (p - 0.9) / 0.1)),
  );
  // The M7 thread: the same curve rule, colour, weight and draw (pathLength), from the drawer's edge.
  const d = threadPath({ x: from.x, y: from.y, leadX: null, edge: null }, path.to);
  const pin = pointAtX(path, flight.clipX + 0.5);
  const reveal = useTransform(progress, (p) => (crossfade ? 1 : p));

  return (
    <div
      className="dd"
      aria-hidden
      data-card-flight={flight.token}
      style={{ position: "fixed", inset: 0, pointerEvents: "none", zIndex: 60 }}
    >
      <motion.svg
        width="100%"
        height="100%"
        style={{
          position: "absolute",
          inset: 0,
          overflow: "visible",
          clipPath: `inset(0 0 0 ${Math.round(flight.clipX)}px)`,
          opacity: threadOpacity,
        }}
      >
        <motion.path
          d={d}
          fill="none"
          strokeLinecap="round"
          style={{
            stroke: "var(--w-thread)",
            strokeWidth: 1.25,
            pathLength: reveal,
            filter: "drop-shadow(0 0 3px var(--w-thread-glow))",
          }}
        />
        <circle cx={pin.x} cy={pin.y} r={2.6} style={{ fill: "var(--w-thread)" }} />
        <motion.circle
          cx={path.to.x}
          cy={path.to.y}
          r={4.5}
          style={{ fill: "var(--w-thread)", opacity: knot, scale: knot }}
        />
      </motion.svg>
      <motion.div
        style={{
          position: "absolute",
          left: rect.left,
          top: rect.top,
          width: rect.width,
          x,
          y,
          rotate,
          scale: s,
          opacity: ghostOpacity,
          transformOrigin: "50% 50%",
        }}
      >
        <IndexCard card={flight.card} ghost highlight={flight.highlight} />
      </motion.div>
    </div>
  );
}

/* ---------- the drawer ---------- */

export function DatasetDrawer({
  world,
  open,
  onOpenChange,
  opened,
  flyTo,
  onSequenceDone,
  onRectChange,
  timeScale = 1,
}: DatasetDrawerProps) {
  const reduced = useMotionReduced();
  const model = useMemo(() => buildDrawer(world), [world]);
  const [query, setQuery] = useState("");
  const [keep, setKeep] = useState<string | undefined>();
  const groups = useMemo(() => filterGroups(model.groups, query, keep), [model, query, keep]);
  const visible = useMemo(() => groups.flatMap((g) => g.cards), [groups]);
  const total = model.bySlug.size;

  // Opened by a sequence while the host still says closed: stay open until the host catches up or the user closes.
  const [pinned, setPinned] = useState(false);
  const shown = open || pinned;
  useEffect(() => {
    if (open) setPinned(false);
  }, [open]);

  const [active, setActive] = useState<string | undefined>();
  const tabStop = active && visible.some((c) => c.slug === active) ? active : visible[0]?.slug;
  const [highlight, setHighlight] = useState<{ slug: string; mark: CardHighlight } | null>(null);
  const [lifted, setLifted] = useState<string | null>(null);
  const [flight, setFlight] = useState<FlightState | null>(null);
  const [announce, setAnnounce] = useState("");
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const toggleExpanded = (slug: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (!next.delete(slug)) next.add(slug);
      return next;
    });

  const wrapRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const spineRef = useRef<HTMLButtonElement>(null);
  const { scrollTo, stop: stopScroll } = useSpringScroll(listRef);

  const progress = useMotionValue(0);
  const ghostOpacity = useMotionValue(0);
  const threadOpacity = useMotionValue(0);

  const uid = useId().replace(/[^a-zA-Z0-9-]/g, "");
  const panelId = `dd-panel-${uid}`;

  /* ----- rect reporting: the strip the drawer occupies at rest, not mid-slide ----- */
  const onRectRef = useRef(onRectChange);
  onRectRef.current = onRectChange;
  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const report = () => {
      const r = el.getBoundingClientRect();
      onRectRef.current?.(new DOMRect(r.left, r.top, shown ? DRAWER_W : SPINE_W, r.height));
    };
    report();
    const ro = new ResizeObserver(report);
    ro.observe(el);
    return () => ro.disconnect();
  }, [shown]);

  /* ----- the sequence runner ----- */
  const live = useRef({ flyTo, onSequenceDone, onOpenChange, reduced, timeScale, shown, model });
  live.current = { flyTo, onSequenceDone, onOpenChange, reduced, timeScale, shown, model };
  const queue = useRef<QueuedOpen[]>([]);
  const playing = useRef(false);
  const abort = useRef<AbortController | null>(null);

  const play = useCallback(
    async (item: OpenRequest, pace: number, signal: AbortSignal) => {
      const now = () => live.current;
      const card = now().model.bySlug.get(item.slug);
      if (!card) return;
      const speed = pace * Math.max(0.01, now().timeScale);
      const ms = (n: number) => n / speed;
      const reducedNow = now().reduced;
      const started = performance.now();

      // 1. Open if closed, and keep the card visible through any search filter.
      setKeep(card.slug);
      const opening = !now().shown;
      if (opening) {
        setPinned(true);
        now().onOpenChange(true);
      }
      await nextFrame(signal);
      if (opening && !reducedNow) await wait(ms(CHOREO.scrollLead), signal);

      // 2. Spring-scroll the card into view.
      const list = listRef.current;
      const cardEl = list?.querySelector<HTMLElement>(`[data-slug="${CSS.escape(card.slug)}"]`);
      if (list && cardEl) {
        const lr = list.getBoundingClientRect();
        const cr = cardEl.getBoundingClientRect();
        const target = scrollTargetFor(
          { top: cr.top - lr.top + list.scrollTop, height: cr.height },
          list,
        );
        if (target !== null) {
          if (reducedNow) list.scrollTop = target;
          else
            await Promise.race([
              scrollTo(target, speed),
              new Promise<void>((resolve) => setTimeout(resolve, ms(CHOREO.scrollSettle))),
            ]);
        }
      }
      if (signal.aborted) throw new Aborted();
      if (opening && !reducedNow) {
        const left = ms(CHOREO.sheet) - (performance.now() - started);
        if (left > 0) await wait(left, signal);
      }

      // 3. The highlighter stroke.
      const mark: CardHighlight = {
        key: highlightFor(card, item.field),
        token: item.seq,
        instant: reducedNow,
        ms: Math.round(ms(CHOREO.wipe)),
      };
      setHighlight({ slug: card.slug, mark });
      const field = card.fields.find((f) => mark.key === `field:${f.key}`);
      setAnnounce(`${item.botId} read ${card.name}${field ? `: ${field.label}` : ""}`);
      if (!reducedNow) await wait(ms(CHOREO.wipe - CHOREO.liftOverlap), signal);

      // 4. Lift, fly, land, settle.
      const srcRect = list
        ?.querySelector<HTMLElement>(`[data-slug="${CSS.escape(card.slug)}"]`)
        ?.getBoundingClientRect();
      const dest = now().flyTo?.(card.slug);
      if (!reducedNow) setLifted(card.slug);
      if (!dest || !srcRect || srcRect.width === 0) {
        await wait(reducedNow ? 0 : ms(CHOREO.liftOverlap + CHOREO.hold), signal);
        setLifted(null);
        if (!reducedNow) await wait(ms(CHOREO.exit), signal);
        return;
      }
      await wait(reducedNow ? 0 : ms(CHOREO.liftOverlap + CHOREO.liftLead), signal);
      const from: Point = {
        x: srcRect.left + srcRect.width / 2,
        y: srcRect.top + srcRect.height / 2,
      };
      const to: Point = { x: dest.left + dest.width / 2, y: dest.top + dest.height / 2 };
      const fit = Math.min(dest.width / srcRect.width, dest.height / srcRect.height) * 0.9;
      const panel = panelRef.current?.getBoundingClientRect();
      progress.jump(0);
      ghostOpacity.jump(reducedNow ? 0 : 1);
      threadOpacity.jump(reducedNow ? 0 : 1);
      setFlight({
        card,
        rect: srcRect,
        path: threadCurve(from, to),
        scale: Math.max(0.24, Math.min(GHOST_SCALE, fit)),
        clipX: panel ? panel.right : srcRect.right,
        highlight: { ...mark, instant: true },
        crossfade: reducedNow,
        token: item.seq,
      });
      await nextFrame(signal);
      if (reducedNow) {
        const fade = { duration: CHOREO.crossfade / 1000 / speed, ease: "linear" } as const;
        await Promise.all([
          run(ghostOpacity, 1, fade, signal),
          run(threadOpacity, 1, fade, signal),
        ]);
        await wait(ms(CHOREO.reducedHold), signal);
        await Promise.all([
          run(ghostOpacity, 0, fade, signal),
          run(threadOpacity, 0, fade, signal),
        ]);
      } else {
        await run(
          progress,
          1,
          { duration: drawDuration(from, to) / 1000 / speed, ease: EASE_IN_OUT_STRONG },
          signal,
        );
        await wait(ms(CHOREO.hold), signal);
        setLifted(null);
        const exit = { duration: CHOREO.exit / 1000 / speed, ease: EASE_OUT_STRONG } as const;
        await Promise.all([
          run(ghostOpacity, 0, exit, signal),
          run(
            threadOpacity,
            0,
            { duration: CHOREO.threadFade / 1000 / speed, ease: "easeOut" },
            signal,
          ),
        ]);
      }
      setFlight(null);
    },
    [scrollTo, progress, ghostOpacity, threadOpacity],
  );

  const pump = useCallback(async () => {
    if (playing.current) return;
    const ctl = new AbortController();
    abort.current = ctl;
    playing.current = true;
    try {
      while (queue.current.length > 0 && !ctl.signal.aborted) {
        const item = queue.current[0];
        if (!item) break;
        await play(item, paceFor(queue.current.length - 1), ctl.signal);
        // Coalesced repeats may have joined while it played: report them all.
        const done = queue.current.shift();
        for (const seq of done?.seqs ?? []) live.current.onSequenceDone?.(seq);
      }
    } catch (e) {
      if (!(e instanceof Aborted)) throw e;
    } finally {
      // An abort (unmount) already released the runner; a later run may own it by now.
      if (abort.current === ctl) {
        abort.current = null;
        playing.current = false;
      }
    }
  }, [play]);

  const lastSeq = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!opened || opened.seq === lastSeq.current) return;
    lastSeq.current = opened.seq;
    queue.current = enqueueOpen(
      queue.current,
      { slug: opened.slug, field: opened.field, botId: opened.botId, seq: opened.seq },
      playing.current,
    );
    void pump();
  }, [opened, pump]);

  // Unmount stops the sequence silently (no onSequenceDone for what never finished). The queue is kept, so a remount
  // (StrictMode, a fast refresh) replays the interrupted item instead of dropping it.
  useEffect(() => {
    if (queue.current.length > 0) void pump();
    return () => {
      abort.current?.abort();
      abort.current = null;
      playing.current = false;
    };
  }, [pump]);

  /* ----- user controls ----- */
  const setOpen = (next: boolean) => {
    setPinned(false);
    onOpenChange(next);
    if (!next) stopScroll();
  };

  const focusCard = (slug: string | undefined) => {
    if (!slug) return;
    setActive(slug);
    listRef.current?.querySelector<HTMLElement>(`[data-slug="${CSS.escape(slug)}"]`)?.focus();
  };

  /** Arrow keys, Home and End move between visible cards; ArrowUp from the first returns to the search box. */
  const onCardKey = (e: KeyboardEvent<HTMLElement>, slug: string) => {
    const i = visible.findIndex((c) => c.slug === slug);
    const go = (j: number) => {
      e.preventDefault();
      focusCard(visible[Math.max(0, Math.min(visible.length - 1, j))]?.slug);
    };
    if (e.key === "ArrowDown") go(i + 1);
    else if (e.key === "ArrowUp") {
      if (i === 0) {
        e.preventDefault();
        searchRef.current?.focus();
      } else go(i - 1);
    } else if (e.key === "Home") go(0);
    else if (e.key === "End") go(visible.length - 1);
    else if (
      (e.key === "Enter" || e.key === " ") &&
      (e.target as HTMLElement).matches("[data-card]")
    ) {
      e.preventDefault();
      toggleExpanded(slug);
    }
  };

  const onPanelClick = (e: React.MouseEvent<HTMLElement>) => {
    const slug = (e.target as HTMLElement).closest<HTMLElement>("[data-list-card]")?.dataset
      .listCard;
    if (slug) toggleExpanded(slug);
  };

  const onSearchKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      focusCard(visible[0]?.slug);
    } else if (e.key === "Escape" && query) {
      e.preventDefault();
      e.stopPropagation();
      setQuery("");
    }
  };

  const onPanelKey = (e: KeyboardEvent<HTMLElement>) => {
    const slug = (e.target as HTMLElement).closest<HTMLElement>("[data-card]")?.dataset.slug;
    if (slug) onCardKey(e, slug);
    if (e.key !== "Escape" || e.defaultPrevented) return;
    e.preventDefault();
    setOpen(false);
    spineRef.current?.focus();
  };

  const sheet = reduced
    ? { duration: 0 }
    : { duration: CHOREO.sheet / 1000 / Math.max(0.01, timeScale), ease: EASE_DRAWER };
  const count = query.trim() ? `${visible.length} of ${total}` : `${total} cards`;
  const worldName = model.bySlug.get(world.world.slug)?.name ?? world.world.name;

  return (
    <div
      ref={wrapRef}
      className="dd pointer-events-none absolute inset-y-0 left-0 z-10"
      style={{ width: DRAWER_W }}
      data-dataset-drawer=""
      data-open={shown ? "" : undefined}
    >
      <DrawerStyles />
      <motion.aside
        ref={panelRef}
        aria-label="Dataset"
        className="pointer-events-auto absolute inset-y-0 left-0 flex"
        style={{ width: DRAWER_W }}
        initial={false}
        animate={{ x: shown ? 0 : -(DRAWER_W - SPINE_W) }}
        transition={sheet}
        onKeyDown={onPanelKey}
        onClick={onPanelClick}
      >
        <section
          id={panelId}
          inert={!shown}
          className="flex min-w-0 flex-1 flex-col border-line-soft border-r bg-surface"
        >
          <header className="flex flex-col gap-2.5 border-line-soft border-b px-4 pt-3.5 pb-3">
            <div className="flex items-baseline justify-between gap-3">
              <div className="min-w-0">
                <p className="m-0 font-ui text-faint text-micro uppercase tracking-[0.08em]">
                  Dataset
                </p>
                <h3 className="m-0 truncate font-text text-heading text-text [font-optical-sizing:auto]">
                  {worldName}
                </h3>
              </div>
              <span
                className="shrink-0 font-ui text-muted text-ui-sm tabular-nums"
                aria-live="polite"
              >
                {count}
              </span>
            </div>
            <input
              ref={searchRef}
              type="search"
              value={query}
              onChange={(e) => {
                setKeep(undefined);
                setQuery(e.target.value);
              }}
              onKeyDown={onSearchKey}
              placeholder="Search names"
              aria-label="Search cards by name"
              aria-controls={`${panelId}-list`}
              className="h-8 w-full rounded-md border border-line bg-surface-raised px-2.5 font-ui text-text text-ui placeholder:text-faint focus-visible:outline-2 focus-visible:outline-focus focus-visible:outline-offset-2"
            />
          </header>
          <div
            ref={listRef}
            id={`${panelId}-list`}
            data-drawer-list=""
            className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain px-3.5 pb-6"
          >
            {groups.length === 0 && (
              <p className="m-0 px-1 pt-6 font-text text-muted text-read italic">
                No card is named like that.
              </p>
            )}
            {groups.map((g) => (
              <section key={g.kind} aria-labelledby={`${panelId}-${g.kind}`} data-group={g.kind}>
                <h4
                  id={`${panelId}-${g.kind}`}
                  className="sticky top-0 z-[1] m-0 flex items-baseline justify-between bg-surface px-1 pt-3.5 pb-2 font-ui text-micro text-muted uppercase tracking-[0.08em]"
                >
                  <span>{g.title}</span>
                  <span className="tabular-nums text-faint">{g.cards.length}</span>
                </h4>
                <ul className="m-0 flex list-none flex-col gap-3 p-0">
                  {g.cards.map((c) => (
                    <li key={c.slug} data-list-card={c.slug}>
                      <IndexCard
                        card={c}
                        tabbable={c.slug === tabStop}
                        reduced={reduced}
                        lifted={lifted === c.slug}
                        expanded={expanded.has(c.slug)}
                        highlight={highlight?.slug === c.slug ? highlight.mark : undefined}
                        onFocus={() => setActive(c.slug)}
                      />
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        </section>
        <button
          ref={spineRef}
          type="button"
          aria-expanded={shown}
          aria-controls={panelId}
          aria-label={shown ? "Close the dataset drawer" : "Open the dataset drawer"}
          onClick={() => setOpen(!shown)}
          className="group flex h-full shrink-0 cursor-pointer flex-col items-center gap-3 border-line-soft border-r bg-surface pt-4 text-muted transition-colors duration-180 ease-out-strong hover:bg-accent-wash hover:text-text focus-visible:outline-2 focus-visible:outline-focus focus-visible:-outline-offset-2 active:scale-[.97]"
          style={{ width: SPINE_W }}
        >
          <svg aria-hidden viewBox="0 0 10 10" width="10" height="10">
            <path
              d={shown ? "M6.5 2 3.5 5l3 3" : "M3.5 2l3 3-3 3"}
              fill="none"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          <span className="font-ui text-micro uppercase tracking-[0.12em] [writing-mode:vertical-rl] rotate-180">
            Dataset · {total}
          </span>
        </button>
      </motion.aside>
      <p className="sr-only" aria-live="polite">
        {announce}
      </p>
      {flight &&
        createPortal(
          <CardFlight
            key={flight.token}
            flight={flight}
            progress={progress}
            ghostOpacity={ghostOpacity}
            threadOpacity={threadOpacity}
          />,
          document.body,
        )}
    </div>
  );
}
