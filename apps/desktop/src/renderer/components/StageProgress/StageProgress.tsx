import { INDETERMINATE_FRACTION, progressFraction, progressText } from "./progress";

export type StageProgressTone = "go" | "repair" | "done";

export interface StageProgressProps {
  /** Items finished, from `stage.progress.done`. Omit (with `total`) for the indeterminate state. */
  done?: number;
  /** Items in the stage, from `stage.progress.total`. */
  total?: number;
  /** What is being counted, for the accessible value and the count: "checks", "files". */
  unit?: string;
  /** Accessible name, e.g. "Checks progress". */
  label: string;
  /** go = working (accent), repair = fixing (warning), done = finished (clear). */
  tone?: StageProgressTone;
  /** Show the tabular "3/7" count next to the line. On by default once determinate. */
  showCount?: boolean;
  className?: string;
}

const FILL: Record<StageProgressTone, string> = {
  go: "bg-accent",
  repair: "bg-warning",
  done: "bg-cue-clear",
};

/**
 * Compact stage progress (DESIGN.md 5): a 1 px line under a crew card's status. Indeterminate is a static 30 %
 * segment (no shimmer, no loop) until `stage.progress` brings done/total. The fill moves by `scaleX` only, over `ui`.
 */
export function StageProgress({
  done,
  total,
  unit,
  label,
  tone = "go",
  showCount = true,
  className = "",
}: StageProgressProps) {
  const fraction = progressFraction(done, total);
  const determinate = fraction !== null;
  const scale = fraction ?? INDETERMINATE_FRACTION;
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={determinate ? 0 : undefined}
      aria-valuemax={determinate ? total : undefined}
      aria-valuenow={determinate ? done : undefined}
      aria-valuetext={progressText(done, total, unit)}
      data-state={determinate ? "determinate" : "indeterminate"}
      data-tone={tone}
      className={`flex items-center gap-2 ${className}`}
    >
      <span className="relative h-px min-w-0 flex-1 overflow-hidden rounded-full bg-line">
        <span
          aria-hidden
          data-testid="stage-progress-fill"
          className={`absolute inset-0 origin-left rounded-full transition-transform duration-240 ease-out-strong motion-reduce:transition-none ${FILL[tone]}`}
          style={{ transform: `scaleX(${scale})` }}
        />
      </span>
      {determinate && showCount ? (
        <span aria-hidden className="text-micro font-medium text-muted tabular-nums">
          {done}/{total}
        </span>
      ) : null}
    </div>
  );
}
