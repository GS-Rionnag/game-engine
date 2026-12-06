import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useMotionReduced } from "../../theme/use-motion-reduced";
import {
  advance,
  BASE_CPS,
  initialReveal,
  isCaughtUp,
  type RevealState,
  settledTarget,
} from "./type-on";

export interface TypeOnProps {
  /** The text to reveal. May grow (a live stream), be replaced (reconciliation, a retry) or stay put. */
  text: string;
  /** True while `text` is a live, unvalidated stream: keeps the caret up even between chunks. */
  provisional?: boolean;
  /** Show the caret while typing or provisional. Default true. */
  caret?: boolean;
  /** Base typing speed in characters per second (it rises on its own when a stream outruns it). Default 45. */
  cps?: number;
  /** Fires each time the display catches up with the current `text`. */
  onCaughtUp?: () => void;
  className?: string;
}

const BLINK_KEYFRAMES: Keyframe[] = [
  { opacity: 1, offset: 0 },
  { opacity: 1, offset: 0.55 },
  { opacity: 0, offset: 0.55 },
  { opacity: 0, offset: 1 },
];

/**
 * Typed-on text (Burrow design 4.7, 6). The reveal logic is the pure `type-on.ts`; this is the thin shell:
 * - One rAF loop per instance, running only while there is something left to type.
 * - The visible text is written straight to a single text node (`data`), once per frame at most: no React render
 *   per frame, no layout reads, nothing but a text write for the browser to lay out.
 * - Screen readers get the full current text in a visually hidden node inside a polite live region that is
 *   `aria-busy` while provisional, so a stream is announced once when it settles, never letter by letter.
 * - Reduced motion (DESIGN.md 4.3): the text appears instantly and the caret holds still.
 */
export function TypeOn({
  text,
  provisional = false,
  caret = true,
  cps = BASE_CPS,
  onCaughtUp,
  className = "",
}: TypeOnProps) {
  const reduced = useMotionReduced();
  const hostRef = useRef<HTMLSpanElement>(null);
  const caretRef = useRef<HTMLSpanElement>(null);
  const nodeRef = useRef<Text | null>(null);
  const stateRef = useRef<RevealState>(initialReveal(cps));
  const targetRef = useRef(text);
  const frameRef = useRef(0);
  const lastTimeRef = useRef<number | null>(null);
  const cpsRef = useRef(cps);
  const caughtUpRef = useRef(onCaughtUp);
  const [typing, setTyping] = useState(() => text.length > 0 && !reduced);

  cpsRef.current = cps;
  caughtUpRef.current = onCaughtUp;

  // Reconcile synchronously (before paint) when `text` changes, then start the loop if there is more to type.
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    if (!nodeRef.current) {
      nodeRef.current = document.createTextNode("");
      host.appendChild(nodeRef.current);
    }
    const node = nodeRef.current;
    targetRef.current = text;

    const stop = () => {
      if (frameRef.current) cancelAnimationFrame(frameRef.current);
      frameRef.current = 0;
      lastTimeRef.current = null;
    };

    const tick = (now: number) => {
      const last = lastTimeRef.current ?? now - 1000 / 60;
      lastTimeRef.current = now;
      const prev = stateRef.current;
      const next = advance(prev, targetRef.current, now - last, { cps: cpsRef.current });
      stateRef.current = next;
      if (next.shown !== prev.shown) node.data = next.shown;
      if (isCaughtUp(next, targetRef.current)) {
        frameRef.current = 0;
        lastTimeRef.current = null;
        setTyping(false);
        caughtUpRef.current?.();
        return;
      }
      frameRef.current = requestAnimationFrame(tick);
    };

    if (reduced) {
      stop();
      const shown = settledTarget(text);
      stateRef.current = { shown, credit: 0, rate: cpsRef.current };
      if (node.data !== shown) node.data = shown;
      setTyping(false);
      return;
    }

    // dt = 0: drops to the common prefix at once (no flash, no re-type) and reveals nothing else yet.
    const reconciled = advance(stateRef.current, text, 0, { cps: cpsRef.current });
    stateRef.current = reconciled;
    if (node.data !== reconciled.shown) node.data = reconciled.shown;

    if (isCaughtUp(reconciled, text)) {
      setTyping(false);
    } else {
      setTyping(true);
      // A loop already in flight keeps its place (it reads `targetRef`), so a stream's 50 ms chunks never reset it.
      if (!frameRef.current) frameRef.current = requestAnimationFrame(tick);
    }
  }, [text, reduced]);

  useEffect(
    () => () => {
      if (frameRef.current) cancelAnimationFrame(frameRef.current);
      frameRef.current = 0;
      lastTimeRef.current = null;
    },
    [],
  );

  const showCaret = caret && (provisional || typing);

  // The blink: a compositor-only opacity loop, off the main thread; absent under reduced motion.
  useEffect(() => {
    const el = caretRef.current;
    if (!el || !showCaret || reduced || typeof el.animate !== "function") return;
    const blink = el.animate(BLINK_KEYFRAMES, {
      duration: 1100,
      iterations: Number.POSITIVE_INFINITY,
    });
    return () => blink.cancel();
  }, [showCaret, reduced]);

  return (
    <span
      className={className}
      aria-live="polite"
      aria-busy={provisional}
      data-testid="type-on"
      data-state={typing ? "typing" : "idle"}
      data-provisional={provisional}
    >
      <span ref={hostRef} aria-hidden data-testid="type-on-text" />
      {caret ? (
        <span
          ref={caretRef}
          aria-hidden
          data-testid="type-on-caret"
          data-visible={showCaret}
          className="ml-px inline-block h-[1.05em] w-[2px] translate-y-[0.14em] bg-current opacity-0 data-[visible=true]:opacity-100"
        />
      ) : null}
      <span className="sr-only">{text}</span>
    </span>
  );
}
