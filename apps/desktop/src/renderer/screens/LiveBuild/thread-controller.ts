/**
 * Drives the thread overlay's SVG between React commits (DESIGN.md 4.4): React renders one `<g data-thread>` per
 * thread with its static look; this writes geometry and transient motion attributes, so a pane scroll or resize
 * never re-renders React. Every pass reads all rects first, then writes, so it forces at most one layout.
 */
import {
  drawDuration,
  edgeSlots,
  knotIndexes,
  knotPoint,
  planDraws,
  THREAD,
  type ThreadStart,
  threadLooks,
  threadPath,
  threadStart,
} from "../../lib/live-build/threads";
import type { ThreadSpec } from "../../lib/live-build/view";
import type { AnchorRegistry } from "./anchors";

/** The knot lands over the stroke's last 120 ms and runs 450 ms: the draw is busy this long after the stroke. */
const KNOT_TAIL_MS = 330;
/** Cause, then effect: the piece starts its pop, then its thread sets off from the book (DESIGN.md 4.1). */
const LEAD_MS = 70;
/** A new thread whose quote has not rendered yet shows its knot alone after this long. */
const QUOTE_WAIT_MS = 900;

interface Known {
  /** pending: waiting for both ends to exist · shown: drawn (or fading) in · settled: was there from the start. */
  phase: "pending" | "shown" | "settled";
  since: number;
  /** End of its draw (or fade) animation, knot included; motion attributes come off after it. */
  motionEnd: number;
  /** End of the stroke itself: past it the thread no longer counts as drawing (the knot may still be landing). */
  strokeEnd: number;
  /** It draws on (rather than fading in): its path shows until the knot has landed. */
  draws: boolean;
  freshUntil: number;
  /** Was drawn in pencil and is being inked over (the pencil line stays under the ink until it lands). */
  inking: boolean;
  /** Was shown, then lost an end (a sketch tray going away): it draws again when the end comes back. */
  lost: boolean;
  /** Has had both ends at least once. */
  seen: boolean;
}

interface Parts {
  g: SVGGElement;
  path: SVGPathElement | null;
  /** The pencil line under the ink while a pencil thread is inked over. */
  under: SVGPathElement | null;
  dot: SVGCircleElement | null;
  knot: SVGGElement | null;
}

interface Geometry {
  start: ThreadStart | null;
  knot: { x: number; y: number };
}

const setAttr = (el: Element, name: string, on: boolean) => {
  if (on) {
    if (!el.hasAttribute(name)) el.setAttribute(name, "");
  } else if (el.hasAttribute(name)) el.removeAttribute(name);
};

export class ThreadController {
  private threads: readonly ThreadSpec[] = [];
  private pencil = new Map<string, boolean>();
  private parts = new Map<string, Parts>();
  private known = new Map<string, Known>();
  private activeEnds: number[] = [];
  /** Threads whose quote is scrolled out of view: the edge they attach to (from the last measure). */
  private edgeOf = new Map<string, { edge: "top" | "bottom"; x: number; y: number }>();
  private mounted = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** New threads fade in instead of drawing (reduced motion, or a burst landing at once). */
  instant = false;

  constructor(
    private svg: SVGSVGElement,
    private registry: AnchorRegistry,
  ) {}

  /** After React committed a new thread list. The first list is the screen as it was: no draws. */
  setThreads(threads: readonly ThreadSpec[]) {
    const now = performance.now();
    this.threads = threads;
    this.parts.clear();
    for (const g of this.svg.querySelectorAll<SVGGElement>("g[data-thread]")) {
      const id = g.dataset.thread ?? "";
      this.parts.set(id, {
        g,
        path: g.querySelector(".lb-thread-path"),
        under: g.querySelector(".lb-thread-under"),
        dot: g.querySelector(".lb-thread-dot"),
        knot: g.querySelector(".lb-knot"),
      });
    }
    const ids = new Set(threads.map((t) => t.id));
    for (const id of this.known.keys()) if (!ids.has(id)) this.known.delete(id);
    for (const t of threads) {
      const k = this.known.get(t.id);
      const wasPencil = this.pencil.get(t.id);
      this.pencil.set(t.id, t.pencil);
      if (k) {
        // The Builder inks a pencilled thread: it draws again, in ink, over its pencil line.
        if (wasPencil && !t.pencil && this.mounted) {
          k.phase = "pending";
          k.since = now;
          k.inking = true;
        }
        continue;
      }
      this.known.set(t.id, {
        phase: this.mounted ? "pending" : "settled",
        since: now,
        motionEnd: 0,
        strokeEnd: 0,
        draws: false,
        freshUntil: 0,
        inking: false,
        lost: false,
        seen: false,
      });
    }
    for (const id of this.pencil.keys()) if (!ids.has(id)) this.pencil.delete(id);
    this.mounted = true;
  }

