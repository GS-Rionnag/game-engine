import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useMotionReduced } from "../../components/Toast/use-motion-reduced";
import type { BuildState } from "../../lib/build-state";
import type { BookSource } from "./book-source";
import { LiveBuild } from "./LiveBuild";

/** After the board settles, wait this long before revealing the game (unless the user presses Play). */
const AUTO_PLAY_MS = 1200;
const EASE_IN_OUT_STRONG = "cubic-bezier(0.77, 0, 0.175, 1)";
const EASE_OUT_STRONG = "cubic-bezier(0.23, 1, 0.32, 1)";
const EASE_DRAWER = "cubic-bezier(0.32, 0.72, 0, 1)";

interface BuildRevealProps {
  build: BuildState;
  book: BookSource;
  /**
   * The play view, rendered by the parent underneath this overlay at opacity 0 from the start, so the player frame
   * preloads behind the board and is not remounted when the overlay goes.
   */
  playRef: RefObject<HTMLElement | null>;
  onDone: () => void;
}

const fade = (el: Element | null, keyframes: Keyframe[], options: KeyframeAnimationOptions) =>
  el ? el.animate(keyframes, { fill: "forwards", ...options }).finished : Promise.resolve();

/**
 * Build → play (DESIGN.md 4.1): the book pane slides out left while the crew and bar fade up, the board pane FLIPs
 * onto the player's rect (700 ms), and the preloaded player cross-fades in over the last 40 %. Reduced motion: one
 * 200 ms cross-fade.
 */
export function BuildReveal({ build, book, playRef, onDone }: BuildRevealProps) {
  const reduced = useMotionReduced();
  const liveRef = useRef<HTMLDivElement>(null);
  const [settled, setSettled] = useState(false);
  const started = useRef(false);

  const reveal = useCallback(async () => {
    if (started.current) return;
    started.current = true;
    const live = liveRef.current;
    const play = playRef.current;
    if (!live || !play) return onDone();
    live.style.background = "transparent";
    live.style.pointerEvents = "none";
    if (reduced) {
      await Promise.all([
        fade(live, [{ opacity: 1 }, { opacity: 0 }], { duration: 200, easing: "ease" }),
        fade(play, [{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: "ease" }),
      ]);
      return onDone();
    }
    const board = live.querySelector('[data-lb="board"]');
    const target = play.querySelector('[data-testid="player-wrapper"]') ?? play;
    const from = board?.getBoundingClientRect();
    const to = target.getBoundingClientRect();
    const flip =
      from && from.width > 0
        ? (() => {
            const s = Math.min(to.width / from.width, to.height / from.height);
            const dx = to.left + (to.width - from.width * s) / 2 - from.left;
            const dy = to.top + (to.height - from.height * s) / 2 - from.top;
            return `translate(${dx}px, ${dy}px) scale(${s})`;
          })()
        : "none";
    if (board instanceof HTMLElement) board.style.transformOrigin = "0 0";
    await Promise.all([
      fade(
        live.querySelector('[data-lb="book"]'),
        [
          { transform: "none", opacity: 1 },
          { transform: "translateX(-24px)", opacity: 0 },
        ],
        {
          duration: 320,
          easing: EASE_DRAWER,
        },
      ),
      fade(
        live.querySelector('[data-lb="crew"]'),
        [
          { transform: "none", opacity: 1 },
          { transform: "translateY(-6px)", opacity: 0 },
        ],
        {
          duration: 150,
          easing: EASE_OUT_STRONG,
        },
      ),
      fade(live.querySelector('[data-lb="bar"]'), [{ opacity: 1 }, { opacity: 0 }], {
        duration: 150,
        easing: EASE_OUT_STRONG,
      }),
      // Threads let go first (exit): their ends sit on panes that are about to move.
      fade(live.querySelector("[data-thread-overlay]"), [{ opacity: 1 }, { opacity: 0 }], {
        duration: 150,
        easing: EASE_OUT_STRONG,
      }),
      fade(
        board,
        [
          { transform: "none", opacity: 1, offset: 0 },
          { opacity: 1, offset: 0.6 },
          { transform: flip, opacity: 0, offset: 1 },
        ],
        {
          duration: 700,
          easing: EASE_IN_OUT_STRONG,
        },
      ),
      fade(play, [{ opacity: 0 }, { opacity: 1 }], { duration: 280, delay: 420, easing: "ease" }),
    ]);
    onDone();
  }, [onDone, reduced, playRef]);

  // The Live Build fits the window like the building screen did: the play view preloading underneath is taller, and
  // must not give the page a scrollbar (or let the threads run off the bottom) while the board settles.
  useLayoutEffect(() => {
    const root = document.documentElement;
    const prev = root.style.overflow;
    root.style.overflow = "hidden";
    window.scrollTo(0, 0);
    return () => {
      root.style.overflow = prev;
    };
  }, []);

  useEffect(() => {
    if (!settled) return;
    const t = setTimeout(() => void reveal(), AUTO_PLAY_MS);
    return () => clearTimeout(t);
  }, [settled, reveal]);

  return (
    <div className="absolute inset-x-0 top-0 z-20 h-[calc(100vh-52px)]">
      <LiveBuild
        build={build}
        book={book}
        rootRef={liveRef}
        onPlay={() => void reveal()}
        onSettled={setSettled}
      />
    </div>
  );
}
