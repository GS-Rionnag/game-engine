import type { StatusResponse } from "@ce/contracts";

export type ClaudeStatus = { label: string; available: boolean };

export function describeClaudeStatus(status: StatusResponse): ClaudeStatus {
  const claude = status.providers.find((p) => p.id === "claude")?.status;
  if (!claude?.installed) return { label: "Claude Code not found", available: false };
  return {
    label: claude.version ? `Claude Code ${claude.version}` : "Claude Code",
    available: true,
  };
}
