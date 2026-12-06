import { useEffect, useSyncExternalStore } from "react";
import type { ReplayController } from "./replay";

declare global {
  interface Window {
    /** Dev only: the running replay, for scripted screenshots and traces. */
    __ceReplay?: ReplayController;
  }
}

const SPEEDS = [1, 4] as const;

/** Dev-only floating controls for a replayed build: speed ×1 / ×4, pause, stop. */
export function ReplayPanel({ replay, onStop }: { replay: ReplayController; onStop: () => void }) {
  const status = useSyncExternalStore(replay.subscribe, () => JSON.stringify(replay.status()));
  const s = JSON.parse(status) as ReturnType<ReplayController["status"]>;
  useEffect(() => {
    window.__ceReplay = replay;
    return () => {
      if (window.__ceReplay === replay) delete window.__ceReplay;
    };
  }, [replay]);
  const btn =
    "rounded-[6px] px-2 py-1 text-ui-sm font-medium text-muted hover:text-text aria-pressed:bg-accent-wash aria-pressed:text-accent";
  return (
    <div
      role="toolbar"
      aria-label="Replay (dev)"
      data-testid="replay-panel"
      className="fixed bottom-3 left-3 z-50 flex items-center gap-1 rounded-md border border-line bg-surface-raised p-1 shadow-3"
    >
      <span className="px-2 text-ui-sm text-faint tabular-nums">
        Replay {s.played}/{s.total}
      </span>
      {SPEEDS.map((speed) => (
        <button
          key={speed}
          type="button"
          className={btn}
          aria-pressed={s.speed === speed}
          onClick={() => replay.setSpeed(speed)}
        >
          ×{speed}
        </button>
      ))}
      <button
        type="button"
        className={btn}
        onClick={() => (s.paused ? replay.resume() : replay.pause())}
      >
        {s.paused ? "Resume" : "Pause"}
      </button>
      <button
        type="button"
        className={btn}
        onClick={() => {
          replay.stop();
          onStop();
        }}
      >
        Stop
      </button>
    </div>
  );
}
