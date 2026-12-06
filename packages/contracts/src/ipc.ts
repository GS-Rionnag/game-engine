import { z } from "zod";
import { AccountId, ClaudeAccount } from "./accounts";
import { Blueprint } from "./blueprint";
import { DatasetWorld } from "./dataset";
import { BotId, CrewSize, CriticPanel } from "./orchestrator";
import { ProviderId, ProviderStatus } from "./provider";
import { WorldPack } from "./world";

export const IpcChannels = {
  startBuild: "ce:start-build",
  cancelBuild: "ce:cancel-build",
  engineEvent: "ce:engine-event",
  getStatus: "ce:get-status",
  submitAnswers: "ce:submit-answers",
  getWorld: "ce:get-world",
  getDataset: "ce:get-dataset",
  listGames: "ce:list-games",
  getGame: "ce:get-game",
  getPassage: "ce:get-passage",
  getSettings: "ce:get-settings",
  setSettings: "ce:set-settings",
  accountsList: "ce:accounts:list",
  accountsUpsert: "ce:accounts:upsert",
  accountsRemove: "ce:accounts:remove",
  accountsSetDefault: "ce:accounts:set-default",
  accountsStatus: "ce:accounts:status",
  accountsSignIn: "ce:accounts:sign-in",
  accountsSignInProgress: "ce:accounts:sign-in-progress",
  accountsSignInCancel: "ce:accounts:sign-in-cancel",
  accountsSignOut: "ce:accounts:sign-out",
  accountsPickDir: "ce:accounts:pick-dir",
  accountsRescan: "ce:accounts:rescan",
  sendMessage: "ce:send-message",
} as const;

export const StartBuildRequest = z.object({
  prompt: z.string().min(1).max(2000),
  worldId: z.string().min(1),
  /** Which Claude account runs the build; absent means the default account. */
  accountId: AccountId.optional(),
});
export type StartBuildRequest = z.infer<typeof StartBuildRequest>;

export const StartBuildResponse = z.object({ buildId: z.string() });
export type StartBuildResponse = z.infer<typeof StartBuildResponse>;

export const StatusResponse = z.object({
  providers: z.array(z.object({ id: ProviderId, status: ProviderStatus })),
});
export type StatusResponse = z.infer<typeof StatusResponse>;

export const SubmitAnswersRequest = z.object({
  buildId: z.string(),
  answers: z.array(z.object({ questionId: z.string(), answer: z.string() })),
});
export type SubmitAnswersRequest = z.infer<typeof SubmitAnswersRequest>;

/** World ids name a directory under the worlds dir, so they are a safe slug. */
export const WorldIdSlug = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);

export const GetWorldRequest = z.object({ worldId: WorldIdSlug });
export type GetWorldRequest = z.infer<typeof GetWorldRequest>;

export const GetWorldResponse = z.object({
  pack: WorldPack,
  chapters: z.array(z.object({ chapter: z.number(), title: z.string() })),
});
export type GetWorldResponse = z.infer<typeof GetWorldResponse>;

/** Game ids name a directory under <games>/<worldId>/, so they are a safe slug too. */
export const GameIdSlug = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);

export const ListGamesResponse = z.object({
  games: z.array(
    z.object({
      gameId: z.string(),
      worldId: z.string(),
      title: z.string(),
      logline: z.string(),
      createdAt: z.string(),
    }),
  ),
});
export type ListGamesResponse = z.infer<typeof ListGamesResponse>;

export const GetGameRequest = z.object({ worldId: WorldIdSlug, gameId: GameIdSlug });
export type GetGameRequest = z.infer<typeof GetGameRequest>;

export const GetGameResponse = z.object({ blueprint: Blueprint });
export type GetGameResponse = z.infer<typeof GetGameResponse>;

export const GetPassageRequest = z.object({
  worldId: WorldIdSlug,
  chapter: z.number().int().min(0),
  start: z.number().int().min(0),
  end: z.number().int().min(0),
  context: z.number().int().min(0).max(400).optional(),
});
export type GetPassageRequest = z.infer<typeof GetPassageRequest>;

/** `quoteStart`/`quoteEnd` are offsets of the quote within `text`. */
export const GetPassageResponse = z.object({
  text: z.string(),
  start: z.number().int().min(0),
  end: z.number().int().min(0),
  quoteStart: z.number().int().min(0),
  quoteEnd: z.number().int().min(0),
});
export type GetPassageResponse = z.infer<typeof GetPassageResponse>;

export const MotionPreference = z.enum(["system", "full", "reduced"]);
export type MotionPreference = z.infer<typeof MotionPreference>;

export const Settings = z.object({
  theme: z.enum(["system", "light", "dark"]),
  /** Additive: files written before this setting existed read as "system". */
  motion: MotionPreference.default("system"),
  /** Additive: older files have no accounts. */
  accounts: z.array(ClaudeAccount).default([]),
  defaultAccountId: AccountId.optional(),
  /** Additive: the single source of truth for crew size. */
  crewSize: CrewSize.default("medium"),
  /** Additive: older files read as the full critic panel. */
  criticPanel: CriticPanel.default("full"),
});
export type Settings = z.infer<typeof Settings>;

export const GetDatasetRequest = z.object({ worldId: WorldIdSlug });
export type GetDatasetRequest = z.infer<typeof GetDatasetRequest>;

export const GetDatasetResponse = z.object({ world: DatasetWorld });
export type GetDatasetResponse = z.infer<typeof GetDatasetResponse>;

/** A customer chat message; `botId` tags the bot when sent from the peek panel "Ask". */
export const SendMessageRequest = z.strictObject({
  buildId: z.string().min(1).max(64),
  text: z.string().trim().min(1).max(2000),
  botId: BotId.optional(),
});
export type SendMessageRequest = z.infer<typeof SendMessageRequest>;
