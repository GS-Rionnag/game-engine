/* <DotStage>: the Burrow's Dots, drawn as particle swarms on one WebGL canvas.

   - The canvas never takes the pointer. Each Dot has an invisible <button> that follows its centre: hover, focus,
     click and the accessible name live there (keyboard and screen readers see buttons, not a canvas).
   - One rAF loop steps the swarm and draws it. It stops while the tab is hidden. Under reduced motion it draws only
     after a change (Dots snap to their shapes; no drift, trail, blink or flight).
   - The theme comes from html[data-theme]; a switch recolours without rebuilding anything. */
import {
  type CSSProperties,
  forwardRef,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
} from "react";
import { useMotionReduced } from "../../theme/use-motion-reduced";
import { useDotDetail } from "./dot-detail";
import { dotLabel, dotLookOf } from "./dot-look";
import { type DotInput, SWARM_STYLES, Swarm, type SwarmStyle } from "./swarm";
import { SwarmRenderer } from "./swarm-renderer";

export interface StageDot extends DotInput {
  /** The Director's funny name. */
  name: string;
  /** Role label for the tag and the accessible name; defaults to the type's label. */
  roleLabel?: string;
  waitReason?: string;
}

export interface DotStageHandle {
  /** A message: couriers fly from one Dot to another. */
  send(fromId: string, toId: string): void;
  /** The same reaction a click gives (used by stories and tests). */
  poke(id: string): void;
}

export interface DotStageProps {
  dots: readonly StageDot[];
  /** Particle look. Default: the user's Dots setting (Settings > General; dust unless changed). */
  look?: SwarmStyle;
  onActivate?: (id: string) => void;
  /** A hatching Dot has assembled, a retiring one has scattered, or a done one has flown home into the Director
   *  (the caller then removes retired and done Dots). */
  onSettled?: (id: string) => void;
  className?: string;
  style?: CSSProperties;
}

const CSS = `
.ce-dots{position:relative;overflow:hidden;contain:strict}
.ce-dots__canvas{position:absolute;inset:0;width:100%;height:100%;display:block;pointer-events:none}
.ce-dots__hit{appearance:none;position:absolute;left:0;top:0;margin:0;padding:0;border:0;background:none;border-radius:50%;cursor:pointer;will-change:transform;-webkit-tap-highlight-color:transparent}
.ce-dots__hit:focus-visible{outline:2px solid var(--ce-focus);outline-offset:3px}
.ce-dots__tag{position:absolute;left:50%;top:calc(100% + 8px);display:flex;flex-direction:column;align-items:center;white-space:nowrap;pointer-events:none;color:var(--ce-text);font:italic 500 12.5px/1.2 var(--font-text);opacity:0;transform:translate(-50%,3px);transition:opacity .18s cubic-bezier(.23,1,.32,1),transform .18s cubic-bezier(.23,1,.32,1)}
.ce-dots__tag small{font:400 11px/1.3 var(--font-ui);color:var(--ce-text-muted)}
.ce-dots__hit:is(:hover,:focus-visible) .ce-dots__tag{opacity:1;transform:translate(-50%,0)}
html[data-reduced-motion="true"] .ce-dots__tag{transition:none}
`;

const isDark = () => document.documentElement.dataset.theme === "dark";

