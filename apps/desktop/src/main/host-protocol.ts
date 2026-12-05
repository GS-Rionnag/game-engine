import { EngineEvent, StartBuildRequest, StatusResponse } from "@ce/contracts";
import { z } from "zod";

/** Build ids are generated in main (UUIDs); anything longer is not ours. */
export const BuildId = z.string().min(1).max(64);

/**
 * World ids name a directory under the worlds dir, so they are restricted to a safe slug:
 * no separators, dots or drive letters can reach the filesystem.
 */
export const WorldId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);

/** Bounds on the player's answers (the Director asks 3-5 short questions). */
export const Answers = z
  .array(z.object({ questionId: z.string().max(64), answer: z.string().max(500) }))
  .max(20);

/** main -> engine host */
export const HostCommand = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("start"),
    buildId: BuildId,
    prompt: StartBuildRequest.shape.prompt,
    worldId: WorldId,
  }),
  z.object({ kind: z.literal("answers"), buildId: BuildId, answers: Answers }),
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
