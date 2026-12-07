/* The user's Dot detail setting: how fine the particles that make up each Dot are (Settings > General > Dots).
   Default "dust" (owner pick, 2026-12-06).

   Main's settings file is authoritative (`Settings.dots`); this renderer's localStorage is only a cache so the first
   frame already has the right look. The first reader asks main once and adopts its value; a change is cached and sent
   to main. Without `window.ce` (Storybook, tests) the cache is all there is. */
import type { Settings } from "@ce/contracts";
import { useSyncExternalStore } from "react";
import type { SWARM_STYLES } from "./swarm";

export type DotDetail = keyof typeof SWARM_STYLES;
export const DOT_DETAILS: readonly DotDetail[] = ["dust", "grain", "beads"];
export const DEFAULT_DOT_DETAIL: DotDetail = "dust";

const KEY = "ce.dotDetail";
const listeners = new Set<() => void>();
let memory: DotDetail | undefined;
let hydrated = false;

interface SettingsApi {
  getSettings(): Promise<Pick<Settings, "dots">>;
  setSettings(settings: Partial<Pick<Settings, "dots">>): Promise<unknown>;
}

/** Main's settings bridge, when this renderer has one (a partial fake in a story counts as none). */
function api(): SettingsApi | undefined {
  const ce = (globalThis as { ce?: Partial<SettingsApi> }).ce;
  return typeof ce?.getSettings === "function" && typeof ce.setSettings === "function"
    ? (ce as SettingsApi)
    : undefined;
}

export function parseDotDetail(raw: unknown): DotDetail {
  return DOT_DETAILS.find((d) => d === raw) ?? DEFAULT_DOT_DETAIL;
}

function cache(detail: DotDetail): void {
  try {
    globalThis.localStorage?.setItem(KEY, detail);
  } catch {
    // Storage can be blocked; main still has it.
  }
}

function emit(): void {
  for (const l of listeners) l();
}

function read(): DotDetail {
  if (memory) return memory;
  try {
    memory = parseDotDetail(globalThis.localStorage?.getItem(KEY));
  } catch {
    memory = DEFAULT_DOT_DETAIL;
  }
  return memory;
}

/** Once per session: adopt main's stored value (unless the user changed it meanwhile). */
function hydrate(): void {
  if (hydrated) return;
  hydrated = true;
  const bridge = api();
  if (!bridge) return;
  const before = read();
  bridge
    .getSettings()
    .then((s) => {
      const stored = parseDotDetail(s.dots);
      if (memory !== before || stored === memory) return;
      memory = stored;
      cache(stored);
      emit();
    })
    .catch(() => undefined);
}

export function setDotDetail(detail: DotDetail): void {
  memory = detail;
  cache(detail);
  // The choice already applies this session; a failed write only loses persistence.
  api()
    ?.setSettings({ dots: detail })
    .catch(() => undefined);
  emit();
}

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  hydrate();
  return () => listeners.delete(onChange);
}

/** The current Dot detail; re-renders when Settings changes it. */
export function useDotDetail(): DotDetail {
  return useSyncExternalStore(subscribe, read, () => DEFAULT_DOT_DETAIL);
}
