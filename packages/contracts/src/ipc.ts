import { z } from "zod";
import { ProviderId, ProviderStatus } from "./provider";

export const IpcChannels = {
  startBuild: "ce:start-build",
  cancelBuild: "ce:cancel-build",
  engineEvent: "ce:engine-event",
  getStatus: "ce:get-status",
  submitAnswers: "ce:submit-answers",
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
