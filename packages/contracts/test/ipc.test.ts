import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  AnswerRoundRequest,
  ApproveBriefRequest,
  ApproveBriefResponse,
  BriefEdits,
  CrewControlRequest,
  GetDatasetRequest,
  GetDatasetResponse,
  GetGameRequest,
  GetGameResponse,
  GetPassageRequest,
  GetPassageResponse,
  IpcChannels,
  ListGamesRequest,
  ListGamesResponse,
  ListProjectFilesRequest,
  ListProjectFilesResponse,
  MediaClearKeyRequest,
  MediaKeyRequest,
  MediaStatus,
  MediaStatusResponse,
  ReadProjectFileRequest,
  ReadProjectFileResponse,
  SendMessageRequest,
  Settings,
  StatusResponse,
  StudioStartBuildRequest,
  StudioStartBuildResponse,
} from "../src/ipc";
import { UsageIpcChannels } from "../src/usage";

describe("ipc", () => {
  it("StudioStartBuildRequest enforces 1..2000 chars", () => {
    expect(StudioStartBuildRequest.safeParse({ prompt: "", worldId: "quillbarrow" }).success).toBe(
      false,
    );
    expect(
      StudioStartBuildRequest.safeParse({ prompt: "a".repeat(2001), worldId: "quillbarrow" })
        .success,
    ).toBe(false);
    expect(
      StudioStartBuildRequest.safeParse({ prompt: "a".repeat(2000), worldId: "quillbarrow" })
        .success,
    ).toBe(true);
  });
  it("parses responses and exposes channels", () => {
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
  it("the legacy answers channel is gone", () => {
    expect(Object.keys(IpcChannels)).not.toContain("submitAnswers");
  });
});

describe("accounts in ipc", () => {
  it("old settings files still parse with no accounts", () => {
    const s = Settings.parse({ theme: "dark", motion: "full" });
    expect(s.accounts).toEqual([]);
    expect(s.defaultAccountId).toBeUndefined();
    expect(Settings.safeParse({ theme: "dark", defaultAccountId: "Bad" }).success).toBe(false);
  });
  it("StudioStartBuildRequest accountId is optional but validated", () => {
    const base = { prompt: "a", worldId: "quillbarrow" };
    expect(StudioStartBuildRequest.safeParse(base).success).toBe(true);
    expect(StudioStartBuildRequest.safeParse({ ...base, accountId: "work" }).success).toBe(true);
    expect(StudioStartBuildRequest.safeParse({ ...base, accountId: "../x" }).success).toBe(false);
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
  const req = { worldId: "quillbarrow", chapter: 1, start: 10, end: 20 };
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
    expect(GetDatasetRequest.safeParse({ worldId: "quillbarrow" }).success).toBe(true);
    for (const worldId of ["Bad Id", "", "../x"]) {
      expect(GetDatasetRequest.safeParse({ worldId }).success, worldId).toBe(false);
    }
  });
  it("GetDatasetResponse requires a world", () => {
    expect(GetDatasetResponse.safeParse({}).success).toBe(false);
  });
  it("Settings: an old file parses with crew size medium and the quick critic panel (owner, B17)", () => {
    const s = Settings.parse({ theme: "dark", motion: "full" });
    expect(s.crewSize).toBe("medium");
    expect(s.criticPanel).toBe("quick");
    expect(Settings.parse({ theme: "dark", criticPanel: "full" }).criticPanel).toBe("full");
    expect(s.dots).toBe("dust");
    expect(Settings.parse({ theme: "dark", dots: "beads" }).dots).toBe("beads");
    expect(Settings.safeParse({ theme: "dark", dots: "pebbles" }).success).toBe(false);
    expect(Settings.safeParse({ theme: "dark", crewSize: "huge" }).success).toBe(false);
    expect(Settings.safeParse({ theme: "dark", criticPanel: "some" }).success).toBe(false);
    expect(
      Settings.parse({ theme: "dark", crewSize: "large", criticPanel: "quick" }),
    ).toMatchObject({
      crewSize: "large",
      criticPanel: "quick",
    });
  });
  it("CrewControlRequest: pause, resume, a raise naming a limit, a waiver with a reason (R2, B17)", () => {
    expect(IpcChannels.crewControl).toBe("ce:studio:crew-control");
    const ok = (op: unknown) => CrewControlRequest.safeParse({ buildId: "b1", op }).success;
    expect(ok("pause")).toBe(true);
    expect(ok("resume")).toBe(true);
    expect(ok("stop")).toBe(false);
    expect(ok({ raise: { hardCapUsd: 20 } })).toBe(true);
    expect(ok({ raise: { maxOrders: 300, maxDirectorTurns: 200 } })).toBe(true);
    expect(ok({ raise: {} })).toBe(false);
    expect(ok({ raise: { hardCapUsd: -1 } })).toBe(false);
    expect(ok({ raise: { maxOrders: 1.5 } })).toBe(false);
    expect(ok({ waive: { findingId: "f-3", reason: "It is a feature." } })).toBe(true);
    expect(ok({ waive: { findingId: "f-3", reason: "   " } })).toBe(false);
    expect(ok({ waive: { findingId: "f-3", reason: "x".repeat(301) } })).toBe(false);
    expect(ok({ waive: { findingId: "nope", reason: "r" } })).toBe(false);
    expect(ok({ raise: { hardCapUsd: 20 }, waive: { findingId: "f-3", reason: "r" } })).toBe(false);
    expect(CrewControlRequest.safeParse({ buildId: "", op: "pause" }).success).toBe(false);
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

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), "utf8"));

describe("studio ipc (contract only)", () => {
  const sha = "a".repeat(64);
  const ref = { worldId: "quillbarrow", gameId: "harvest-fair" };

  it("channel names are unique across IpcChannels and UsageIpcChannels, all ce:-prefixed", () => {
    const values = [...Object.values(IpcChannels), ...Object.values(UsageIpcChannels)];
    expect(new Set(values).size).toBe(values.length);
    for (const v of values) expect(v).toMatch(/^ce:[a-z0-9:-]+$/);
    for (const key of [
      "answerRound",
      "approveBrief",
      "listProjectFiles",
      "readProjectFile",
      "listGames",
      "getGame",
      "mediaSetKey",
      "mediaClearKey",
      "mediaStatus",
    ] as const) {
      expect(IpcChannels[key]).toMatch(/^ce:/);
    }
    // startBuild keeps its channel; it takes the studio shapes.
    expect(IpcChannels.startBuild).toBe("ce:start-build");
  });

  it("StudioStartBuildRequest adds an optional remixOf and is strict", () => {
    const base = { prompt: "a harvest fair", worldId: "quillbarrow" };
    expect(StudioStartBuildRequest.safeParse(base).success).toBe(true);
    expect(StudioStartBuildRequest.safeParse({ ...base, remixOf: "harvest-fair" }).success).toBe(
      true,
    );
    expect(StudioStartBuildRequest.safeParse({ ...base, remixOf: "Harvest Fair" }).success).toBe(
      false,
    );
    expect(StudioStartBuildRequest.safeParse({ ...base, worldId: "../x" }).success).toBe(false);
    expect(StudioStartBuildRequest.safeParse({ ...base, accountId: "../x" }).success).toBe(false);
    expect(StudioStartBuildRequest.safeParse({ ...base, extra: 1 }).success).toBe(false);
    // R2 (A1c): the prompt is trimmed and a blank one refused.
    expect(StudioStartBuildRequest.parse({ ...base, prompt: "  a harvest fair \n" }).prompt).toBe(
      "a harvest fair",
    );
    expect(StudioStartBuildRequest.safeParse({ ...base, prompt: " \n\t " }).success).toBe(false);
    expect(StudioStartBuildResponse.parse({ buildId: "b1", gameId: "harvest-fair" })).toEqual({
      buildId: "b1",
      gameId: "harvest-fair",
    });
    expect(StudioStartBuildResponse.safeParse({ buildId: "b1" }).success).toBe(false);
  });

  it("AnswerRoundRequest takes 1..ROUND_SIZE answers with distinct question ids", () => {
    const ans = (id: string) => ({ questionId: id, answer: { kind: "you-decide" } });
    const ok = { buildId: "b1", round: 1, answers: [ans("q1"), ans("q2")] };
    expect(AnswerRoundRequest.safeParse(ok).success).toBe(true);
    expect(AnswerRoundRequest.safeParse({ ...ok, answers: [] }).success).toBe(false);
    expect(
      AnswerRoundRequest.safeParse({
        ...ok,
        answers: Array.from({ length: 9 }, (_, i) => ans(`q${i}`)),
      }).success,
    ).toBe(false);
    expect(AnswerRoundRequest.safeParse({ ...ok, answers: [ans("q1"), ans("q1")] }).success).toBe(
      false,
    );
    expect(AnswerRoundRequest.safeParse({ ...ok, round: 0 }).success).toBe(false);
    expect(AnswerRoundRequest.safeParse({ ...ok, buildId: "" }).success).toBe(false);
    expect(AnswerRoundRequest.safeParse({ ...ok, extra: true }).success).toBe(false);
  });

  it("ApproveBriefRequest takes a version and optional user-decided edits", () => {
    const brief = fixture("brief.json") as Record<string, { value: unknown }>;
    expect(ApproveBriefRequest.safeParse({ buildId: "b1", version: 2 }).success).toBe(true);
    const edits = { title: "Tea", tone: { value: "silly", decided: "user" } };
    expect(ApproveBriefRequest.safeParse({ buildId: "b1", version: 2, edits }).success).toBe(true);
    expect(BriefEdits.safeParse({}).success).toBe(false);
    expect(BriefEdits.safeParse({ tone: { value: "silly", decided: "director" } }).success).toBe(
      false,
    );
    expect(BriefEdits.safeParse({ tone: { value: "silly", decided: "user" }, x: 1 }).success).toBe(
      false,
    );
    expect(
      BriefEdits.safeParse({ engine: { value: brief.engine?.value, decided: "user" } }).success,
    ).toBe(true);
    expect(
      BriefEdits.safeParse({ art: { value: ["code", "code"], decided: "user" } }).success,
    ).toBe(false);
    expect(
      BriefEdits.safeParse({ sound: { value: ["none", "procedural"], decided: "user" } }).success,
    ).toBe(false);
    expect(ApproveBriefRequest.safeParse({ buildId: "b1", version: 0 }).success).toBe(false);
    expect(ApproveBriefResponse.parse({ version: 3 })).toEqual({ version: 3 });
    expect(ApproveBriefResponse.safeParse({ version: 3, brief: {} }).success).toBe(false);
  });

  it("listProjectFiles: a ProjectRef in, at most 2000 distinct files out", () => {
    expect(ListProjectFilesRequest.safeParse(ref).success).toBe(true);
    expect(ListProjectFilesRequest.safeParse({ ...ref, gameId: "../x" }).success).toBe(false);
    const file = (path: string) => ({ path, hash: sha, bytes: 10, version: 1, by: "engine" });
    expect(
      ListProjectFilesResponse.safeParse({ files: [file("src/main.ts"), file("game.json")] })
        .success,
    ).toBe(true);
    expect(
      ListProjectFilesResponse.safeParse({ files: [file("src/Main.ts"), file("src/main.ts")] })
        .success,
    ).toBe(false);
    expect(ListProjectFilesResponse.safeParse({ files: [file("../etc/passwd")] }).success).toBe(
      false,
    );
    expect(
      ListProjectFilesResponse.safeParse({
        files: Array.from({ length: 2001 }, (_, i) => file(`src/f${i}.ts`)),
      }).success,
    ).toBe(false);
  });

  it("readProjectFile: path and optional hash in; text or binary out", () => {
    expect(ReadProjectFileRequest.safeParse({ ...ref, path: "src/main.ts" }).success).toBe(true);
    expect(
      ReadProjectFileRequest.safeParse({ ...ref, path: "src/main.ts", hash: sha }).success,
    ).toBe(true);
    expect(
      ReadProjectFileRequest.safeParse({ ...ref, path: "src/main.ts", hash: "x" }).success,
    ).toBe(false);
    expect(ReadProjectFileRequest.safeParse({ ...ref, path: "/abs" }).success).toBe(false);
    const text = {
      kind: "text",
      path: "src/main.ts",
      hash: sha,
      text: "export {};\n",
      authors: [{ fromLine: 1, toLine: 1, by: "coder-1" }],
    };
    expect(ReadProjectFileResponse.safeParse(text).success).toBe(true);
    // 512 Ki chars but 1 MiB of UTF-8: over the byte limit.
    expect(
      ReadProjectFileResponse.safeParse({ ...text, text: "é".repeat(512 * 1024) }).success,
    ).toBe(false);
    expect(
      ReadProjectFileResponse.safeParse({
        ...text,
        authors: [{ fromLine: 3, toLine: 2, by: "engine" }],
      }).success,
    ).toBe(false);
    expect(
      ReadProjectFileResponse.safeParse({
        ...text,
        authors: Array.from({ length: 501 }, (_, i) => ({
          fromLine: i + 1,
          toLine: i + 1,
          by: "engine",
        })),
      }).success,
    ).toBe(false);
    const binary = {
      kind: "binary",
      path: "assets/cat.png",
      mime: "image/png",
      bytes: 100,
      hash: sha,
    };
    expect(ReadProjectFileResponse.safeParse(binary).success).toBe(true);
    expect(
      ReadProjectFileResponse.safeParse({ ...binary, bytes: 8 * 1024 * 1024 + 1 }).success,
    ).toBe(false);
    expect(ReadProjectFileResponse.safeParse({ ...binary, mime: "image png" }).success).toBe(false);
    expect(ReadProjectFileResponse.safeParse({ ...binary, text: "x" }).success).toBe(false);
  });

  it("listGames / getGame carry GameJson", () => {
    const game = fixture("game.phaser.json") as object;
    expect(ListGamesRequest.safeParse({}).success).toBe(true);
    expect(ListGamesRequest.safeParse({ worldId: "quillbarrow" }).success).toBe(true);
    expect(ListGamesRequest.safeParse({ worldId: "../x" }).success).toBe(false);
    expect(ListGamesResponse.safeParse({ games: [game] }).success).toBe(true);
    expect(ListGamesResponse.safeParse({ games: [{ ...game, engine: "unity" }] }).success).toBe(
      false,
    );
    expect(GetGameRequest.safeParse(ref).success).toBe(true);
    expect(GetGameResponse.safeParse({ game }).success).toBe(true);
    expect(GetGameResponse.safeParse({}).success).toBe(false);
  });

  it("media: the key is write-only and never in a status", () => {
    const key = "sk_12345678";
    expect(MediaKeyRequest.safeParse({ provider: "elevenlabs", key }).success).toBe(true);
    expect(MediaKeyRequest.safeParse({ provider: "elevenlabs", key: "short" }).success).toBe(false);
    expect(
      MediaKeyRequest.safeParse({ provider: "elevenlabs", key: "k".repeat(513) }).success,
    ).toBe(false);
    expect(
      MediaKeyRequest.safeParse({ provider: "elevenlabs", key: "has space 123" }).success,
    ).toBe(false);
    expect(MediaKeyRequest.safeParse({ provider: "suno", key }).success).toBe(false);
    expect(MediaClearKeyRequest.safeParse({ provider: "stability" }).success).toBe(true);
    expect(MediaClearKeyRequest.safeParse({ provider: "stability", key }).success).toBe(false);
    const status = { provider: "elevenlabs", enabled: true, hasKey: true };
    expect(MediaStatus.safeParse(status).success).toBe(true);
    expect(MediaStatus.safeParse({ ...status, key }).success).toBe(false);
    expect(MediaStatusResponse.safeParse({ providers: [status] }).success).toBe(true);
    expect(MediaStatusResponse.safeParse({ providers: [status, status] }).success).toBe(false);
  });

  it("Settings: an old file gets the studio defaults; secrets never fit", () => {
    const s = Settings.parse({ theme: "dark", motion: "full" });
    expect(s.media).toEqual({});
    expect(
      Settings.parse({
        theme: "dark",
        media: { aiAudio: { provider: "elevenlabs", enabled: true } },
      }),
    ).toMatchObject({
      media: { aiAudio: { provider: "elevenlabs", enabled: true } },
    });
    expect(
      Settings.safeParse({
        theme: "dark",
        media: { aiAudio: { provider: "elevenlabs", enabled: true, key: "sk_12345678" } },
      }).success,
    ).toBe(false);
    expect(
      Settings.safeParse({ theme: "dark", media: { aiAudio: { provider: "suno", enabled: true } } })
        .success,
    ).toBe(false);
    // Every bot runs on Claude: there is no per-role provider setting, so a stray `bots` key is dropped.
    expect(
      "bots" in Settings.parse({ theme: "dark", bots: { providers: { coder: "codex" } } }),
    ).toBe(false);
  });
});
