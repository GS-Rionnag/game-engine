import { useTheme } from "./ThemeProvider";
import { MOTION_PREFS, type MotionPref } from "./themes";

const LABELS: Record<MotionPref, string> = { system: "System", full: "Full", reduced: "Reduced" };

/** Motion: System / Full / Reduced, same segmented radios as the theme control. */
export function MotionToggle() {
  const { motion, setMotion, osReducedMotion } = useTheme();
  const hintId = "motion-hint";
  return (
    <>
      <fieldset
        data-testid="motion-toggle"
        aria-describedby={hintId}
        className="m-0 inline-flex gap-px rounded-md border border-line bg-line p-px"
      >
        <legend className="sr-only">Motion</legend>
        {MOTION_PREFS.map((m) => (
          <label key={m} className="relative cursor-pointer">
            <input
              type="radio"
              name="motion"
              value={m}
              checked={m === motion}
              onChange={() => setMotion(m)}
              data-testid={`motion-${m}`}
              className="peer sr-only"
            />
            <span className="flex min-h-7 min-w-14 items-center justify-center bg-surface px-2.5 text-ui-sm font-medium text-muted transition-[transform,background-color,color] duration-120 ease-out-strong peer-checked:bg-accent-wash peer-checked:text-accent dark:peer-checked:bg-accent-fill dark:peer-checked:text-on-accent dark:peer-checked:shadow-[inset_0_0_0_1.5px_var(--ce-accent)] peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-focus peer-active:scale-[.97] hover:text-text in-[label:first-child]:rounded-l-[8px] in-[label:last-child]:rounded-r-[8px]">
              {LABELS[m]}
            </span>
          </label>
        ))}
      </fieldset>
      <p id={hintId} className="m-0 mt-2.5 text-ui-sm text-muted">
        System follows your OS setting — yours is currently {osReducedMotion ? "Reduced" : "Full"}.
      </p>
    </>
  );
}
