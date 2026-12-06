/**
 * Drives the thread overlay's SVG between React commits (DESIGN.md 4.4): React renders one `<g data-thread>` per
 * thread with its static look; this writes geometry and transient motion attributes, so a pane scroll or resize
 * never re-renders React. Every pass reads all rects first, then writes, so it forces at most one layout.
 */
import {
  drawDuration,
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
/** A new thread whose quote has not rendered yet shows its knot alone after this long. */
const QUOTE_WAIT_MS = 900;

interface Known {
  /** pending: waiting for both ends to exist · shown: drawn (or fading) in · settled: was there from the start. */
  phase: "pending" | "shown" | "settled";
  since: number;
  /** End of its draw (or fade) animation; motion attributes come off after it. */
  motionEnd: number;
  freshUntil: number;
}

interface Parts {
  g: SVGGElement;
  path: SVGPathElement | null;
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
  private parts = new Map<string, Parts>();
  private known = new Map<string, Known>();
  private activeEnds: number[] = [];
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
        dot: g.querySelector(".lb-thread-dot"),
        knot: g.querySelector(".lb-knot"),
      });
    }
    const ids = new Set(threads.map((t) => t.id));
    for (const id of this.known.keys()) if (!ids.has(id)) this.known.delete(id);
    for (const t of threads) {
      if (this.known.has(t.id)) continue;
      this.known.set(t.id, {
        phase: this.mounted ? "pending" : "settled",
        since: now,
        motionEnd: 0,
        freshUntil: 0,
      });
    }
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
        ),
      });
    }

    // Which pending threads can appear now.
    const now = performance.now();
    const arriving: { id: string; duration: number; knotOnly: boolean }[] = [];
    for (const t of this.threads) {
      const k = this.known.get(t.id);
      const geo = geometry.get(t.id);
      if (k?.phase !== "pending" || !geo) continue;
      if (geo.start)
        arriving.push({ id: t.id, duration: drawDuration(geo.start, geo.knot), knotOnly: false });
      else if (now - k.since > QUOTE_WAIT_MS)
        arriving.push({ id: t.id, duration: 0, knotOnly: true });
    }
    // A thread whose quote never rendered shows its knot alone: it fades in, it can't draw.
    const motions = arriving.map((a) => ({ id: a.id, duration: a.duration + KNOT_TAIL_MS }));
    const { plans, activeEnds } = planDraws(motions, now, this.activeEnds, {
      instant: this.instant || arriving.some((a) => a.knotOnly),
    });
    this.activeEnds = activeEnds;
    const planOf = new Map(plans.map((p) => [p.id, p]));

    // Write.
    const edges = { top: null as number | null, bottom: null as number | null, x: 0 };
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
        const delay = plan?.delay ?? null;
        k.phase = "shown";
        if (delay === null) {
          g.style.setProperty("--delay", "0ms");
          g.setAttribute("data-appear", "");
          k.motionEnd = now + 200;
        } else {
          g.style.setProperty("--d", `${arrival.duration}ms`);
          g.style.setProperty("--delay", `${delay}ms`);
          g.setAttribute("data-draw", "");
          k.motionEnd = now + delay + arrival.duration + KNOT_TAIL_MS;
        }
        k.freshUntil = plan?.fresh ? now + (delay ?? 0) + arrival.duration + THREAD.freshMs : 0;
      }
      setAttr(g, "data-off", false);
      knot?.setAttribute("transform", `translate(${geo.knot.x} ${geo.knot.y})`);
      const start = geo.start;
      setAttr(g, "data-nopath", start === null);
      if (start) {
        path?.setAttribute("d", threadPath(start, geo.knot));
        dot?.setAttribute("cx", String(start.x));
        dot?.setAttribute("cy", String(Math.round(start.y * 10) / 10));
        if (start.edge) g.setAttribute("data-edge", start.edge);
        else g.removeAttribute("data-edge");
        if (start.edge) {
          edges[start.edge] = start.y;
          edges.x = start.x;
        }
      }
    }
    this.writeEdges(edges);
    this.applyLooks();
  }

  /** The quotes scrolled out of view gather at a chevron on that edge. */
  private writeEdges(edges: { top: number | null; bottom: number | null; x: number }) {
    for (const side of ["top", "bottom"] as const) {
      const mark = this.svg.querySelector<SVGGElement>(`[data-edge-mark="${side}"]`);
      if (!mark) continue;
      const y = edges[side];
      setAttr(mark, "data-off", y === null);
      if (y !== null) mark.setAttribute("transform", `translate(${edges.x} ${y})`);
    }
  }

  /** Fresh, glow, hover and the cap: attribute flips only, no geometry. */
  applyLooks() {
    clearTimeout(this.timer);
    const now = performance.now();
    const fresh = new Set<string>();
    let next = Number.POSITIVE_INFINITY;
    for (const [id, k] of this.known) {
      if (k.phase !== "shown") continue;
      if (k.freshUntil > now) {
        fresh.add(id);
        next = Math.min(next, k.freshUntil);
      }
      const parts = this.parts.get(id);
      if (k.motionEnd > now) next = Math.min(next, k.motionEnd);
      else if (parts && k.motionEnd > 0) {
        parts.g.removeAttribute("data-draw");
        parts.g.removeAttribute("data-appear");
        k.motionEnd = 0;
      }
    }
    const hover = this.registry.hover();
    const looks = threadLooks(this.threads, { hover, fresh });
    let anyHot = false;
    for (const [id, look] of looks) {
      const g = this.parts.get(id)?.g;
      if (!g) continue;
      anyHot ||= look.hot;
      setAttr(g, "data-fresh", look.fresh);
      setAttr(g, "data-glow", look.glow);
      setAttr(g, "data-hot", look.hot);
      setAttr(g, "data-collapsed", !look.path);
    }
    setAttr(this.svg, "data-isolate", anyHot);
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