export const DotStage = forwardRef<DotStageHandle, DotStageProps>(function DotStage(
  { dots, look: lookProp, onActivate, onSettled, className, style },
  ref,
) {
  const reduced = useMotionReduced();
  const detail = useDotDetail();
  const look = lookProp ?? SWARM_STYLES[detail];
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const hits = useRef(new Map<string, HTMLButtonElement>());
  const swarmRef = useRef<Swarm | null>(null);
  const kick = useRef<() => void>(() => {});
  const latest = useRef({ dots, onSettled });
  latest.current = { dots, onSettled };

  if (!swarmRef.current || swarmRef.current.style !== look) swarmRef.current = new Swarm(look);
  const swarm = swarmRef.current;

  useImperativeHandle(
    ref,
    () => ({
      send: (a, b) => {
        swarm.send(a, b);
        kick.current();
      },
      poke: (id) => {
        swarm.poke(id);
        kick.current();
      },
    }),
    [swarm],
  );

  // Inputs → swarm (before paint, so a new Dot is placed before its first frame).
  useLayoutEffect(() => {
    swarm.reduced = reduced;
    swarm.sync(dots);
    kick.current();
  }, [swarm, dots, reduced]);

  // Renderer, loop, resize, theme and pointer.
  useEffect(() => {
    const el = host.current;
    const cv = canvas.current;
    if (!el || !cv) return;
    let renderer: SwarmRenderer;
    try {
      renderer = new SwarmRenderer(cv);
    } catch {
      return; // no WebGL: the buttons still work; nothing is drawn
    }
    swarm.setDark(isDark());
    const settledSeen = new Set<string>();
    let raf = 0;
    let last: number | null = null;

    const frame = (now: number) => {
      raf = 0;
      const dt = last === null ? 1000 / 60 : now - last;
      last = now;
      swarm.step(dt);
      renderer.render(swarm);
      for (const d of latest.current.dots) {
        const btn = hits.current.get(d.id);
        const c = swarm.centre(d.id);
        if (btn && c) {
          const r = c.r * 1.15;
          btn.style.width = `${2 * r}px`;
          btn.style.height = `${2 * r}px`;
          btn.style.transform = `translate3d(${Math.round(c.x - r)}px, ${Math.round(c.y - r)}px, 0)`;
        }
        if (d.state === "hatching" || d.state === "retiring" || d.state === "done") {
          const key = `${d.id}:${d.state}`;
          if (!settledSeen.has(key) && swarm.settled(d.id)) {
            settledSeen.add(key);
            latest.current.onSettled?.(d.id);
          }
        }
      }
      if (!swarm.reduced && !document.hidden) raf = requestAnimationFrame(frame);
    };
    const start = () => {
      if (raf !== 0 || document.hidden) return;
      last = null;
      raf = requestAnimationFrame(frame);
    };
    kick.current = start;

    const size = () => {
      const r = el.getBoundingClientRect();
      renderer.resize(r.width, r.height, window.devicePixelRatio || 1);
      start();
    };
    const ro = new ResizeObserver(size);
    ro.observe(el);
    size();

    const themeObs = new MutationObserver(() => {
      swarm.setDark(isDark());
      start();
    });
    themeObs.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });

    const move = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      swarm.setPointer(e.clientX - r.left, e.clientY - r.top, true);
      if (swarm.reduced) start();
    };
    const leave = () => swarm.setPointer(0, 0, false);
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerleave", leave);
    const vis = () => {
      if (document.hidden) {
        cancelAnimationFrame(raf);
        raf = 0;
      } else start();
    };
    document.addEventListener("visibilitychange", vis);
    start();
    return () => {
      kick.current = () => {};
      cancelAnimationFrame(raf);
      ro.disconnect();
      themeObs.disconnect();
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerleave", leave);
      document.removeEventListener("visibilitychange", vis);
      renderer.dispose();
    };
  }, [swarm]);

  return (
    <div
      ref={host}
      className={className ? `ce-dots ${className}` : "ce-dots"}
      style={style}
      data-testid="dot-stage"
    >
      <style href="ce-dots" precedence="default">
        {CSS}
      </style>
      <canvas ref={canvas} className="ce-dots__canvas" aria-hidden />
      {dots.map((d) => (
        <button
          key={d.id}
          type="button"
          className="ce-dots__hit"
          data-dot={d.id}
          data-state={d.state}
          ref={(b) => {
            if (b) hits.current.set(d.id, b);
            else hits.current.delete(d.id);
          }}
          aria-label={dotLabel({
            type: d.type,
            name: d.name,
            state: d.state,
            role: d.roleLabel,
            lead: d.lead,
            waitReason: d.waitReason,
          })}
          onPointerEnter={() => swarm.setHover(d.id, true)}
          onPointerLeave={() => swarm.setHover(d.id, false)}
          onFocus={() => swarm.setHover(d.id, true)}
          onBlur={() => swarm.setHover(d.id, false)}
          onClick={() => {
            swarm.poke(d.id);
            kick.current();
            onActivate?.(d.id);
          }}
        >
          <span className="ce-dots__tag" aria-hidden>
            {d.name}
            <small>
              {d.roleLabel?.trim() || dotLookOf(d.type).label}
              {d.lead ? " · lead" : ""}
            </small>
          </span>
        </button>
      ))}
    </div>
  );
});
