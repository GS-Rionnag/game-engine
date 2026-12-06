import {
  AccountId,
  AccountStatus,
  BotId,
  EngineEvent,
  EnvVarName,
  SendMessageRequest,
  SignInMethod,
  SignInProgress,
  StartBuildRequest,
  StatusResponse,
} from "@ce/contracts";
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

/** Correlates an account request with its reply. */
const RequestId = z.string().min(1).max(64);

const MAX_ENV_ENTRIES = 96;

/**
 * An account as main resolved it for one spawn, secrets included. The host uses it to build the
 * child environment and must never echo it back.
 */
const ResolvedAccount = z.strictObject({
  accountId: AccountId,
  binaryPath: z.string().min(1).max(1024).optional(),
  env: z
    .record(EnvVarName, z.string().max(8192))
    .refine((env) => Object.keys(env).length <= MAX_ENV_ENTRIES, {
      message: `At most ${MAX_ENV_ENTRIES} environment variables`,
    }),
});

/** main -> engine host */
export const HostCommand = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("start"),
    buildId: BuildId,
    prompt: StartBuildRequest.shape.prompt,
    worldId: WorldId,
    account: ResolvedAccount.optional(),
  }),
  z.object({ kind: z.literal("answers"), buildId: BuildId, answers: Answers }),
  /** A customer chat message; the host ignores it until the Director loop lands (WO11.B2b/B3). */
  z.strictObject({
    kind: z.literal("message"),
    buildId: BuildId,
    text: SendMessageRequest.shape.text,
    botId: BotId.optional(),
  }),
  z.object({ kind: z.literal("cancel"), buildId: BuildId }),
  z.object({ kind: z.literal("status") }),
  z.object({ kind: z.literal("shutdown") }),
  z.strictObject({
    kind: z.literal("accountStatus"),
    requestId: RequestId,
    account: ResolvedAccount,
  }),
  z.strictObject({
    kind: z.literal("signIn"),
    requestId: RequestId,
    method: SignInMethod,
    account: ResolvedAccount,
  }),
  z.strictObject({ kind: z.literal("signInCancel"), accountId: AccountId }),
  z.strictObject({ kind: z.literal("signOut"), requestId: RequestId, account: ResolvedAccount }),
]);
export type HostCommand = z.infer<typeof HostCommand>;

/** engine host -> main. Strict, so nothing like `env` can ride along. */
export const HostMessage = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("event"), event: EngineEvent }),
  z.strictObject({ kind: z.literal("status"), status: StatusResponse }),
  z.strictObject({
    kind: z.literal("accountStatus"),
    requestId: RequestId,
    status: AccountStatus,
  }),
  z.strictObject({
    kind: z.literal("signInProgress"),
    requestId: RequestId,
    progress: SignInProgress,
  }),
  z.strictObject({
    kind: z.literal("signOutResult"),
    requestId: RequestId,
    ok: z.boolean(),
    error: z.string().max(500).optional(),
  }),
]);
export type HostMessage = z.infer<typeof HostMessage>;
