import { z } from "zod";
import { AccountId, ClaudeAccount } from "./accounts";
import { BRIEF_MAX_BYTES, Brief, ROUND_SIZE, StudioAnswer, utf8Bytes } from "./brief";
import { FindingId } from "./critics";
import { DatasetWorld } from "./dataset";
import { BotId, CrewSize, CriticPanel } from "./orchestrator";
import { FILE_LIMITS, foldKey, ProjectPath } from "./paths";
import {
  AiAudioProvider,
  FileAuthor,
  FileEntry,
  GameId,
  GameJson,
  ProjectRef,
  Sha256,
  WorldIdSlug,
} from "./project";
import { ProviderId, ProviderStatus } from "./provider";

/** World ids moved to project.ts (no ipc ↔ project cycle); re-exported here for existing importers. */
export { WorldIdSlug };

export const IpcChannels = {
  startBuild: "ce:start-build",
  cancelBuild: "ce:cancel-build",
  engineEvent: "ce:engine-event",
  getStatus: "ce:get-status",
  submitAnswers: "ce:submit-answers",
  getDataset: "ce:get-dataset",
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
  // Studio (contract only; the handlers and preload land in later phases, in brackets):
  answerRound: "ce:studio:answer-round", // [R]
  approveBrief: "ce:studio:approve-brief", // [R]
  crewControl: "ce:studio:crew-control", // [R]
  listProjectFiles: "ce:project:list-files", // [U]
  readProjectFile: "ce:project:read-file", // [U]
  listGames: "ce:games:list", // [F]
  getGame: "ce:games:get", // [F]
  mediaSetKey: "ce:media:set-key", // [P]
  mediaClearKey: "ce:media:clear-key", // [P]
  mediaStatus: "ce:media:status", // [P]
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

/** The AI-audio choice. Its key lives in the secrets store (`media.<provider>`), never here. */
export const MediaSettings = z.strictObject({
  aiAudio: z.strictObject({ provider: AiAudioProvider, enabled: z.boolean() }).optional(),
});
export type MediaSettings = z.infer<typeof MediaSettings>;

/** How fine the particles that make up each Dot are (Settings > General > Dots). */
export const DotDetail = z.enum(["dust", "grain", "beads"]);
export type DotDetail = z.infer<typeof DotDetail>;

export const Settings = z.object({
  theme: z.enum(["system", "light", "dark"]),
  /** Additive: files written before this setting existed read as "system". */
  motion: MotionPreference.default("system"),
  /** Additive: older files have no accounts. */
  accounts: z.array(ClaudeAccount).default([]),
  defaultAccountId: AccountId.optional(),
  /** Additive: the single source of truth for crew size. */
  crewSize: CrewSize.default("medium"),
  /** Additive: older files read as the quick panel (owner, R/Q B17; `full` is opt-in). Saved values stay as saved. */
  criticPanel: CriticPanel.default("quick"),
  /** Additive: older files have no AI audio. */
  media: MediaSettings.default({}),
  /** Additive: older files read as the finest Dots ("dust", the owner's default). */
  dots: DotDetail.default("dust"),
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

// ── studio (contract only: no handler or preload uses these yet) ───────────────

const StudioBuildId = z.string().min(1).max(64);

function unique<T>(xs: readonly T[]): boolean {
  return new Set(xs).size === xs.length;
}

/**
 * `startBuild` for the studio: `remixOf` names a game in the same world to remix. A new schema name beside the
 * legacy `StartBuildRequest`/`StartBuildResponse`, which the current handler still uses (Phase R/F switches it).
 */
export const StudioStartBuildRequest = z.strictObject({
  /** Trimmed; a blank prompt is refused. */
  prompt: z.string().trim().min(1).max(2000),
  worldId: WorldIdSlug,
  accountId: AccountId.optional(),
  remixOf: GameId.optional(),
});
export type StudioStartBuildRequest = z.infer<typeof StudioStartBuildRequest>;

export const StudioStartBuildResponse = z.strictObject({ buildId: StudioBuildId, gameId: GameId });
export type StudioStartBuildResponse = z.infer<typeof StudioStartBuildResponse>;

/** One round's answers: one per question, each question once. Fit against the cards is checked engine-side. */
export const AnswerRoundRequest = z
  .strictObject({
    buildId: StudioBuildId,
    round: z.int().min(1).max(999),
    answers: z.array(StudioAnswer).min(ROUND_SIZE.min).max(ROUND_SIZE.max),
  })
  .refine((r) => unique(r.answers.map((a) => a.questionId)), {
    path: ["answers"],
    message: "A question is answered twice",
  });
export type AnswerRoundRequest = z.infer<typeof AnswerRoundRequest>;

/**
 * "Approve with edits": the changed brief fields (at least one). Every edited field is decided by the user; the list
 * and size rules of `Brief` apply to the fields given. The engine merges them and re-checks the whole brief.
 */
export const BriefEdits = z
  .strictObject(Brief.shape)
  .partial()
  .superRefine((e, ctx) => {
    const entries = Object.entries(e).filter(([, v]) => v !== undefined);
    if (entries.length === 0) {
      ctx.addIssue({ code: "custom", path: [], message: "Edits change at least one field" });
    }
    for (const [field, v] of entries) {
      if (typeof v === "object" && v !== null && "decided" in v && v.decided !== "user") {
        ctx.addIssue({
          code: "custom",
          path: [field, "decided"],
          message: "An edited field is decided by the user",
        });
      }
    }
    const lists: [string, readonly string[] | undefined][] = [
      ["art", e.art?.value],
      ["sound", e.sound?.value],
      ["controls", e.controls?.value.schemes],
      ["featured", e.featured?.value],
    ];
    for (const [field, list] of lists) {
      if (list && !unique(list)) {
        ctx.addIssue({ code: "custom", path: [field, "value"], message: "Values repeat" });
      }
    }
    const sound = e.sound?.value;
    if (sound?.includes("none") && sound.length > 1) {
      ctx.addIssue({ code: "custom", path: ["sound", "value"], message: '"none" stands alone' });
    }
    if (utf8Bytes(JSON.stringify(e)) > BRIEF_MAX_BYTES) {
      ctx.addIssue({
        code: "custom",
        path: [],
        message: `Edits are at most ${BRIEF_MAX_BYTES} bytes`,
      });
    }
  });
export type BriefEdits = z.infer<typeof BriefEdits>;

/**
 * A budget raise (the needs-you card's "raise"): at least one limit, each above the current one (the engine checks
 * that against the build's limits).
 */
export const BudgetRaise = z
  .strictObject({
    hardCapUsd: z.number().positive().max(1000).optional(),
    maxOrders: z.int().min(1).max(10_000).optional(),
    maxDirectorTurns: z.int().min(1).max(10_000).optional(),
  })
  .refine((r) => Object.values(r).some((v) => v !== undefined), {
    message: "A raise names at least one limit",
  });
export type BudgetRaise = z.infer<typeof BudgetRaise>;

/**
 * The crew's controls (host origin): pause, resume (a budget pause's "continue" too), a budget raise, or the
 * customer's waiver of a finding (the only way to waive a fuzz win; the engine refuses lore findings).
 */
export const CrewControlRequest = z.strictObject({
  buildId: StudioBuildId,
  op: z.union([
    z.literal("pause"),
    z.literal("resume"),
    z.strictObject({ raise: BudgetRaise }),
    z.strictObject({
      waive: z.strictObject({
        findingId: FindingId,
        reason: z.string().trim().min(1).max(300),
      }),
    }),
  ]),
});
export type CrewControlRequest = z.infer<typeof CrewControlRequest>;

/** The only path to `brief.approve` (host origin). */
export const ApproveBriefRequest = z.strictObject({
  buildId: StudioBuildId,
  version: z.int().min(1).max(9999),
  edits: BriefEdits.optional(),
});
export type ApproveBriefRequest = z.infer<typeof ApproveBriefRequest>;

/** The approved version: `version` itself, or the new version the edits produced. */
export const ApproveBriefResponse = z.strictObject({ version: z.int().min(1).max(9999) });
export type ApproveBriefResponse = z.infer<typeof ApproveBriefResponse>;

export const ListProjectFilesRequest = ProjectRef;
export type ListProjectFilesRequest = z.infer<typeof ListProjectFilesRequest>;

export const ProjectFile = FileEntry.extend({ path: ProjectPath });
export type ProjectFile = z.infer<typeof ProjectFile>;

/** The files of a project, each case-folded path once; a deleted file stays listed as a tombstone (`deleted: true`). */
export const ListProjectFilesResponse = z.strictObject({
  files: z
    .array(ProjectFile)
    .max(FILE_LIMITS.files)
    .refine((fs) => unique(fs.map((f) => foldKey(f.path))), {
      message: "A path is listed twice (case-folded)",
    }),
});
export type ListProjectFilesResponse = z.infer<typeof ListProjectFilesResponse>;

/**
 * `hash` asks for that earlier version from the blob store; the host refuses it unless the journal recorded that
 * hash for that path.
 */
export const ReadProjectFileRequest = z.strictObject({
  ...ProjectRef.shape,
  path: ProjectPath,
  hash: Sha256.optional(),
});
export type ReadProjectFileRequest = z.infer<typeof ReadProjectFileRequest>;

/** Who last wrote a run of lines (1-based, inclusive). */
export const LineAuthor = z
  .strictObject({
    fromLine: z.int().min(1).max(1_000_000),
    toLine: z.int().min(1).max(1_000_000),
    by: FileAuthor,
  })
  .refine((a) => a.fromLine <= a.toLine, { message: "fromLine is after toLine" });
export type LineAuthor = z.infer<typeof LineAuthor>;

const Mime = z.string().regex(/^[a-z]{1,16}\/[a-z0-9][a-z0-9.+-]{0,63}$/);

/** Binary files return metadata only (`bytes` is the size, like `FileEntry.bytes`), never the content. */
export const ReadProjectFileResponse = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("text"),
    path: ProjectPath,
    hash: Sha256,
    text: z
      .string()
      .max(FILE_LIMITS.textBytes)
      .refine((t) => utf8Bytes(t) <= FILE_LIMITS.textBytes, {
        message: `Text is at most ${FILE_LIMITS.textBytes} bytes`,
      }),
    authors: z.array(LineAuthor).max(500),
  }),
  z.strictObject({
    kind: z.literal("binary"),
    path: ProjectPath,
    hash: Sha256,
    mime: Mime,
    bytes: z.int().min(0).max(FILE_LIMITS.binaryBytes),
  }),
]);
export type ReadProjectFileResponse = z.infer<typeof ReadProjectFileResponse>;

