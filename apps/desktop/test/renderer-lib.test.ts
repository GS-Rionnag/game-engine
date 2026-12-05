import type { StatusResponse } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import { describeClaudeStatus } from "../src/renderer/lib/status";

describe("describeClaudeStatus", () => {
  it("reports version or missing", () => {
    const ok: StatusResponse = {
      providers: [{ id: "claude", status: { installed: true, version: "2.1.330" } }],
    };
    expect(describeClaudeStatus(ok)).toEqual({ label: "Claude Code 2.1.330", available: true });
    expect(describeClaudeStatus({ providers: [] }).available).toBe(false);
  });
});
