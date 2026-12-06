/**
 * Dev-only: plays a recorded build-log.jsonl through the Studio's own reducer with the recorded timing, so the Live
 * Build screen can be demoed and screenshotted without spending Claude usage.
 */
import type { EngineEvent } from "@ce/contracts";
import { replaySchedule } from "./replay-schedule";

interface ReplayStatus {
  speed: number;
  paused: boolean;
  done: boolean;
  /** Events played so far, of `total`. */
  played: number;
  total: number;
  lastSeq: number | null;
}

export interface ReplayController {
  status(): ReplayStatus;
  pause(): void;
  resume(): void;
  stop(): void;
  setSpeed(speed: number): void;
  /** Pause once the event with this seq (or the first after it) has played. */
  pauseAt(seq: number | null): void;
  subscribe(listener: () => void): () => void;
}

export interface ReplayCallbacks {
  onEvent(event: EngineEvent): void;
  onEnd?(): void;
}

/** Silent stretches (a model thinking for a minute) are capped to this, in recorded time. */
const MAX_GAP_MS = 6000;

export function createReplay(
  events: readonly EngineEvent[],
  { onEvent, onEnd }: ReplayCallbacks,
  initialSpeed = 1,
): ReplayController {
  const schedule = replaySchedule(events, { speed: 1, maxGapMs: MAX_GAP_MS, skipQuestions: true });
  const listeners = new Set<() => void>();
  let speed = initialSpeed;
  let paused = false;
  let stopped = false;
  let index = 0;
  let stopAt: number | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const notify = () => {
    for (const l of listeners) l();
  };

  const next = () => {
    clearTimeout(timer);
    if (paused || stopped) return;
    const item = schedule[index];
    if (!item) {
      notify();
      onEnd?.();
      return;
    }
    const prevAt = index > 0 ? (schedule[index - 1]?.atMs ?? 0) : item.atMs;
    timer = setTimeout(
      () => {
        index++;
        onEvent(item.event);
        if (stopAt !== null && item.event.seq >= stopAt) {
          paused = true;
          stopAt = null;
        }
        notify();
        next();
      },
      (item.atMs - prevAt) / speed,
    );
  };

  const controller: ReplayController = {
    status: () => ({
      speed,
      paused,
      done: index >= schedule.length,
      played: index,
      total: schedule.length,
      lastSeq: index > 0 ? (schedule[index - 1]?.event.seq ?? null) : null,
    }),
    pause() {
      paused = true;
      clearTimeout(timer);
      notify();
    },
    resume() {
      paused = false;
      notify();
      next();
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
      notify();
    },
    setSpeed(s) {
      speed = s;
      notify();
      next();
    },
    pauseAt(seq) {
      stopAt = seq;
    },
    subscribe(l) {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
  };
  next();
  return controller;
}
