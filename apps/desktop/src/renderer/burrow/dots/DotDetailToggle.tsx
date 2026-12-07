import { useId } from "react";
import { DOT_DETAILS, type DotDetail, setDotDetail, useDotDetail } from "./dot-detail";

const LABELS: Record<DotDetail, string> = { dust: "Dust", grain: "Grain", beads: "Beads" };

/** Dots: Dust / Grain / Beads, the same segmented radios as the theme and motion controls. */
export function DotDetailToggle() {
  const detail = useDotDetail();
  const hintId = useId();
  return (
    <>
      <fieldset
        data-testid="dot-detail-toggle"
        aria-describedby={hintId}
        className="m-0 inline-flex gap-px rounded-md border border-line bg-line p-px"
      >
        <legend className="sr-only">Dots</legend>
        {DOT_DETAILS.map((d) => (
          <label key={d} className="relative cursor-pointer">
            <input
              type="radio"
              name="dot-detail"
              value={d}
              checked={d === detail}
              onChange={() => setDotDetail(d)}
              data-testid={`dot-detail-${d}`}
              className="peer sr-only"
            />
            <span className="flex min-h-7 min-w-14 items-center justify-center bg-surface px-2.5 text-ui-sm font-medium text-muted transition-[transform,background-color,color] duration-120 ease-out-strong peer-checked:bg-accent-wash peer-checked:text-accent dark:peer-checked:bg-accent-fill dark:peer-checked:text-on-accent dark:peer-checked:shadow-[inset_0_0_0_1.5px_var(--ce-accent)] peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-focus peer-active:scale-[.97] hover:text-text in-[label:first-child]:rounded-l-[8px] in-[label:last-child]:rounded-r-[8px]">
              {LABELS[d]}
            </span>
          </label>
        ))}
      </fieldset>
      <p id={hintId} className="m-0 mt-2.5 text-ui-sm text-muted">
        Dust is the finest; Beads are fewer, larger particles.
      </p>
    </>
  );
}