/** Omit `worldId` to list the games of every world. */
export const ListGamesRequest = z.strictObject({ worldId: WorldIdSlug.optional() });
export type ListGamesRequest = z.infer<typeof ListGamesRequest>;

export const ListGamesResponse = z.strictObject({ games: z.array(GameJson).max(1000) });
export type ListGamesResponse = z.infer<typeof ListGamesResponse>;

export const GetGameRequest = ProjectRef;
export type GetGameRequest = z.infer<typeof GetGameRequest>;

export const GetGameResponse = z.strictObject({ game: GameJson });
export type GetGameResponse = z.infer<typeof GetGameResponse>;

/** Write-only: the key goes to the secrets store (`media.<provider>`) and is never read back over IPC. */
export const MediaKeyRequest = z.strictObject({
  provider: AiAudioProvider,
  key: z
    .string()
    .min(8)
    .max(512)
    .regex(/^[\x21-\x7e]+$/, "A key is printable ASCII without spaces"),
});
export type MediaKeyRequest = z.infer<typeof MediaKeyRequest>;

export const MediaClearKeyRequest = z.strictObject({ provider: AiAudioProvider });
export type MediaClearKeyRequest = z.infer<typeof MediaClearKeyRequest>;

/** Whether a provider is enabled and has a stored key; never the key itself. */
export const MediaStatus = z.strictObject({
  provider: AiAudioProvider,
  enabled: z.boolean(),
  hasKey: z.boolean(),
});
export type MediaStatus = z.infer<typeof MediaStatus>;

export const MediaStatusResponse = z.strictObject({
  providers: z
    .array(MediaStatus)
    .max(AiAudioProvider.options.length)
    .refine((ps) => unique(ps.map((p) => p.provider)), { message: "A provider is listed twice" }),
});
export type MediaStatusResponse = z.infer<typeof MediaStatusResponse>;