  /** Recompute every anchor (rAF-batched by the registry): read all rects, then write. */
  measure() {
    // Read.
    const book = this.registry.bookPaneRect();
    const root = this.svg.getBoundingClientRect();
    const reads = this.threads.map((t) => ({
      t,
      quote: this.registry.quoteRect(t.factId),
      board: this.registry.boardPoint(t.elementKey),
    }));

    // Compute (overlay-local coordinates).
    const idx = knotIndexes(this.threads);
    const pane = book && {
      top: book.top - root.top,
      bottom: book.bottom - root.top,
      left: book.left - root.left,
      right: book.right - root.left,
    };
    const geometry = new Map<string, Geometry | null>();
    for (const { t, quote, board } of reads) {
      if (!board || !pane) {
        geometry.set(t.id, null);
        continue;
      }
      const local = quote && {
        top: quote.top - root.top,
        bottom: quote.bottom - root.top,
        left: quote.left - root.left,
        right: quote.right - root.left,
        height: quote.height,
      };
      geometry.set(t.id, {
        start: threadStart(local, pane),
        knot: knotPoint(
          { x: board.x - root.left, y: board.y - root.top },
          t.elementKey,
          idx.get(t.id) ?? 0,
          board.exact,
        ),
      });
    }
    // Quotes out of view attach along the edge in book order, so their threads don't all leave from one point.
    if (pane) {
      const edged: { key: string; edge: "top" | "bottom"; order: number }[] = [];
      for (const { t, quote } of reads) {
        const start = geometry.get(t.id)?.start;
        if (start?.edge && quote) edged.push({ key: t.factId, edge: start.edge, order: quote.top });
      }
      const slots = edgeSlots(edged, pane);
      for (const t of this.threads) {
        const geo = geometry.get(t.id);
        const y = slots.get(t.factId);
        if (geo?.start?.edge && y !== undefined) geo.start = { ...geo.start, y };
      }
    }

    // Which pending threads can appear now.
    const now = performance.now();
    const arriving: { id: string; duration: number; knotOnly: boolean }[] = [];
    for (const t of this.threads) {
      const k = this.known.get(t.id);
      const geo = geometry.get(t.id);
      if (k && geo) k.seen = true;
      if (k && !geo && k.phase !== "pending" && k.seen) k.lost = true;
      else if (k?.lost && geo) {
        k.lost = false;
        k.phase = "pending";
        k.since = now;
      }
      if (k?.phase !== "pending" || !geo) continue;
      if (geo.start)
        arriving.push({ id: t.id, duration: drawDuration(geo.start, geo.knot), knotOnly: false });
      else if (now - k.since > QUOTE_WAIT_MS)
        arriving.push({ id: t.id, duration: 0, knotOnly: true });
    }
    // A thread whose quote never rendered shows its knot alone: it fades in, it can't draw. Only strokes count
    // towards the draws at once; a knot still landing does not.
    const motions = arriving.map((a) => ({ id: a.id, duration: LEAD_MS + a.duration }));
    const { plans, activeEnds } = planDraws(motions, now, this.activeEnds, {
      instant: this.instant || arriving.some((a) => a.knotOnly),
    });
    this.activeEnds = activeEnds;
    const planOf = new Map(plans.map((p) => [p.id, p]));

    // Write.
    this.edgeOf.clear();
    for (const t of this.threads) {
      const parts = this.parts.get(t.id);
      const geo = geometry.get(t.id);
      const k = this.known.get(t.id);
      if (!parts || !k) continue;
      const { g, path, dot, knot } = parts;
      if (!geo || k.phase === "pending") {
        const arrival = arriving.find((a) => a.id === t.id);
        if (!geo || !arrival) {
          setAttr(g, "data-off", true);
          continue;
        }
        const plan = planOf.get(t.id);
        const delay = plan?.delay == null ? null : plan.delay + LEAD_MS;
        k.phase = "shown";
        setAttr(g, "data-inking", k.inking);
        k.inking = false;
        if (delay === null) {
          g.style.setProperty("--delay", "0ms");
          g.setAttribute("data-appear", "");
          k.motionEnd = now + 200;
          k.strokeEnd = 0;
          k.draws = false;
        } else {
          g.style.setProperty("--d", `${arrival.duration}ms`);
          g.style.setProperty("--delay", `${delay}ms`);
          g.setAttribute("data-draw", "");
          k.strokeEnd = now + delay + arrival.duration;
          k.motionEnd = k.strokeEnd + KNOT_TAIL_MS;
          k.draws = true;
        }
        k.freshUntil = plan?.fresh ? now + (delay ?? 0) + arrival.duration + THREAD.freshMs : 0;
      }
      setAttr(g, "data-off", false);
      knot?.setAttribute("transform", `translate(${geo.knot.x} ${geo.knot.y})`);
      const start = geo.start;
      setAttr(g, "data-nopath", start === null);
      if (start) {
        const d = threadPath(start, geo.knot);
        path?.setAttribute("d", d);
        parts.under?.setAttribute("d", d);
        dot?.setAttribute("cx", String(start.x));
        dot?.setAttribute("cy", String(Math.round(start.y * 10) / 10));
        if (start.edge) g.setAttribute("data-edge", start.edge);
        else g.removeAttribute("data-edge");
        if (start.edge) this.edgeOf.set(t.id, { edge: start.edge, x: start.x, y: start.y });
      }
    }
    this.applyLooks();
  }

