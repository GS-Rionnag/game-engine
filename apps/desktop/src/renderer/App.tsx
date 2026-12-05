import { useState } from "react";
import { Studio } from "./screens/Studio";
import { WorldExplorer } from "./screens/WorldExplorer";
import { ThemeToggle } from "./theme/ThemeToggle";

type Screen = "studio" | "world";
const SCREENS: { id: Screen; label: string }[] = [
  { id: "studio", label: "Studio" },
  { id: "world", label: "World" },
];

export function App() {
  const [screen, setScreen] = useState<Screen>("studio");
  return (
    <div className="text-text">
      <header className="flex items-end justify-between gap-4 border-b border-line-soft bg-surface px-6 pt-3">
        <nav className="flex gap-1" aria-label="Screens">
          {SCREENS.map((s) => (
            <button
              key={s.id}
              type="button"
              data-testid={`nav-${s.id}`}
              aria-current={screen === s.id ? "page" : undefined}
              onClick={() => setScreen(s.id)}
              className={`rounded-t px-3 py-1.5 text-sm ${
                screen === s.id
                  ? "border border-b-surface border-line-soft bg-surface font-semibold text-text"
                  : "text-muted hover:text-text"
              }`}
            >
              {s.label}
            </button>
          ))}
        </nav>
        <div className="pb-2">
          <ThemeToggle />
        </div>
      </header>
      {/* Studio stays mounted so an in-progress build survives a tab switch. */}
      <div hidden={screen !== "studio"}>
        <Studio />
      </div>
      {screen === "world" && <WorldExplorer />}
    </div>
  );
}
