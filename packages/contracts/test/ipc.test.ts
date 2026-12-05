import { describe, expect, it } from "vitest";
import {
  GetGameRequest,
  GetWorldRequest,
  GetWorldResponse,
  IpcChannels,
  ListGamesResponse,
  StartBuildRequest,
  StartBuildResponse,
  StatusResponse,
  SubmitAnswersRequest,
} from "../src/ipc";

describe("ipc", () => {
  it("StartBuildRequest enforces 1..2000 chars", () => {

    expect(

    ).toBe(false);
    expect(

    ).toBe(true);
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

describe("ipc additions", () => {
  it("StartBuildRequest requires worldId", () => {
    expect(StartBuildRequest.safeParse({ prompt: "a" }).success).toBe(false);
    expect(StartBuildRequest.safeParse({ prompt: "a", worldId: "" }).success).toBe(false);

  });
  it("SubmitAnswersRequest and channel", () => {
    expect(IpcChannels.submitAnswers).toBe("ce:submit-answers");
    expect(
      SubmitAnswersRequest.safeParse({ buildId: "b", answers: [{ questionId: "q", answer: "a" }] })
        .success,
    ).toBe(true);
    expect(
      SubmitAnswersRequest.safeParse({ buildId: "b", answers: [{ questionId: "q" }] }).success,
    ).toBe(false);
  });
});

describe("getWorld", () => {
  it("has a channel and slug-validated request", () => {
    expect(IpcChannels.getWorld).toBe("ce:get-world");

    for (const bad of ["", "../x", "a/b", "A", "a.b"]) {
      expect(GetWorldRequest.safeParse({ worldId: bad }).success, bad).toBe(false);
    }
  });
  it("response requires a pack and chapters", () => {
    expect(GetWorldResponse.safeParse({ chapters: [] }).success).toBe(false);
    expect(GetWorldResponse.safeParse({ pack: {}, chapters: [] }).success).toBe(false);
  });

  it("lists and fetches games with validated slugs", () => {
    expect(IpcChannels.listGames).toBe("ce:list-games");
    expect(IpcChannels.getGame).toBe("ce:get-game");


    expect(GetGameRequest.safeParse({ worldId: "..", gameId: "abc" }).success).toBe(false);
    expect(
      ListGamesResponse.safeParse({

      }).success,
    ).toBe(true);
  });
});
