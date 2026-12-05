import { z } from "zod";
import { Blueprint } from "./blueprint";
import { ProviderId, ProviderStatus } from "./provider";
import { WorldPack } from "./world";

export const IpcChannels = {
  startBuild: "ce:start-build",
  cancelBuild: "ce:cancel-build",
  engineEvent: "ce:engine-event",
  getStatus: "ce:get-status",
  submitAnswers: "ce:submit-answers",
  getWorld: "ce:get-world",
  listGames: "ce:list-games",
  getGame: "ce:get-game",
} as const;

export const StartBuildRequest = z.object({
  prompt: z.string().min(1).max(2000),
  worldId: z.string().min(1),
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
