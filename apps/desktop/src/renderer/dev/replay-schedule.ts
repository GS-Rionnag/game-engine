/** Dev replay of a recorded build-log.jsonl (pure scheduling; see replay.ts for the timers). */
import { EngineEvent } from "@ce/contracts";

export function parseBuildLog(text: string): EngineEvent[] {
  return text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => EngineEvent.parse(JSON.parse(line)));
}

export interface ReplayOptions {
  /** 1 = recorded pace, 4 = four times faster. */
  speed: number;
  /** Long silent stretches (a model thinking) are capped to this, in recorded time. */
  maxGapMs: number;
  /** Drop `build.awaiting-answers`, so the replay does not flash the questions screen. */
  skipQuestions?: boolean;
}

export interface ScheduledEvent {
  /** Milliseconds after the replay starts. */
  atMs: number;
  event: EngineEvent;
}

/** When each event plays: the recorded gap since the previous event, capped, divided by speed. */
export function replaySchedule(
  events: readonly EngineEvent[],
  opts: ReplayOptions,
): ScheduledEvent[] {
  const out: ScheduledEvent[] = [];
  let prevAt: number | null = null;
  let t = 0;
  for (const event of events) {
    const at = Date.parse(event.at);
    if (prevAt !== null) t += Math.min(Math.max(0, at - prevAt), opts.maxGapMs) / opts.speed;
    prevAt = at;
    if (opts.skipQuestions && event.type === "build.awaiting-answers") continue;
    out.push({ atMs: Math.round(t), event });
  }
  return out;
}
