import { useState } from "react";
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
    <div className="text-neutral-900">
      <nav className="flex gap-1 border-b border-neutral-200 px-6 pt-3" aria-label="Screens">
        {SCREENS.map((s) => (
          <button
            key={s.id}
            type="button"
            data-testid={`nav-${s.id}`}
            aria-current={screen === s.id ? "page" : undefined}
            onClick={() => setScreen(s.id)}
            className={`rounded-t px-3 py-1.5 text-sm ${
              screen === s.id
                ? "border border-b-white border-neutral-200 bg-white font-semibold"
                : "text-neutral-500 hover:text-neutral-900"
            }`}
          >
            {s.label}
          </button>
        ))}
      </nav>
      {/* Studio stays mounted so an in-progress build survives a tab switch. */}
      <div hidden={screen !== "studio"}>
        <Studio />
      </div>
      {screen === "world" && <WorldExplorer />}
    </div>
  );
}
