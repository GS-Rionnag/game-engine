/* <DotStage>: the Burrow's Dots, drawn as particle swarms on one WebGL canvas.

   - The canvas never takes the pointer. Each Dot has an invisible <button> that follows its centre: hover, focus,
     click and the accessible name live there (keyboard and screen readers see buttons, not a canvas).
   - One rAF loop steps the swarm and draws it. It stops while the tab is hidden or the stage is off screen (scrolled
     away, a hidden ancestor) and starts again when seen. Under reduced motion it draws only after a change (Dots snap
     to their shapes; no drift, trail, blink or flight).
   - The theme comes from html[data-theme]; a switch recolours without rebuilding anything.
   - Positions: each Dot's `x`/`y`, or, when `positions` has its id, that point. The map is read every frame, so a crowd
     simulation can write into it without re-rendering anything (call `kick()` after a write under reduced motion,
     where nothing runs on its own).
   - Followers: `renderFollower` gives a Dot a DOM layer that moves with its drawn centre (work bubbles).
   - The host needs an explicit size from the caller (`style` or a class): it is `contain: strict`.
   - The WebGL context goes back to the browser only on a true unmount (the canvas left the document), never when the
     same canvas gets a new renderer (a look change, StrictMode's effect re-run). */
import {
  type CSSProperties,
  forwardRef,
  type ReactNode,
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

type Point = { x: number; y: number };

export interface DotStageHandle {
  /** A message: couriers fly from one Dot to another. */
  send(fromId: string, toId: string): void;
  /** The same reaction a click gives (used by stories and tests). */
  poke(id: string): void;
  /** Draw again soon (after `positions` changed under reduced motion; a running loop ignores it). */
  kick(): void;
  /** A Dot's centre as drawn now, in the host's px, or undefined. */
  centre(id: string): { x: number; y: number; r: number } | undefined;
  /** The box a Dot's drawing covers now (icon included, shadow and couriers not), or undefined. */
  extent(id: string): { x: number; y: number; w: number; h: number } | undefined;
}

export interface DotStageProps {
  dots: readonly StageDot[];
  /** Particle look. Default: the user's Dots setting (Settings > General; dust unless changed). */
  look?: SwarmStyle;
  onActivate?: (id: string) => void;
  /** A hatching Dot has assembled, a retiring one has scattered, or a done one has flown home into the Director
   *  (the caller then removes retired and done Dots). */
  onSettled?: (id: string) => void;
  /** Live positions by Dot id (read every frame); a Dot not in it stands at its own `x`/`y`. */
  positions?: ReadonlyMap<string, Point>;
  /** A DOM layer per Dot that follows its drawn centre (pointer-transparent). Null: none for that Dot. */
  renderFollower?: (dot: StageDot) => ReactNode;
  /** The host lets the pointer through (only the Dots' buttons take it), for a stage laid over other content. The
   *  Dots then follow the pointer over the parent element. */
  passThrough?: boolean;
  /** A picture, not a control: no buttons (nothing to focus or click) and the Dots are not announced. */
  decorative?: boolean;
  /** Draw once (and again only when something changes): no running loop, as under reduced motion. */
  still?: boolean;
  className?: string;
  style?: CSSProperties;
}

const CSS = `
.ce-dots{position:relative;overflow:hidden;contain:strict}
.ce-dots[data-pass]{pointer-events:none}
.ce-dots[data-pass] .ce-dots__hit{pointer-events:auto}
.ce-dots__canvas{position:absolute;inset:0;width:100%;height:100%;display:block;pointer-events:none}
.ce-dots__follow{position:absolute;left:0;top:0;width:0;height:0;pointer-events:none;will-change:transform}
.ce-dots__hit{appearance:none;position:absolute;left:0;top:0;margin:0;padding:0;border:0;background:none;border-radius:50%;cursor:pointer;will-change:transform;-webkit-tap-highlight-color:transparent}
.ce-dots__hit:focus-visible{outline:2px solid var(--ce-focus);outline-offset:3px}
.ce-dots__tag{position:absolute;left:50%;top:calc(100% + 8px);display:flex;flex-direction:column;align-items:center;white-space:nowrap;pointer-events:none;color:var(--ce-text);font:italic 500 12.5px/1.2 var(--font-text);opacity:0;transform:translate(-50%,3px);transition:opacity .18s cubic-bezier(.23,1,.32,1),transform .18s cubic-bezier(.23,1,.32,1)}
.ce-dots__tag small{font:400 11px/1.3 var(--font-ui);color:var(--ce-text-muted)}
.ce-dots__hit:is(:hover,:focus-visible) .ce-dots__tag{opacity:1;transform:translate(-50%,0)}
html[data-reduced-motion="true"] .ce-dots__tag{transition:none}
`;

/** How often the drawn boxes are published on the host (`data-boxes`). */
const BOXES_MS = 300;

const isDark = () => document.documentElement.dataset.theme === "dark";

export const DotStage = forwardRef<DotStageHandle, DotStageProps>(function DotStage(
  {
    dots,
    look: lookProp,
    onActivate,
    onSettled,
    positions,
    renderFollower,
    passThrough = false,
    decorative = false,
    still = false,
    className,
    style,
  },
  ref,
) {
  const reduced = useMotionReduced();
  const detail = useDotDetail();
  const look = lookProp ?? SWARM_STYLES[detail];
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const hits = useRef(new Map<string, HTMLButtonElement>());
  const follows = useRef(new Map<string, HTMLDivElement>());
  const swarmRef = useRef<Swarm | null>(null);
  const kick = useRef<() => void>(() => {});
  const latest = useRef({ dots, onSettled, positions });
  latest.current = { dots, onSettled, positions };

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
      kick: () => kick.current(),
      centre: (id) => swarm.centre(id),
      extent: (id) => swarm.extent(id),
    }),
    [swarm],
  );

  // Inputs → swarm (before paint, so a new Dot is placed before its first frame).
  useLayoutEffect(() => {
    swarm.reduced = reduced || still;
    const at = latest.current.positions;
    swarm.sync(
      at
        ? dots.map((d) => {
            const p = at.get(d.id);
            return p ? { ...d, x: p.x, y: p.y } : d;
          })
        : dots,
    );
    kick.current();
  }, [swarm, dots, reduced, still]);

  // Renderer, loop, resize, visibility, theme and pointer.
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
    let seen = true;
    let boxedAt = Number.NEGATIVE_INFINITY;

    const frame = (now: number) => {
      raf = 0;
      const dt = last === null ? 1000 / 60 : now - last;
      last = now;
      const at = latest.current.positions;
      if (at) for (const [id, p] of at) swarm.moveTo(id, p.x, p.y);
      swarm.step(dt);
      renderer.render(swarm);
      for (const d of latest.current.dots) {
        const c = swarm.centre(d.id);
        if (!c) continue;
        const btn = hits.current.get(d.id);
        if (btn) {
          const r = c.r * 1.15;
          const size = `${Math.round(2 * r)}px`;
          if (btn.style.width !== size) {
            btn.style.width = size;
            btn.style.height = size;
          }
          const t = `translate3d(${Math.round(c.x - r)}px, ${Math.round(c.y - r)}px, 0)`;
          if (btn.style.transform !== t) btn.style.transform = t;
        }
        const follow = follows.current.get(d.id);
        if (follow) {
          const t = `translate3d(${Math.round(c.x)}px, ${Math.round(c.y)}px, 0)`;
          if (follow.style.transform !== t) follow.style.transform = t;
        }
        if (d.state === "hatching" || d.state === "retiring" || d.state === "done") {
          const key = `${d.id}:${d.state}`;
          if (!settledSeen.has(key) && swarm.settled(d.id)) {
            settledSeen.add(key);
            latest.current.onSettled?.(d.id);
          }
        }
      }
      // A few times a second, the drawn boxes for layout checks (stories and tests read `data-boxes`).
      if (now - boxedAt > BOXES_MS || swarm.reduced) {
        boxedAt = now;
        const boxes: Record<string, number[]> = {};
        for (const d of latest.current.dots) {
          const b = swarm.extent(d.id);
          if (b) boxes[d.id] = [b.x, b.y, b.w, b.h].map(Math.round);
        }
        el.dataset.boxes = JSON.stringify(boxes);
      }
      if (!swarm.reduced && !document.hidden && seen) raf = requestAnimationFrame(frame);
    };
    const start = () => {
      if (raf !== 0 || document.hidden || !seen) return;
      last = null;
      raf = requestAnimationFrame(frame);
    };
    const stop = () => {
      cancelAnimationFrame(raf);
      raf = 0;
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

    // Off screen: stop drawing; back in view: start again.
    const io =
      typeof IntersectionObserver === "function"
        ? new IntersectionObserver((entries) => {
            const e = entries.at(-1);
            if (!e) return;
            seen = e.isIntersecting;
            if (seen) start();
            else stop();
          })
        : null;
    io?.observe(el);

    const themeObs = new MutationObserver(() => {
      swarm.setDark(isDark());
      start();
    });
    themeObs.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });

    // A pass-through host takes no pointer events itself: the Dots watch the pointer over its parent.
    const pointerEl = el.dataset.pass !== undefined ? (el.parentElement ?? el) : el;
    const move = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      swarm.setPointer(e.clientX - r.left, e.clientY - r.top, true);
      if (swarm.reduced) start();
    };
    const leave = () => swarm.setPointer(0, 0, false);
    pointerEl.addEventListener("pointermove", move);
    pointerEl.addEventListener("pointerleave", leave);
    const vis = () => {
      if (document.hidden) stop();
      else start();
    };
    document.addEventListener("visibilitychange", vis);
    start();
    return () => {
      kick.current = () => {};
      stop();
      ro.disconnect();
      io?.disconnect();
      themeObs.disconnect();
      pointerEl.removeEventListener("pointermove", move);
      pointerEl.removeEventListener("pointerleave", leave);
      document.removeEventListener("visibilitychange", vis);
      // Passive cleanups run after React removed the DOM: a canvas still in the document lives on.
      renderer.dispose(!cv.isConnected);
    };
  }, [swarm]);

  return (
    <div
      ref={host}
      className={className ? `ce-dots ${className}` : "ce-dots"}
      style={style}
      data-testid="dot-stage"
      data-pass={passThrough || undefined}
      aria-hidden={decorative || undefined}
    >
      <style href="ce-dots" precedence="default">
        {CSS}
      </style>
      <canvas ref={canvas} className="ce-dots__canvas" aria-hidden />
      {renderFollower
        ? dots.map((d) => {
            const content = renderFollower(d);
            return content == null ? null : (
              <div
                key={d.id}
                className="ce-dots__follow"
                data-follow={d.id}
                ref={(f) => {
                  if (f) follows.current.set(d.id, f);
                  else follows.current.delete(d.id);
                }}
              >
                {content}
              </div>
            );
          })
        : null}
      {(decorative ? [] : dots).map((d) => (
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