  /** The quotes scrolled out of view gather at a chevron on that edge, while one of their threads shows a path. */
  private writeEdges(shown: ReadonlySet<string>) {
    const edges = { top: null as number | null, bottom: null as number | null, x: 0 };
    for (const [id, e] of this.edgeOf) {
      if (!shown.has(id)) continue;
      // The chevron marks the outermost slot.
      const was = edges[e.edge];
      edges[e.edge] =
        was === null ? e.y : e.edge === "top" ? Math.min(was, e.y) : Math.max(was, e.y);
      edges.x = e.x;
    }
    for (const side of ["top", "bottom"] as const) {
      const mark = this.svg.querySelector<SVGGElement>(`[data-edge-mark="${side}"]`);
      if (!mark) continue;
      const y = edges[side];
      setAttr(mark, "data-off", y === null);
      if (y !== null) mark.setAttribute("transform", `translate(${edges.x} ${y})`);
    }
  }

  /** Fresh, glow, hover, "show all" and the cap: attribute flips only, no geometry. */
  applyLooks() {
    clearTimeout(this.timer);
    const now = performance.now();
    const fresh = new Set<string>();
    const drawing = new Set<string>();
    let next = Number.POSITIVE_INFINITY;
    for (const [id, k] of this.known) {
      if (k.phase !== "shown") continue;
      if (k.freshUntil > now) {
        fresh.add(id);
        next = Math.min(next, k.freshUntil);
      }
      const parts = this.parts.get(id);
      // Past its stroke the thread hands over to the knot's landing (same animation, so nothing restarts).
      if (k.strokeEnd > now) next = Math.min(next, k.strokeEnd);
      else if (parts && k.strokeEnd > 0) {
        parts.g.removeAttribute("data-draw");
        parts.g.setAttribute("data-land", "");
        k.strokeEnd = 0;
      }
      if (k.motionEnd > now) {
        if (k.draws) drawing.add(id);
        next = Math.min(next, k.motionEnd);
      } else if (parts && k.motionEnd > 0) {
        parts.g.removeAttribute("data-draw");
        parts.g.removeAttribute("data-land");
        parts.g.removeAttribute("data-appear");
        parts.g.removeAttribute("data-inking");
        k.motionEnd = 0;
      }
    }
    const hover = this.registry.hover();
    const looks = threadLooks(this.threads, {
      hover,
      fresh,
      drawing,
      showAll: this.registry.showAll(),
    });
    let anyHot = false;
    const shown = new Set<string>();
    for (const [id, look] of looks) {
      const g = this.parts.get(id)?.g;
      if (!g) continue;
      anyHot ||= look.hot;
      if (look.path && this.known.get(id)?.phase === "shown") shown.add(id);
      setAttr(g, "data-fresh", look.fresh);
      setAttr(g, "data-glow", look.glow);
      setAttr(g, "data-hot", look.hot);
      setAttr(g, "data-collapsed", !look.path);
    }
    setAttr(this.svg, "data-isolate", anyHot);
    setAttr(this.svg, "data-all", this.registry.showAll());
    this.writeEdges(shown);
    if (next !== Number.POSITIVE_INFINITY)
      this.timer = setTimeout(() => this.applyLooks(), Math.max(16, next - now + 4));
  }

  /** Pending threads may be waiting on a quote that never renders; check once more after the wait. */
  hasPending(): boolean {
    for (const k of this.known.values()) if (k.phase === "pending") return true;
    return false;
  }

  dispose() {
    clearTimeout(this.timer);
  }
}
