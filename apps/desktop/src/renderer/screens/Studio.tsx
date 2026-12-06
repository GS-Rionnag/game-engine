import { useEffect, useState } from "react";
import { CueLight } from "../components/CueLight";
import { type ClaudeStatus, describeClaudeStatus } from "../lib/status";

export function Studio() {
  const [claude, setClaude] = useState<ClaudeStatus | null>(null);
  const [statusFailed, setStatusFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    window.ce
      .getStatus()
      .then((status) => {
        if (!cancelled) setClaude(describeClaudeStatus(status));
      })
      .catch(() => {
        if (!cancelled) setStatusFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const statusLabel = statusFailed
    ? "Claude Code status unavailable"
    : (claude?.label ?? "Checking Claude Code...");
  const statusState =
    statusFailed || claude?.available === false ? "error" : claude ? "clear" : "standby";

  return (
    <main className="mx-auto max-w-[640px] space-y-8 px-6 py-10 text-text">
      <header className="space-y-3">
        <h1 className="m-0 font-text text-display text-text">Building is being rebuilt.</h1>
        <p className="m-0 font-text text-read text-muted">You can still explore the world.</p>
      </header>
      <span className="inline-flex items-center gap-2 text-ui-sm text-muted">
        <CueLight state={statusState} decorative />
        <span data-testid="status">{statusLabel}</span>
      </span>
    </main>
  );
}
