import { MotionConfig } from "motion/react";
import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from "react";
import { getThemeTokens } from "./theme-tokens";
import {
  applyMotion,
  applyTheme,
  defaultThemeStore,
  type MotionPref,
  type ResolvedTheme,
  resolveReducedMotion,
  resolveTheme,
  type ThemeMode,
  type ThemeStore,
} from "./themes";

const DARK_QUERY = "(prefers-color-scheme: dark)";
const REDUCED_QUERY = "(prefers-reduced-motion: reduce)";

interface ThemeContextValue {
  mode: ThemeMode;
  resolved: ResolvedTheme;
  setMode(mode: ThemeMode): void;
  /** The user's motion setting (System / Full / Reduced). */
  motion: MotionPref;
  setMotion(pref: MotionPref): void;
  /** Whether the OS asks for reduced motion (what "System" follows). */
  osReducedMotion: boolean;
  /** The effective flag every component follows: the setting resolved against the OS. */
  reducedMotion: boolean;
  /** Computed token values for the resolved theme, to post to the player frame. */
  getTokens(): Record<string, string>;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

function systemPrefersDark(): boolean {
  return typeof matchMedia === "function" && matchMedia(DARK_QUERY).matches;
}

function systemPrefersReduced(): boolean {
  return typeof matchMedia === "function" && matchMedia(REDUCED_QUERY).matches;
}

const nextFrame = (cb: () => void) => void requestAnimationFrame(() => cb());

/**
 * Call once before `createRoot` so the first paint already has the right theme (DESIGN.md 2.2).
 * Returns the store so the provider shares it.
 */
export function bootTheme(store: ThemeStore = defaultThemeStore()): ThemeStore {
  applyTheme(document.documentElement, resolveTheme(store.load(), systemPrefersDark()), nextFrame);
  applyMotion(
    document.documentElement,
    resolveReducedMotion(store.loadMotion?.() ?? "system", systemPrefersReduced()),
  );
  return store;
}

export function ThemeProvider({ store, children }: { store: ThemeStore; children: ReactNode }) {
  const [mode, setModeState] = useState<ThemeMode>(() => store.load());
  const [systemDark, setSystemDark] = useState(systemPrefersDark);
  const [motion, setMotionState] = useState<MotionPref>(() => store.loadMotion?.() ?? "system");
  const [osReduced, setOsReduced] = useState(systemPrefersReduced);

  useEffect(() => {
    if (typeof matchMedia !== "function") return;
    const query = matchMedia(REDUCED_QUERY);
    const onChange = (e: MediaQueryListEvent) => setOsReduced(e.matches);
    setOsReduced(query.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    let live = true;
    void store.hydrateMotion?.().then((persisted) => {
      if (live) setMotionState(persisted);
    });
    return () => {
      live = false;
    };
  }, [store]);

  const reducedMotion = resolveReducedMotion(motion, osReduced);
  useEffect(() => {
    applyMotion(document.documentElement, reducedMotion);
  }, [reducedMotion]);

  // Live listener: in "system" mode the OS toggling dark mode re-themes without a reload.
  useEffect(() => {
    if (typeof matchMedia !== "function") return;
    const query = matchMedia(DARK_QUERY);
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    setSystemDark(query.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);

  // Main's settings file is authoritative; adopt it if it differs from the first-paint cache.
  useEffect(() => {
    let live = true;
    void store.hydrate?.().then((persisted) => {
      if (live) setModeState(persisted);
    });
    return () => {
      live = false;
    };
  }, [store]);

  const resolved = resolveTheme(mode, systemDark);
  useEffect(() => {
    applyTheme(document.documentElement, resolved, nextFrame);
  }, [resolved]);

  const value = useMemo<ThemeContextValue>(
    () => ({
      mode,
      resolved,
      setMode(next) {
        setModeState(next);
        store.save(next);
      },
      motion,
      setMotion(next) {
        setMotionState(next);
        store.saveMotion?.(next);
      },
      osReducedMotion: osReduced,
      reducedMotion,
      getTokens: () => getThemeTokens(resolved),
    }),
    [mode, resolved, store, motion, osReduced, reducedMotion],
  );
  return (
    <ThemeContext.Provider value={value}>
      <MotionConfig reducedMotion={reducedMotion ? "always" : "never"}>{children}</MotionConfig>
    </ThemeContext.Provider>
  );
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error("useTheme must be used inside <ThemeProvider>");
  return ctx;
}

/** Like `useTheme`, but `null` outside a provider (components that merely follow the theme). */
export function useOptionalTheme(): ThemeContextValue | null {
  return useContext(ThemeContext);
}
