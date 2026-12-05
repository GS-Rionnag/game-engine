import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from "react";
import { getThemeTokens } from "./theme-tokens";
import {
  applyTheme,
  defaultThemeStore,
  type ResolvedTheme,
  resolveTheme,
  type ThemeMode,
  type ThemeStore,
} from "./themes";

const DARK_QUERY = "(prefers-color-scheme: dark)";

interface ThemeContextValue {
  mode: ThemeMode;
  resolved: ResolvedTheme;
  setMode(mode: ThemeMode): void;
  /** Computed token values for the resolved theme, to post to the player frame. */
  getTokens(): Record<string, string>;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

function systemPrefersDark(): boolean {
  return typeof matchMedia === "function" && matchMedia(DARK_QUERY).matches;
}

const nextFrame = (cb: () => void) => void requestAnimationFrame(() => cb());

/**
 * Call once before `createRoot` so the first paint already has the right theme (DESIGN.md 2.2).
 * Returns the store so the provider shares it.
 */
export function bootTheme(store: ThemeStore = defaultThemeStore()): ThemeStore {
  applyTheme(document.documentElement, resolveTheme(store.load(), systemPrefersDark()), nextFrame);
  return store;
}

export function ThemeProvider({ store, children }: { store: ThemeStore; children: ReactNode }) {
  const [mode, setModeState] = useState<ThemeMode>(() => store.load());
  const [systemDark, setSystemDark] = useState(systemPrefersDark);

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
      getTokens: () => getThemeTokens(resolved),
    }),
    [mode, resolved, store],
  );
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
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
