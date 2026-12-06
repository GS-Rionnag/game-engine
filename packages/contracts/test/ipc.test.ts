import { describe, expect, it } from "vitest";
import {
  GetDatasetRequest,
  GetDatasetResponse,
  GetGameRequest,
  GetPassageRequest,
  GetPassageResponse,
  GetWorldRequest,
  GetWorldResponse,
  IpcChannels,
  ListGamesResponse,
  SendMessageRequest,
  Settings,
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

describe("accounts in ipc", () => {
  it("old settings files still parse with no accounts", () => {
    const s = Settings.parse({ theme: "dark", motion: "full" });
    expect(s.accounts).toEqual([]);
    expect(s.defaultAccountId).toBeUndefined();
    expect(Settings.safeParse({ theme: "dark", defaultAccountId: "Bad" }).success).toBe(false);
  });
  it("StartBuildRequest accountId is optional but validated", () => {

    expect(StartBuildRequest.safeParse(base).success).toBe(true);
    expect(StartBuildRequest.safeParse({ ...base, accountId: "work" }).success).toBe(true);
    expect(StartBuildRequest.safeParse({ ...base, accountId: "../x" }).success).toBe(false);
  });
  it("channel names are unique and the account ones exist", () => {
    const values = Object.values(IpcChannels);
    expect(new Set(values).size).toBe(values.length);
    expect(IpcChannels.accountsList).toBe("ce:accounts:list");
    expect(IpcChannels.accountsSignInProgress).toBe("ce:accounts:sign-in-progress");
    expect(IpcChannels.accountsRescan).toBe("ce:accounts:rescan");
  });
});

describe("getPassage and settings", () => {

  it("has channels", () => {
    expect(IpcChannels.getPassage).toBe("ce:get-passage");
    expect(IpcChannels.getSettings).toBe("ce:get-settings");
    expect(IpcChannels.setSettings).toBe("ce:set-settings");
  });
  it("validates request", () => {
    expect(GetPassageRequest.safeParse(req).success).toBe(true);
    expect(GetPassageRequest.safeParse({ ...req, context: 400 }).success).toBe(true);
    expect(GetPassageRequest.safeParse({ ...req, context: 401 }).success).toBe(false);
    expect(GetPassageRequest.safeParse({ ...req, context: -1 }).success).toBe(false);
    expect(GetPassageRequest.safeParse({ ...req, worldId: "../x" }).success).toBe(false);
    expect(GetPassageRequest.safeParse({ ...req, start: 1.5 }).success).toBe(false);
  });
  it("validates response", () => {
    const ok = { text: "abc", start: 0, end: 3, quoteStart: 1, quoteEnd: 2 };
    expect(GetPassageResponse.safeParse(ok).success).toBe(true);
    expect(GetPassageResponse.safeParse({ ...ok, quoteEnd: undefined }).success).toBe(false);
  });
  it("validates settings", () => {
    for (const theme of ["system", "light", "dark"]) {
      expect(Settings.safeParse({ theme }).success).toBe(true);
    }
    expect(Settings.safeParse({ theme: "sepia" }).success).toBe(false);
    expect(Settings.safeParse({}).success).toBe(false);
    expect(Settings.parse({ theme: "dark" }).motion).toBe("system");
    for (const motion of ["system", "full", "reduced"]) {
      expect(Settings.safeParse({ theme: "dark", motion }).success).toBe(true);
    }
    expect(Settings.safeParse({ theme: "dark", motion: "none" }).success).toBe(false);
  });
});

describe("ipc dataset channel", () => {
  it("has a unique channel name", () => {
    expect(IpcChannels.getDataset).toBe("ce:get-dataset");
    const values = Object.values(IpcChannels);
    expect(new Set(values).size).toBe(values.length);
  });
  it("GetDatasetRequest takes a slug worldId only", () => {

    for (const worldId of ["Bad Id", "", "../x"]) {
      expect(GetDatasetRequest.safeParse({ worldId }).success, worldId).toBe(false);
    }
  });
  it("GetDatasetResponse requires a world", () => {
    expect(GetDatasetResponse.safeParse({}).success).toBe(false);
  });
  it("Settings: an old file parses with crew size medium and critic panel full", () => {
    const s = Settings.parse({ theme: "dark", motion: "full" });
    expect(s.crewSize).toBe("medium");
    expect(s.criticPanel).toBe("full");
    expect(Settings.safeParse({ theme: "dark", crewSize: "huge" }).success).toBe(false);
    expect(Settings.safeParse({ theme: "dark", criticPanel: "some" }).success).toBe(false);
    expect(
      Settings.parse({ theme: "dark", crewSize: "large", criticPanel: "quick" }),
    ).toMatchObject({
      crewSize: "large",
      criticPanel: "quick",
    });
  });
  it("SendMessageRequest trims and bounds text, validates botId", () => {
    expect(IpcChannels.sendMessage).toBe("ce:send-message");
    expect(new Set(Object.values(IpcChannels)).size).toBe(Object.values(IpcChannels).length);
    expect(SendMessageRequest.parse({ buildId: "b", text: "  hi  " })).toEqual({
      buildId: "b",
      text: "hi",
    });
    expect(SendMessageRequest.parse({ buildId: "b", text: "hi", botId: "scribe-1" }).botId).toBe(
      "scribe-1",
    );
    expect(SendMessageRequest.safeParse({ buildId: "b", text: "   " }).success).toBe(false);
    expect(SendMessageRequest.safeParse({ buildId: "b", text: "a".repeat(2001) }).success).toBe(
      false,
    );
    expect(SendMessageRequest.safeParse({ buildId: "", text: "x" }).success).toBe(false);
    expect(
      SendMessageRequest.safeParse({ buildId: "b", text: "x", botId: "Bad Bot!" }).success,
    ).toBe(false);
    expect(SendMessageRequest.safeParse({ buildId: "b", text: "x", extra: 1 }).success).toBe(false);
  });
});
