import type { ProviderErrorShape } from "@ce/contracts";

function formatTime(epochSeconds: number): string {
  const date = new Date(epochSeconds * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Human-readable text for a provider error; `resetsAt` is epoch seconds. */
export function describeProviderError(error: ProviderErrorShape): string {
  switch (error.kind) {
    case "not-installed":
      return "Claude Code not found";
    case "not-signed-in":
      return "Claude Code is not signed in";
    case "rate-limited":
      return error.resetsAt === undefined
        ? "Rate limited"
        : `Rate limited — resets at ${formatTime(error.resetsAt)}`;
    case "cancelled":
      return "Cancelled";
    case "timeout":
      return "Claude Code timed out";
    case "bad-output":
      return "Claude Code returned an unexpected answer";
    case "exited":
      return error.message || "Claude Code stopped unexpectedly";
  }
}

/** Text for a `build.failed` reason (a free-form string from the engine). */
export function describeBuildFailure(reason: string): string {
  const lower = reason.toLowerCase();
  if (lower === "cancelled" || lower === "canceled") return "Cancelled";
  return reason ? `Build failed: ${reason}` : "Build failed";
}
