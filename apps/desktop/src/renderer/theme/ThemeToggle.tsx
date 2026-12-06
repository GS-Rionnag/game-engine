import { useTheme } from "./ThemeProvider";
import { THEME_MODES, type ThemeMode } from "./themes";

const LABELS: Record<ThemeMode, string> = { system: "System", light: "Light", dark: "Dark" };

/** Segmented control on native radios (DESIGN.md 5): arrows move within the group, Tab leaves it. */
export function ThemeToggle() {
  const { mode, setMode } = useTheme();
  return (
    <fieldset
      data-testid="theme-toggle"
      className="m-0 inline-flex gap-px rounded-md border border-line bg-line p-px"
    >
      <legend className="sr-only">Appearance</legend>
      {THEME_MODES.map((m) => (
        <label key={m} className="relative cursor-pointer">
          <input
            type="radio"
            name="appearance"
            value={m}
            checked={m === mode}
            onChange={() => setMode(m)}
            data-testid={`theme-${m}`}
            className="peer sr-only"
          />
          <span className="flex min-h-7 min-w-14 items-center justify-center bg-surface px-2.5 text-ui-sm font-medium text-muted transition-[transform,background-color,color] duration-120 ease-out-strong peer-checked:bg-accent-wash peer-checked:text-accent dark:peer-checked:bg-accent-fill dark:peer-checked:text-on-accent dark:peer-checked:shadow-[inset_0_0_0_1.5px_var(--ce-accent)] peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-focus peer-active:scale-[.97] hover:text-text in-[label:first-child]:rounded-l-[8px] in-[label:last-child]:rounded-r-[8px]">
            {LABELS[m]}
          </span>
        </label>
      ))}
    </fieldset>
  );
}
