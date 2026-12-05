import { EngineEvent, StartBuildRequest, StatusResponse } from "@ce/contracts";
import { z } from "zod";

/** Build ids are generated in main (UUIDs); anything longer is not ours. */
export const BuildId = z.string().min(1).max(64);

/** main -> engine host */
export const HostCommand = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("start"), buildId: BuildId, prompt: StartBuildRequest.shape.prompt }),
  z.object({ kind: z.literal("cancel"), buildId: BuildId }),
  z.object({ kind: z.literal("status") }),
  z.object({ kind: z.literal("shutdown") }),
]);
export type HostCommand = z.infer<typeof HostCommand>;

/** engine host -> main */
export const HostMessage = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("event"), event: EngineEvent }),
  z.object({ kind: z.literal("status"), status: StatusResponse }),
]);
export type HostMessage = z.infer<typeof HostMessage>;
