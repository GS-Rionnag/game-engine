import { type CSSProperties, memo, useEffect, useId, useLayoutEffect, useRef } from "react";
import type { ThreadSpec } from "../../lib/live-build/view";
import { useMotionReduced } from "../../theme/use-motion-reduced";
import { useAnchorRegistry } from "./anchors";
import { ThreadController } from "./thread-controller";

export type ThreadIssue = "warning" | "error";

interface ThreadOverlayProps {
  threads: readonly ThreadSpec[];
  /** Open canon issues by element key: those threads go dashed in the issue's colour until resolved. */
  issues: ReadonlyMap<string, ThreadIssue>;
  /** A burst is landing at once (DESIGN.md 4.2): new threads fade in instead of drawing. */
  flushing: boolean;
}

/**
 * The red threads (DESIGN.md 4.1, 4.4, 6): one SVG over the two panes, clipped to them, from each quote span (the
 * book pane's edge, level with the line) to the knot beside the board element it became. React renders the threads;
 * a controller writes their geometry when an anchor moves (pane scroll, resize, new step, fonts, theme), batched per
 * frame. `aria-hidden`: the book pane is the accessible equivalent ("used for ...").
 */
export const ThreadOverlay = memo(function ThreadOverlay({
  threads,
  issues,
  flushing,
}: ThreadOverlayProps) {
  const registry = useAnchorRegistry();
  const reduced = useMotionReduced();
  const svgRef = useRef<SVGSVGElement>(null);
  const fadeId = `lb-thread-fade${useId().replace(/[^a-zA-Z0-9-]/g, "")}`;
  const ctl = useRef<ThreadController | null>(null);

  useLayoutEffect(() => {
    const svg = svgRef.current;
    if (!svg || !registry) return;
    const c = new ThreadController(svg, registry);
    ctl.current = c;
    const offMove = registry.subscribe(() => c.measure());
    const offHover = registry.subscribeHover(() => c.applyLooks());
    // Anything else that can move an anchor: the window, fonts arriving, a theme or world swap.
    const ro = new ResizeObserver(() => registry.notify());
    ro.observe(svg);
    const mo = new MutationObserver(() => registry.notify());
    mo.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "data-world", "class"],
    });
    const fonts = () => registry.notify();
    document.fonts?.addEventListener("loadingdone", fonts);
    return () => {
      offMove();
      offHover();
      ro.disconnect();
      mo.disconnect();
      document.fonts?.removeEventListener("loadingdone", fonts);
      c.dispose();
      ctl.current = null;
    };
  }, [registry]);

  useLayoutEffect(() => {
    const c = ctl.current;
    if (c) c.instant = reduced || flushing;
  }, [reduced, flushing]);

  // After every new list: place everything before paint, so nothing flashes at the origin.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-run after React commits a new list or new issue looks
  useLayoutEffect(() => {
    const c = ctl.current;
    if (!c) return;
    c.setThreads(threads);
    c.measure();
  }, [threads, issues]);

  // A new thread whose quote has not rendered gets one more look after the wait (it then shows its knot alone).
  // biome-ignore lint/correctness/useExhaustiveDependencies: checked after each new list
  useEffect(() => {
    if (!ctl.current?.hasPending()) return;
    const t = setTimeout(() => registry?.notify(), 1000);
    return () => clearTimeout(t);
  }, [threads, registry]);

  return (
    <svg
      ref={svgRef}
      aria-hidden
      data-thread-overlay
      data-testid="thread-overlay"
      className="lb-threads pointer-events-none absolute inset-0 z-[5] size-full overflow-hidden"
      style={
        {
          "--lb-thread-fade": `url(#${fadeId})`,
          "--lb-pencil-fade": `url(#${fadeId}p)`,
        } as CSSProperties
      }
    >
      <defs>
        {/* A thread from a quote scrolled out of view fades in from the pane edge. */}
        <linearGradient id={fadeId} x1={0} x2={1} y1={0} y2={0}>
          <stop offset={0} className="lb-thread-fade-stop" stopOpacity={0} />
          <stop offset={0.45} className="lb-thread-fade-stop" stopOpacity={1} />
        </linearGradient>
        <linearGradient id={`${fadeId}p`} x1={0} x2={1} y1={0} y2={0}>
          <stop offset={0} className="lb-pencil-fade-stop" stopOpacity={0} />
          <stop offset={0.45} className="lb-pencil-fade-stop" stopOpacity={1} />
        </linearGradient>
      </defs>
      {threads.map((t) => {
        const issue = t.issue ? (issues.get(t.elementKey) ?? "warning") : null;
        // Pencil: the Designer's plan rests on the quote; the Builder inks it (same thread, new look).
        const look = issue ?? (t.pencil ? "pencil" : t.dashed ? "invented" : "tied");
        return (
          <g
            key={t.id}
            className="lb-thread"
            data-thread={t.id}
            data-fact={t.factId}
            data-element={t.elementKey}
            data-look={look}
            data-off=""
          >
            <path className="lb-thread-under" />
            <path
              className="lb-thread-path"
              pathLength={look === "tied" || look === "pencil" ? 1 : undefined}
            />
            <circle className="lb-thread-dot" r={2.6} />
            <g className="lb-knot">
              <g className="lb-knot-land">
                <circle className="lb-knot-halo" r={11} />
                <circle className="lb-knot-disc" r={7.5} />
                <text className="lb-knot-numeral" y={3.3}>
                  {t.footnote}
                </text>
              </g>
            </g>
          </g>
        );
      })}
      {(["top", "bottom"] as const).map((side) => (
        <g key={side} className="lb-edge-mark" data-edge-mark={side} data-off="">
          <circle r={6.5} />
          <path d={side === "top" ? "M-2.6 1.3 0 -1.3 2.6 1.3" : "M-2.6 -1.3 0 1.3 2.6 -1.3"} />
        </g>
      ))}
    </svg>
  );
});
