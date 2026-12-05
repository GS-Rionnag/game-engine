export type CueState = "off" | "standby" | "go" | "clear" | "error";

const LABELS: Record<CueState, string> = {
  off: "Waiting",
  standby: "Next up",
  go: "Working",
  clear: "Done",
  error: "Stopped",
};

export interface CueLightProps {
  state: CueState;
  /** Accessible name. Defaults to the state's plain-words label. Ignored when `decorative`. */
  label?: string;
  /** Hide from assistive tech when the state is already stated in adjacent text (DESIGN.md 5: always paired). */
  decorative?: boolean;
  className?: string;
}

/**
 * The cue light (DESIGN.md 1, 4.1, 5): a 9 px dot. Off = waiting, standby = next up, go = working, clear = done
 * (grey with a tick), error = stopped. Colour snaps; the halo ramps over `quick`. It never loops or pulses.
 * The halo is a separate layer so only opacity animates.
 */
export function CueLight({ state, label, decorative = false, className = "" }: CueLightProps) {
  const a11y = decorative
    ? ({ "aria-hidden": true } as const)
    : ({ role: "img", "aria-label": label ?? LABELS[state] } as const);
  return (
    <span
      {...a11y}
      data-state={state}
      data-testid="cue-light"
      className={`group/cue relative inline-block size-[9px] shrink-0 rounded-full bg-cue-off text-cue-off transition-colors duration-150 ease-out-strong data-[state=clear]:bg-cue-clear data-[state=clear]:text-cue-clear data-[state=error]:bg-danger data-[state=error]:text-danger data-[state=go]:bg-cue-go data-[state=go]:text-cue-go data-[state=standby]:bg-cue-standby data-[state=standby]:text-cue-standby ${className}`}
    >
      {/* ring: a soft 3 px halo for the live states */}
      <span
        aria-hidden
        className="pointer-events-none absolute -inset-[3px] rounded-full bg-current opacity-0 transition-opacity duration-180 ease-out-strong group-data-[state=error]/cue:opacity-20 group-data-[state=go]/cue:opacity-20 group-data-[state=standby]/cue:opacity-20"
      />
      {/* glow: go only (DESIGN.md 4.1: "glow ramps over quick") */}
      <span
        aria-hidden
        className="pointer-events-none absolute -inset-[5px] rounded-full bg-current opacity-0 blur-[4px] transition-opacity duration-180 ease-out-strong group-data-[state=go]/cue:opacity-55"
      />
      {/* tick: draws over `quick` when the stage is clear */}
      <svg
        aria-hidden
        viewBox="0 0 9 9"
        className="absolute inset-0 size-full overflow-visible fill-none stroke-surface-raised"
      >
        <path
          d="M2.3 4.7 3.9 6.2 6.8 2.8"
          pathLength={1}
          strokeWidth={1.3}
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeDasharray={1}
          className="transition-[stroke-dashoffset] duration-180 ease-out-strong [stroke-dashoffset:1] group-data-[state=clear]/cue:[stroke-dashoffset:0]"
        />
      </svg>
    </span>
  );
}
