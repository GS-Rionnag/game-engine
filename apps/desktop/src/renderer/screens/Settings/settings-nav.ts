/* Pure navigation for the app shell: which screen shows, where Settings returns to, which screens stay mounted. */

export type MainScreen = "studio" | "world";
type Screen = MainScreen | "settings";

export interface NavState {
  readonly screen: Screen;
  /** The main screen Settings returns to. */
  readonly previous: MainScreen;
  /** The screen shown before this one (drives the "returning from Settings" fade). */
  readonly from: Screen | null;
  /** Main screens opened at least once. They stay mounted (hidden) so their state survives. */
  readonly visited: readonly MainScreen[];
}

export const INITIAL_NAV: NavState = {
  screen: "studio",
  previous: "studio",
  from: null,
  visited: ["studio"],
};

export function isMounted(state: NavState, screen: MainScreen): boolean {
  return state.visited.includes(screen);
}

/** Shows a main screen (a header tab). From Settings this leaves Settings for that screen. */
export function goTo(state: NavState, screen: MainScreen): NavState {
  if (state.screen === screen) return state;
  return {
    screen,
    previous: screen,
    from: state.screen,
    visited: state.visited.includes(screen) ? state.visited : [...state.visited, screen],
  };
}

export function openSettings(state: NavState): NavState {
  if (state.screen === "settings") return state;
  return { ...state, screen: "settings", previous: state.screen, from: state.screen };
}

/** Esc / Back: return to the screen Settings was opened from. */
export function closeSettings(state: NavState): NavState {
  if (state.screen !== "settings") return state;
  return { ...state, screen: state.previous, from: "settings" };
}

export function toggleSettings(state: NavState): NavState {
  return state.screen === "settings" ? closeSettings(state) : openSettings(state);
}

export type SettingsSection = "general" | "accounts" | "roles" | "media" | "about";

export const SETTINGS_SECTIONS: readonly { id: SettingsSection; label: string }[] = [
  { id: "general", label: "General" },
  { id: "accounts", label: "Accounts" },
  { id: "roles", label: "Roles" },
  { id: "media", label: "Media" },
  { id: "about", label: "About" },
];

/** Keyboard movement in the section list. Null when the key is not a list key. */
export function moveSection(current: SettingsSection, key: string): SettingsSection | null {
  const ids = SETTINGS_SECTIONS.map((s) => s.id);
  const i = ids.indexOf(current);
  const last = ids.length - 1;
  const target =
    key === "ArrowDown" || key === "ArrowRight"
      ? Math.min(i + 1, last)
      : key === "ArrowUp" || key === "ArrowLeft"
        ? Math.max(i - 1, 0)
        : key === "Home"
          ? 0
          : key === "End"
            ? last
            : null;
  return target === null ? null : (ids[target] ?? null);
}
