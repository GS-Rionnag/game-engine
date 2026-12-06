/* The crowd status strip: a slim line under the Director pill, "waiting on you 1 · working 4 · queued 3 (quota) ·
   napping 5", needs-you first. Each count is a button that highlights those bots. The needs-you segment is the only
   amber in the strip (shared tokens from needs-you.ts). Prop-driven; the window title mirrors the needs-you count. */
import { AnimatePresence, motion } from "motion/react";
import { useMemo } from "react";
import { useMotionReduced } from "../../theme/use-motion-reduced";
import {
  buildStrip,
  type CrowdMember,
  needsYouCount,
  type StripSegment,
  type StripState,
} from "./crowd-strip-model";
import { NEEDS_YOU, NeedsYouDot, NeedsYouStyles, useNeedsYouTitle } from "./needs-you";

export interface CrowdStripProps {
  members: readonly CrowdMember[];
  /** The group whose bots are highlighted right now. Clicking it again clears it. */
  highlighted?: StripState | null;
  /** A count was clicked: highlight these bots. `null` clears the highlight. */
  onHighlight?: (state: StripState | null) => void;
  /** Mirror "N waiting on you" into the window title (restored when it drops to zero). On by default: one strip per window. */
  mirrorTitle?: boolean;
  className?: string;
}

/** A small non-amber mark per group. Never colour alone: every segment also carries its words. */
function Mark({ state }: { state: StripState }) {
  if (state === "needs-you") return <NeedsYouDot />;
  const base = "inline-block size-2 shrink-0 rounded-full";
  if (state === "working") return <span aria-hidden className={`${base} bg-cue-go`} />;
  if (state === "queued") return <span aria-hidden className={`${base} border border-muted`} />;
  return <span aria-hidden className="inline-block h-0.5 w-2 shrink-0 rounded-full bg-faint" />;
}

function Segment({
  segment,
  pressed,
  onClick,
}: {
  segment: StripSegment;
  pressed: boolean;
  onClick: () => void;
}) {
  const reduced = useMotionReduced();
  const amber = segment.state === "needs-you";
  const tone = amber
    ? "bg-[var(--needs-you-wash)] font-medium text-[var(--needs-you-text)] hover:border-[var(--needs-you)] aria-pressed:border-[var(--needs-you)]"
    : "text-muted hover:bg-line-soft hover:text-text aria-pressed:border-accent aria-pressed:bg-accent-wash aria-pressed:text-text";
  return (
    <button
      type="button"
      aria-pressed={pressed}
      aria-label={segment.description}
      onClick={onClick}
      className={`inline-flex min-h-7 cursor-pointer items-center gap-1.5 rounded-sm border border-transparent px-2 text-ui-sm transition-[transform,background-color,border-color,color] duration-120 ease-out-strong active:scale-[.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus ${tone}`}
    >
      <Mark state={segment.state} />
      <span>{segment.label}</span>
      {/* The count re-enters on every change (no exit), so a tick never delays the next one. */}
      <motion.span
        key={segment.count}
        initial={{ opacity: 0, y: reduced ? 0 : 4 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.16, ease: [0.23, 1, 0.32, 1] }}
        className="font-medium tabular-nums text-text"
        style={amber ? { color: NEEDS_YOU.text } : undefined}
      >
        {segment.count}
      </motion.span>
      {segment.reason ? <span>({segment.reason})</span> : null}
    </button>
  );
}

export function CrowdStrip({
  members,
  highlighted = null,
  onHighlight,
  mirrorTitle = true,
  className = "",
}: CrowdStripProps) {
  const reduced = useMotionReduced();
  const segments = useMemo(() => buildStrip(members), [members]);
  const waiting = useMemo(() => (mirrorTitle ? needsYouCount(members) : 0), [members, mirrorTitle]);
  useNeedsYouTitle(waiting);
  if (segments.length === 0) return null;

  return (
    <nav aria-label="Crowd status" className={`font-ui ${className}`}>
      <NeedsYouStyles />
      <ul className="relative m-0 flex list-none flex-wrap items-center gap-y-1 p-0">
        <AnimatePresence initial={false} mode="popLayout">
          {segments.map((s) => (
            <motion.li
              key={s.state}
              layout={reduced ? false : "position"}
              initial={{ opacity: 0, y: reduced ? 0 : -4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, transition: { duration: 0.15 } }}
              transition={{ duration: 0.24, ease: [0.23, 1, 0.32, 1] }}
              className="flex items-center [&:not(:first-child)]:before:mx-1 [&:not(:first-child)]:before:text-faint [&:not(:first-child)]:before:content-['·']"
            >
              <Segment
                segment={s}
                pressed={highlighted === s.state}
                onClick={() => onHighlight?.(highlighted === s.state ? null : s.state)}
              />
            </motion.li>
          ))}
        </AnimatePresence>
      </ul>
    </nav>
  );
}
