import { describe, expect, it } from "vitest";
import { IpcChannels, StartBuildRequest, StartBuildResponse, StatusResponse } from "../src/ipc";

describe("ipc", () => {
  it("StartBuildRequest enforces 1..2000 chars", () => {
    expect(StartBuildRequest.safeParse({ prompt: "" }).success).toBe(false);
    expect(StartBuildRequest.safeParse({ prompt: "a".repeat(2001) }).success).toBe(false);
    expect(StartBuildRequest.safeParse({ prompt: "a".repeat(2000) }).success).toBe(true);
  });
  it("parses responses and exposes channels", () => {
    expect(StartBuildResponse.parse({ buildId: "b" })).toEqual({ buildId: "b" });
    expect(
      StatusResponse.parse({ providers: [{ id: "claude", status: { installed: true } }] }),
    ).toBeTruthy();
    expect(StatusResponse.safeParse({ claude: { installed: true } }).success).toBe(false);
    expect(
      StatusResponse.safeParse({ providers: [{ id: "gpt", status: { installed: true } }] }).success,
    ).toBe(false);
    expect(IpcChannels.startBuild).toBe("ce:start-build");
    expect(IpcChannels.cancelBuild).toBe("ce:cancel-build");
    expect(IpcChannels.engineEvent).toBe("ce:engine-event");
    expect(IpcChannels.getStatus).toBe("ce:get-status");
  });
});
