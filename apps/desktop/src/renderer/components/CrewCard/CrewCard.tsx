import { AnimatePresence, motion } from "motion/react";
import { type Ref, useEffect, useRef } from "react";
import { CueLight } from "../CueLight";
import { StageProgress, type StageProgressTone } from "../StageProgress";
import { useMotionReduced } from "../Toast/use-motion-reduced";
import { badgeFor, type CrewRole, type CrewState, crewAriaLabel, cueFor } from "./crew-card";
import { PlayingCard } from "./PlayingCard";

interface CrewProgress {
  done?: number;
  total?: number;
  /** What is counted: "files", "checks". */
  unit?: string;
}

export interface CrewCardProps {
  role: CrewRole;
  state: CrewState;
  /** Plain words about what the bot is doing, or the summary once done. Serif, two lines at most. */
  status: string;
  /** Derived next-up stage (see `deriveStandby`): amber cue, badge "Next up". Only meaningful while waiting. */
  standby?: boolean;
  /** Determinate once done/total is known; omit for no progress line. */
  progress?: CrewProgress | null;
  ref?: Ref<HTMLDivElement>;
  className?: string;
}

const BADGE: Record<CrewState, string> = {
  waiting: "bg-line-soft text-muted",
  working: "bg-accent-fill text-on-accent",
  repairing: "bg-warning/12 text-warning",
  done: "bg-transparent px-0 text-muted",
  failed: "bg-danger/10 text-danger",
};

const TONE: Partial<Record<CrewState, StageProgressTone>> = {
  working: "go",
  repairing: "repair",
  done: "done",
};

/** The status cross-fades with a 2 px blur over 200 ms (DESIGN.md 4.1); reduced motion drops the blur. */
function StatusLine({ text, live, reduced }: { text: string; live: boolean; reduced: boolean }) {
  const hidden = reduced ? { opacity: 0 } : { opacity: 0, filter: "blur(2px)" };
  const shown = reduced ? { opacity: 1 } : { opacity: 1, filter: "blur(0px)" };
  return (
    <div
      className={`mt-[5px] grid font-text text-[14px] leading-[1.3] text-pretty transition-colors duration-180 ${
        live ? "text-text" : "text-muted"
      }`}
    >
      <AnimatePresence initial={false}>
        <motion.span
          key={text}
          data-testid="crew-status"
          className="col-start-1 row-start-1 line-clamp-2"
          initial={hidden}
          animate={shown}
          exit={hidden}
          transition={{ duration: 0.2, ease: "easeOut" }}
        >
          {text}
        </motion.span>
      </AnimatePresence>
    </div>
  );
}

/**
 * A crew member as the world casts it (DESIGN.md 1.2, 5). In Quillbarrow a playing card: face down while waiting,
 * turned over when the pipeline calls it, lifted while it works. The cue light and the badge say the state in light
 * and in words; the status line says what it is doing in plain words.
 */
export function CrewCard({
  role,
  state,
  status,
  standby = false,
  progress,
  ref,
  className = "",
}: CrewCardProps) {
  const reduced = useMotionReduced();
  const previous = useRef(state);
  const justFlipped = previous.current === "waiting" && state !== "waiting";
  useEffect(() => {
    previous.current = state;
  }, [state]);

  const cue = cueFor(state, standby);
  const badge = badgeFor(state, standby);
  const live = state === "working" || state === "repairing";
  const faceUp = state !== "waiting";
  const tone = TONE[state];
  const showProgress = progress != null && tone !== undefined;

  let label = crewAriaLabel(role.name, badge, status);
  if (showProgress && progress.done !== undefined && progress.total !== undefined) {
    label += `. ${progress.done} of ${progress.total}${progress.unit ? ` ${progress.unit}` : ""}`;
  }

  return (
    // biome-ignore lint/a11y/useSemanticElements: a labelled status group, not a form fieldset
    <div
      ref={ref}
      role="group"
      // biome-ignore lint/a11y/noNoninteractiveTabindex: each crew card is a Tab stop that announces its state (DESIGN.md 8)
      tabIndex={0}
      aria-label={label}
      data-crew-card
      data-state={state}
      data-cue={cue}
      className={`grid grid-cols-[52px_minmax(0,1fr)] items-start gap-3 rounded-md pt-2.5 pr-0 pb-1 pl-1 ${className}`}
    >
      <div
        className={`transition-opacity duration-240 ease-out-strong ${state === "waiting" ? "opacity-62" : "opacity-100"}`}
      >
        <PlayingCard
          role={role}
          faceUp={faceUp}
          lifted={live && !reduced}
          justFlipped={justFlipped}
        />
      </div>
      <div aria-hidden className="min-w-0">
        <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1">
          <CueLight state={cue} decorative />
          <span
            className={`text-ui leading-tight font-semibold ${state === "waiting" ? "text-muted" : "text-text"}`}
          >
            {role.name}
          </span>
          <span
            data-testid="crew-badge"
            className={`rounded-[5px] px-1.5 py-[3px] text-[11.5px] leading-none font-medium ${BADGE[state]}`}
          >
            {badge}
          </span>
        </div>
        <StatusLine text={status} live={live} reduced={reduced} />
        {showProgress ? (
          <StageProgress
            className="mt-2"
            label={`${role.name} progress`}
            done={progress.done}
            total={progress.total}
            unit={progress.unit}
            tone={tone}
          />
        ) : null}
      </div>
    </div>
  );
}
