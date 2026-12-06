/* The user's Dot detail setting: how fine the particles that make up each Dot are (Settings > General > Dots).
   Default "dust" (owner pick, 2026-12-06). Kept in this renderer's localStorage for now; moving it into main's
   settings file needs a contracts change (ipc.ts settings), which is the orchestrator's call. */
import { useSyncExternalStore } from "react";
import type { SWARM_STYLES } from "./swarm";

export type DotDetail = keyof typeof SWARM_STYLES;
export const DOT_DETAILS: readonly DotDetail[] = ["dust", "grain", "beads"];
export const DEFAULT_DOT_DETAIL: DotDetail = "dust";

const KEY = "ce.dotDetail";
const listeners = new Set<() => void>();
let memory: DotDetail | undefined;

export function parseDotDetail(raw: unknown): DotDetail {
  return DOT_DETAILS.find((d) => d === raw) ?? DEFAULT_DOT_DETAIL;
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

export function setDotDetail(detail: DotDetail): void {
  memory = detail;
  try {
    globalThis.localStorage?.setItem(KEY, detail);
  } catch {
    // Storage can be blocked; the choice then lasts for this session only.
  }
  for (const l of listeners) l();
}

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
}

/** The current Dot detail; re-renders when Settings changes it. */
export function useDotDetail(): DotDetail {
  return useSyncExternalStore(subscribe, read, () => DEFAULT_DOT_DETAIL);
}
