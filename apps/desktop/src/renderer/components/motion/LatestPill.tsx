import { AnimatePresence, motion } from "motion/react";
import { useMotionReduced } from "../../theme/use-motion-reduced";

export interface LatestPillProps {
  /** Show the pill: the reader has scrolled away from the newest content. */
  visible: boolean;
  onClick: () => void;
  /** Extra classes for the positioning layer (default: centred, 12 px above the bottom edge of the nearest positioned ancestor). */
  className?: string;
}

const EASE = [0.23, 1, 0.32, 1] as const; // ease-out-strong

/**
 * The "↓ latest" pill (Burrow design 6). Pair it with `useSpringAutoScroll`: place it inside a `relative` wrapper
 * around the scroll container. It slides up 6 px and fades in over `ui` (240 ms) and leaves faster (`exit`, 150 ms);
 * under reduced motion it only fades (200 ms, DESIGN.md 4.3). Only `transform` and `opacity` animate.
 */
export function LatestPill({
  visible,
  onClick,
  className = "inset-x-0 bottom-3",
}: LatestPillProps) {
  const reduced = useMotionReduced();
  const hidden = reduced ? { opacity: 0 } : { opacity: 0, y: 6 };
  const shown = reduced ? { opacity: 1 } : { opacity: 1, y: 0 };
  return (
    <AnimatePresence initial={false}>
      {visible ? (
        <motion.div
          key="latest-pill"
          initial={hidden}
          animate={shown}
          exit={{ ...hidden, transition: { duration: reduced ? 0.2 : 0.15, ease: EASE } }}
          transition={{ duration: reduced ? 0.2 : 0.24, ease: EASE }}
          className={`pointer-events-none absolute flex justify-center ${className}`}
        >
          <button
            type="button"
            onClick={onClick}
            aria-label="Jump to latest"
            data-testid="latest-pill"
            className="pointer-events-auto inline-flex h-7 select-none items-center gap-1.5 rounded-full border border-line bg-surface-raised px-3 text-ui-sm font-medium text-text shadow-2 transition-[transform,background-color,border-color] duration-120 ease-out-strong hover:border-faint hover:bg-surface focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus active:scale-[.97]"
          >
            <span aria-hidden className="text-accent">
              ↓
            </span>
            latest
          </button>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
