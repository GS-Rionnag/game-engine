import { useState } from "react";
import { ToastProvider } from "./components/Toast";
import { SettingsPopover } from "./screens/SettingsPopover";
import { Studio } from "./screens/Studio";
import { WorldExplorer } from "./screens/WorldExplorer";

type Screen = "studio" | "world";
const SCREENS: { id: Screen; label: string }[] = [
  { id: "studio", label: "Studio" },
  { id: "world", label: "World" },
];

export function App() {
  const [screen, setScreen] = useState<Screen>("studio");
  return (
    <ToastProvider>
      <div className="flex min-h-screen flex-col bg-canvas text-text">
        <header className="sticky top-0 z-30 flex h-[52px] shrink-0 items-center justify-between gap-4 border-b border-line-soft bg-surface px-6">
          <div className="flex items-baseline gap-3">
            <span className="font-text text-[17px] font-medium tracking-[-0.005em] text-text">

            </span>
            <span className="text-ui-sm text-muted">Character Engine</span>
          </div>
          <nav className="flex h-full gap-1" aria-label="Screens">
            {SCREENS.map((s) => (
              <button
                key={s.id}
                type="button"
                data-testid={`nav-${s.id}`}
                aria-current={screen === s.id ? "page" : undefined}
                onClick={() => setScreen(s.id)}
                className={`relative px-3.5 text-ui font-medium transition-colors duration-120 ease-out-strong after:absolute after:inset-x-3 after:bottom-[-1px] after:h-0.5 after:rounded-full after:transition-opacity after:duration-120 after:content-[''] ${
                  screen === s.id
                    ? "text-text after:bg-thread after:opacity-100"
                    : "text-muted after:opacity-0 hover:text-text"
                }`}
              >
                {s.label}
              </button>
            ))}
          </nav>
          <SettingsPopover />
        </header>
        {/* Studio stays mounted so an in-progress build survives a tab switch. */}
        <div hidden={screen !== "studio"} className="flex-1">
          <Studio />
        </div>
        {screen === "world" && <WorldExplorer />}
      </div>
    </ToastProvider>
  );
}
