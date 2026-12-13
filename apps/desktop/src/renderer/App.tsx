import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Button } from "./components/Button";
import { ToastProvider } from "./components/Toast";
import { UsageMeter } from "./components/Usage/UsagePill";
import { Settings } from "./screens/Settings/Settings";
import {
  closeSettings,
  goTo,
  INITIAL_NAV,
  isMounted,
  type MainScreen,
  openSettings,
  type SettingsSection,
  toggleSettings,
} from "./screens/Settings/settings-nav";
import { Studio } from "./screens/Studio";
import { WorldExplorer } from "./screens/WorldExplorer";
import { useMotionReduced } from "./theme/use-motion-reduced";

const SCREENS: { id: MainScreen; label: string }[] = [
  { id: "studio", label: "Studio" },
  { id: "world", label: "World" },
];
const LABEL: Record<MainScreen, string> = { studio: "Studio", world: "World" };
const loadStatus = () => window.ce.getStatus();

function GearIcon() {
  return (
    <svg aria-hidden viewBox="0 0 16 16" className="size-4" fill="none">
      <circle cx="8" cy="8" r="2.2" stroke="currentColor" strokeWidth="1.4" />
      <path
        d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M12.6 3.4l-1.4 1.4M4.8 11.2l-1.4 1.4"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function App() {
  const [nav, setNav] = useState(INITIAL_NAV);
  const [section, setSection] = useState<SettingsSection>("general");
  const gear = useRef<HTMLButtonElement>(null);
  const screens = useRef(new Map<MainScreen, HTMLDivElement>());
  const reduced = useMotionReduced();
  const settingsId = useId();
  const settingsOpen = nav.screen === "settings";
  const openRef = useRef(settingsOpen);
  openRef.current = settingsOpen;

  // Closing Settings hands focus back to the gear (DOM focus only; never the OS window).
  const back = useCallback(() => {
    setNav(closeSettings);
    gear.current?.focus();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "," || !(e.ctrlKey || e.metaKey) || e.repeat) return;
      e.preventDefault();
      // Closing hands focus back to the gear, as Esc and Back do.
      if (openRef.current) gear.current?.focus();
      setNav(toggleSettings);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // The screen Settings returns to fades back in (exit token, 150 ms); instant under reduced motion.
  useLayoutEffect(() => {
    if (nav.from !== "settings" || nav.screen === "settings" || reduced) return;
    const el = screens.current.get(nav.screen);
    el?.animate([{ opacity: 0 }, { opacity: 1 }], {
      duration: 150,
      easing: "cubic-bezier(0.23,1,0.32,1)",
    });
  }, [nav, reduced]);

  const screenRef = (id: MainScreen) => (el: HTMLDivElement | null) => {
    if (el) screens.current.set(id, el);
    else screens.current.delete(id);
  };

  return (
    <ToastProvider>
      <div className="flex min-h-screen flex-col bg-canvas text-text">
        <header className="sticky top-0 z-30 flex h-[52px] shrink-0 items-center justify-between gap-4 border-b border-line-soft bg-surface px-6">
          <div className="flex items-baseline gap-3">
            <span className="font-text text-[17px] font-medium tracking-[-0.005em] text-text">
              Quillbarrow
            </span>
            <span className="text-ui-sm text-muted">Character Engine</span>
          </div>
          <nav className="flex h-full gap-1" aria-label="Screens">
            {SCREENS.map((s) => (
              <button
                key={s.id}
                type="button"
                data-testid={`nav-${s.id}`}
                aria-current={nav.screen === s.id ? "page" : undefined}
                onClick={() => setNav((n) => goTo(n, s.id))}
                className={`relative px-3.5 text-ui font-medium transition-colors duration-120 ease-out-strong after:absolute after:inset-x-3 after:bottom-[-1px] after:h-0.5 after:rounded-full after:transition-opacity after:duration-120 after:content-[''] ${
                  nav.screen === s.id
                    ? "text-text after:bg-thread after:opacity-100"
                    : "text-muted after:opacity-0 hover:text-text"
                }`}
              >
                {s.label}
              </button>
            ))}
          </nav>
          <div className="flex items-center gap-2">
            <UsageMeter />
            <Button
              ref={gear}
              variant="ghost"
              size="sm"
              data-testid="settings-button"
              aria-expanded={settingsOpen}
              aria-controls={settingsOpen ? settingsId : undefined}
              aria-keyshortcuts="Control+Comma Meta+Comma"
              leadingIcon={<GearIcon />}
              onClick={() => (settingsOpen ? back() : setNav(openSettings))}
              className={settingsOpen ? "bg-accent-wash text-accent" : ""}
            >
              Settings
            </Button>
          </div>
        </header>
        {/* Studio and a visited World stay mounted (hidden) so a running build and the explorer's place survive. */}
        <div ref={screenRef("studio")} hidden={nav.screen !== "studio"} className="flex-1">
          <Studio
            onManageAccounts={() => {
              setSection("accounts");
              setNav(openSettings);
            }}
          />
        </div>
        {isMounted(nav, "world") && (
          <div ref={screenRef("world")} hidden={nav.screen !== "world"} className="flex-1">
            <WorldExplorer />
          </div>
        )}
        {settingsOpen && (
          <Settings
            id={settingsId}
            onBack={back}
            returnTo={LABEL[nav.previous]}
            defaultSection={section}
            onSectionChange={setSection}
            version={window.ce.version}
            loadStatus={loadStatus}
          />
        )}
      </div>
    </ToastProvider>
  );
}
