/** Pure theme logic (no React). The visual contract is docs/design/DESIGN.md section 2. */

export type ThemeMode = "system" | "light" | "dark";
export type ResolvedTheme = "light" | "dark";

export const THEME_MODES: readonly ThemeMode[] = ["system", "light", "dark"];

export function parseThemeMode(raw: unknown): ThemeMode {
  return raw === "light" || raw === "dark" || raw === "system" ? raw : "system";
}

export function resolveTheme(mode: ThemeMode, systemPrefersDark: boolean): ResolvedTheme {
  if (mode === "system") return systemPrefersDark ? "dark" : "light";
  return mode;
}

export type MotionPref = "system" | "full" | "reduced";
export const MOTION_PREFS: readonly MotionPref[] = ["system", "full", "reduced"];

export function parseMotionPref(raw: unknown): MotionPref {
  return raw === "full" || raw === "reduced" || raw === "system" ? raw : "system";
}

/** Effective reduced motion: an explicit app choice wins; "system" follows the OS. */
export function resolveReducedMotion(pref: MotionPref, osPrefersReduced: boolean): boolean {
  return pref === "reduced" || (pref === "system" && osPrefersReduced);
}

/** Sets data-motion="reduced|full" so CSS can key off the effective value instead of the OS media query. */
export function applyMotion(
  root: { dataset: { motion?: string | undefined } },
  reduced: boolean,
): void {
  root.dataset.motion = reduced ? "reduced" : "full";
}

/**
 * Where the chosen mode lives. `load` is sync so the theme can be applied before first paint; it reads a fast local
 * cache. The source of truth is the main-process settings file (DESIGN.md 2.2); a store backed by it implements
 * `hydrate` to reconcile with that value after startup.
 */
export interface ThemeStore {
  load(): ThemeMode;
  save(mode: ThemeMode): void;
  /** Fetches the persisted mode (refreshing the cache); resolves to the cached mode if that fails. */
  hydrate?(): Promise<ThemeMode>;
  /** Motion preference (same store, separate key). Optional so theme-only stores keep working: they read "system". */
  loadMotion?(): MotionPref;
  saveMotion?(pref: MotionPref): void;
  hydrateMotion?(): Promise<MotionPref>;
}

interface SettingsApi {
  getSettings(): Promise<{ theme: ThemeMode; motion?: MotionPref }>;
  setSettings(settings: { theme?: ThemeMode; motion?: MotionPref }): Promise<unknown>;
}

/** Main's settings file is authoritative; `cache` (localStorage) only avoids a flash on first paint. */
export function createIpcThemeStore(
  cache: ThemeStore,
  api: SettingsApi,
): ThemeStore & {
  hydrate(): Promise<ThemeMode>;
  loadMotion(): MotionPref;
  saveMotion(pref: MotionPref): void;
  hydrateMotion(): Promise<MotionPref>;
} {
  return {
    load: () => cache.load(),
    save(mode) {
      cache.save(mode);
      // The choice already applies this session; a failed write only loses persistence.
      api.setSettings({ theme: mode }).catch(() => undefined);
    },
    async hydrate() {
      try {
        const mode = parseThemeMode((await api.getSettings()).theme);
        cache.save(mode);
        return mode;
      } catch {
        return cache.load();
      }
    },
    loadMotion: () => cache.loadMotion?.() ?? "system",
    saveMotion(pref) {
      cache.saveMotion?.(pref);
      api.setSettings({ motion: pref }).catch(() => undefined);
    },
    async hydrateMotion() {
      try {
        const pref = parseMotionPref((await api.getSettings()).motion);
        cache.saveMotion?.(pref);
        return pref;
      } catch {
        return cache.loadMotion?.() ?? "system";
      }
    },
  };
}

type StorageLike = Pick<Storage, "getItem" | "setItem">;

const STORAGE_KEY = "ce.appearance";
const MOTION_KEY = "ce.motion";

export function createLocalStorageThemeStore(
  storage: StorageLike | undefined,
): ThemeStore & { loadMotion(): MotionPref; saveMotion(pref: MotionPref): void } {
  return {
    load() {
      try {
        return parseThemeMode(storage?.getItem(STORAGE_KEY));
      } catch {
        return "system";
      }
    },
    save(mode) {
      try {
        storage?.setItem(STORAGE_KEY, mode);
      } catch {
        // Storage can be blocked; the choice then lasts for this session only.
      }
    },
    loadMotion() {
      try {
        return parseMotionPref(storage?.getItem(MOTION_KEY));
      } catch {
        return "system";
      }
    },
    saveMotion(pref) {
      try {
        storage?.setItem(MOTION_KEY, pref);
      } catch {
        // Session-only, as above.
      }
    },
  };
}

export function defaultThemeStore(): ThemeStore {
  const local = localThemeStore();
  const api = (globalThis as { ce?: SettingsApi }).ce;
  return api ? createIpcThemeStore(local, api) : local;
}

function localThemeStore(): ThemeStore {
  let storage: Storage | undefined;
  try {
    storage = globalThis.localStorage;
  } catch {
    storage = undefined;
  }
  return createLocalStorageThemeStore(storage);
}

/** Tokens the player frame needs (DESIGN.md 7.4): the shell set plus the world layer. */
export const THEME_TOKEN_NAMES = [
  "--ce-canvas",
  "--ce-surface",
  "--ce-surface-raised",
  "--ce-board",
  "--ce-board-well",
  "--ce-line",
  "--ce-line-soft",
  "--ce-text",
  "--ce-text-muted",
  "--ce-text-faint",
  "--ce-accent",
  "--ce-accent-fill",
  "--ce-on-accent",
  "--ce-accent-wash",
  "--ce-focus",
  "--ce-cue-off",
  "--ce-cue-go",
  "--ce-cue-standby",
  "--ce-cue-clear",
  "--ce-success",
  "--ce-warning",
  "--ce-danger",
  "--ce-scrim",
  "--ce-shadow-1",
  "--ce-shadow-2",
  "--ce-shadow-3",
  "--ce-glass",
  "--w-thread",
  "--w-thread-wash",
  "--w-thread-glow",
  "--w-board-line",
  "--w-piece",
  "--w-piece-ink",
  "--w-card-face",
  "--w-card-ink",
  "--w-card-red",
  "--w-card-back",
  "--w-card-edge",
] as const;

export function readThemeTokens(read: (name: string) => string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of THEME_TOKEN_NAMES) out[name] = read(name).trim();
  return out;
}

interface ThemeRoot {
  dataset: { theme?: string | undefined };
  classList: { add(c: string): void; remove(c: string): void };
}

const SWITCHING_CLASS = "ce-theme-switching";

/**
 * Swaps data-theme. After the first application, `.ce-theme-switching` (transition: none) is held for one
 * frame so the swap is instant and nothing tweens (DESIGN.md 2.2). `nextFrame` is injected for tests.
 */
export function applyTheme(
  root: ThemeRoot,
  theme: ResolvedTheme,
  nextFrame: (cb: () => void) => void,
): void {
  const current = root.dataset.theme;
  if (current === theme) return;
  if (current === undefined) {
    root.dataset.theme = theme;
    return;
  }
  root.classList.add(SWITCHING_CLASS);
  root.dataset.theme = theme;
  nextFrame(() => root.classList.remove(SWITCHING_CLASS));
}
