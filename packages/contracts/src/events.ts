import { z } from "zod";
import {
  BriefDiff,
  BriefField,
  BriefRecord,
  QuestionRound,
  ROUND_SIZE,
  StudioAnswer,
  StudioQuestion,
} from "./brief";
import { Critique, FindingId, FindingRecord, Persona, PlaytestResult, Severity } from "./critics";
import { DatasetSlug } from "./dataset";
import {
  BotId,
  BotName,
  BotType,
  DirectorQuestion,
  MessageKind,
  OrderId,
  Slot,
  ThreadId,
  WaitReason,
} from "./orchestrator";
import { FILE_LIMITS, PathGlob, ProjectPath } from "./paths";
import {
  ArtSource,
  BuildResult,
  FileAuthor,
  GameJson,
  ModuleId,
  ModuleOwner,
  Sha256,
  SoundSource,
} from "./project";
import { FuzzResult, ProofResult } from "./tester-api";


const FactId = z.string().regex(/^(char|place|obj|event|rule)\.[a-z0-9-]+$/);

/** Id of a world entity: a legacy dotted fact id or a plain slug. The two patterns never overlap. */
const WorldRef = z.union([FactId, DatasetSlug]).describe("A world entity id.");

const Provenance = z
  .discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("canon"),
      facts: z
        .array(WorldRef)
        .min(1)
        .describe("Ids of the world entities that justify this element; at least one."),
    }),
    z.strictObject({
      kind: z.literal("invented"),
      buildsOn: z
        .array(WorldRef)
        .describe("Ids of the world entities this invention extends or stays consistent with."),
      note: z.string().describe("One sentence on what was invented and why it fits the canon."),
    }),
  ])
  .describe(
    'Where this element comes from: "canon" if the world pack states it, "invented" if you made it up to fit.',
  );

const TilePos = z.strictObject({ x: z.number().int().min(0), y: z.number().int().min(0) });

export const StageId = z.enum([
  "director",
  "lorekeeper",
  "designer",
  "writer",
  "artist",
  "builder",
  "tester",
  "canon",
]);
export type StageId = z.infer<typeof StageId>;

export const BuildFailReason = z.enum([
  "cancelled",
  "engine-crashed",
  "rate-limited",
  "not-installed",
  "not-signed-in",
  "timeout",
  "bad-output",
  "unsolvable",
  "canon",
  "exited",
  "overloaded",
  "account",
]);
export type BuildFailReason = z.infer<typeof BuildFailReason>;

const base = { buildId: z.string(), seq: z.number().int().min(0), at: z.iso.datetime() };

/**
 * Cross-field refines run only on data that is otherwise valid: zod 4 still runs an object's refines after a field's
 * own (non-aborting) check failed, so hostile input could reach them half-parsed.
 */
const ONLY_IF_VALID = {
  when: (payload: { issues: readonly unknown[] }) => payload.issues.length === 0,
};

const unique = (xs: readonly unknown[]): boolean => new Set(xs).size === xs.length;

/** What an asset is: images, sheets, models and fonts come from an art source, sfx and music from a sound source. */
export const AssetKind = z.enum(["image", "sheet", "model", "font", "sfx", "music"]);
export type AssetKind = z.infer<typeof AssetKind>;
const SOUND_KINDS: readonly AssetKind[] = ["sfx", "music"];
const AudibleSource = SoundSource.exclude(["none"]);
type AudibleSource = z.infer<typeof AudibleSource>;
/**
 * Where an asset came from: an art source for visual kinds, a sound source (never "none") for audio. Built from
 * `ArtSource` and `SoundSource`, so a new source there is accepted here (and fits its kinds) without an edit.
 */
export const AssetSource = z.enum([
  ...new Set<ArtSource | AudibleSource>([...ArtSource.options, ...AudibleSource.options]),
] as [ArtSource | AudibleSource, ...(ArtSource | AudibleSource)[]]);
export type AssetSource = z.infer<typeof AssetSource>;

const FileVersion = z.int().min(0);

export const EngineEvent = z.discriminatedUnion("type", [
  z.object({ ...base, type: z.literal("build.started"), prompt: z.string() }),
  /** An artist or sound order committed an asset file (reshaped in Phase N; nothing emitted the old shape). */
  z
    .strictObject({
      ...base,
      type: z.literal("asset.created"),
      path: ProjectPath,
      kind: AssetKind,
      source: AssetSource,
      by: FileAuthor,
      hash: Sha256,
      bytes: z.int().min(0).max(FILE_LIMITS.binaryBytes),
    })
    .superRefine((e, ctx) => {
      const fits = SOUND_KINDS.includes(e.kind)
        ? AudibleSource.safeParse(e.source).success
        : ArtSource.safeParse(e.source).success;
      if (!fits) {
        ctx.addIssue({ code: "custom", path: ["source"], message: `Not a source for ${e.kind}` });
      }
    }, ONLY_IF_VALID),
  z.object({
    ...base,
    type: z.literal("blueprint.patched"),
    stage: StageId,
    path: z.string(),
    value: z.unknown(),
    op: z.enum(["add", "update", "remove"]).optional(),
    element: z
      .object({
        kind: z.enum(["room", "cast", "object", "clue", "dialogue"]),
        id: z.string(),
        placeId: WorldRef.optional(),
        tile: TilePos.optional(),
      })
      .optional(),
    provenance: Provenance.optional(),
  }),
  z.object({
    ...base,
    type: z.literal("test.result"),
    ok: z.boolean(),
    details: z.string(),
    check: z.string().optional(),
  }),
  z.object({
    ...base,
    type: z.literal("usage.updated"),
    status: z.string(),
    window: z.string().optional(),
    utilization: z.number().optional(),
    resetsAt: z.number().optional(),
    cacheReadTokens: z.number().int().nonnegative().optional(),
    cacheCreationTokens: z.number().int().nonnegative().optional(),
    /** What one provider call cost; set on the per-call events, with the stage that made it. */
    costUsd: z.number().nonnegative().optional(),
    stage: StageId.optional(),
  }),
  z.object({
    ...base,
    type: z.literal("build.awaiting-answers"),
    /** Agrees with the legacy `DirectorTurn.ask.questions` until D3 removes this event. */
    questions: z.array(DirectorQuestion).min(1).max(5),
  }),
  z.object({
    ...base,
    type: z.literal("build.completed"),
    gameId: z.string(),
    title: z.string().max(120).optional(),
    pitch: z.string().max(600).optional(),
  }),
  z.object({
    ...base,
    type: z.literal("build.failed"),
    reason: BuildFailReason,
    detail: z.string().optional(),
    resetsAt: z.number().optional(),
  }),
  z.object({
    ...base,
    type: z.literal("bot.spawned"),
    botId: BotId,
    botType: BotType,
    name: BotName,
    lead: z.boolean().optional(),
    variant: z.number().int().min(0).max(7),
    /** A critic bot's persona: the screen keys the persona's quips to this bot. */
    persona: Persona.optional(),
  }),
  z.object({
    ...base,
    type: z.literal("bot.retired"),
    botId: BotId,
    reason: z.string().max(200).optional(),
  }),
  z.object({
    ...base,
    type: z.literal("message.sent"),
    from: z.union([BotId, z.literal("customer"), z.literal("engine")]),
    to: z.union([BotId, z.literal("customer")]),
    kind: MessageKind,
    text: z.string().max(2000),
    orderId: OrderId.optional(),
    threadId: ThreadId.optional(),
  }),
  z.object({ ...base, type: z.literal("director.said"), text: z.string().max(600) }),
  z.object({
    ...base,
    type: z.literal("customer.message"),
    text: z.string().max(2000),
    botId: BotId.optional(),
  }),
  z.object({
    ...base,
    type: z.literal("order.queued"),
    orderId: OrderId,
    botId: BotId,
    slot: Slot.optional(),
    waitReason: WaitReason.optional(),
    /** Studio orders: the globs the order may write, and its design module. */
    writes: z.array(PathGlob).min(1).max(20).optional(),
    module: ModuleId.optional(),
  }),
  z.object({ ...base, type: z.literal("order.admitted"), orderId: OrderId }),
  z.object({
    ...base,
    type: z.literal("order.started"),
    orderId: OrderId,
    attempt: z.number().int().min(1),
  }),
  z.object({
    ...base,
    type: z.literal("order.progress"),
    orderId: OrderId,
    fieldPath: z.string().max(200),
    textDelta: z.string().max(4000),
  }),
  z.object({
    ...base,
    type: z.literal("order.completed"),
    orderId: OrderId,
    version: z.number().int().min(0),
    noop: z.string().max(300).optional(),
    /** The validated output's text per string fieldPath (the paths `order.progress` uses); replaces the live text. */
    output: z
      .record(z.string().max(200), z.string().max(8000))
      .refine((o) => Object.keys(o).length <= 200, {
        message: "at most 200 fields",
      })
      .optional(),
  }),
  z.object({
    ...base,
    type: z.literal("order.failed"),
    orderId: OrderId,
    reason: z.string().max(500),
  }),
  z.object({
    ...base,
    type: z.literal("order.rejected"),
    orderId: OrderId,
    reason: z.string().max(500),
  }),
  z.object({ ...base, type: z.literal("order.canceled"), orderId: OrderId }),
  z.object({ ...base, type: z.literal("order.interrupted"), orderId: OrderId }),
  z.object({
    ...base,
    type: z.literal("order.stale"),
    orderId: OrderId,
    version: z.number().int().min(0),
  }),
  z.object({
    ...base,
    type: z.literal("order.stalled"),
    orderId: OrderId,
    attempt: z.number().int().min(0),
  }),
  z.object({
    ...base,
    type: z.literal("order.retrying"),
    orderId: OrderId,
    kind: z.enum(["overloaded", "rate-limited", "watchdog", "crash", "schema"]),
    delayMs: z.number().min(0),
  }),
  z.object({
    ...base,
    type: z.literal("workbench.versioned"),
    version: z.number().int().min(0),
    slot: Slot.optional(),
    /** Studio: the project paths this version changed (at most 20 listed). */
    paths: z.array(ProjectPath).max(20).optional(),
  }),
  z.object({
    ...base,
    type: z.literal("dataset.opened"),
    botId: BotId,
    slug: DatasetSlug,
    field: z.string().max(80).optional(),
  }),
  z.object({
    ...base,
    type: z.literal("lore.check"),
    version: z.number().int().min(0),
    passed: z.boolean(),
    errors: z.number().int().min(0),
    warnings: z.number().int().min(0),
    issues: z
      .array(
        z.object({
          issueId: z.string(),
          severity: z.enum(["error", "warning"]),
          code: z.string().max(40),
          message: z.string().max(300),
        }),
      )
      .max(50),
  }),
  z.object({
    ...base,
    type: z.literal("playtest.result"),
    version: z.number().int().min(0),
    result: PlaytestResult,
  }),
  z.object({ ...base, type: z.literal("critic.finding"), finding: FindingRecord }),
  z.object({
    ...base,
    type: z.literal("critic.vote"),
    findingId: FindingId,
    persona: Persona,
    severity: Severity,
  }),
  z.object({ ...base, type: z.literal("critique.summary"), critique: Critique }),
  z.object({
    ...base,
    type: z.literal("crew.paused"),
    /** "budget": a hard cap was reached; the customer continues, raises it, or stops (never a failure). */
    reason: z.enum(["quota", "auth", "customer", "budget"]),
    resumesAt: z.number().optional(),
  }),
  z.object({ ...base, type: z.literal("crew.resumed") }),
  z.object({
    ...base,
    type: z.literal("metrics.updated"),
    criticalPathLen: z.number().int(),
    parallelEfficiency: z.number().min(0).max(1),
    queueWaitMs: z.number().min(0),
    coordinationShare: z.number().min(0).max(1),
  }),
  z.object({
    ...base,
    type: z.literal("cost.forecast"),
    forecastUsd: z.number().min(0),
    capUsd: z.number().min(0).optional(),
    orders: z.number().int(),
    warning: z.boolean(),
  }),

  // ── studio (Phase N §3) ───────────────────────────────────────────────────────
  z.strictObject({
    ...base,
    type: z.literal("file.written"),
    path: ProjectPath,
    by: FileAuthor,
    botId: BotId.optional(),
    bytes: z.int().min(0).max(FILE_LIMITS.binaryBytes),
    hash: Sha256,
    version: FileVersion,
    /** The path did not exist (or was deleted) before this write. */
    created: z.boolean(),
  }),
  z.strictObject({
    ...base,
    type: z.literal("file.deleted"),
    path: ProjectPath,
    by: FileAuthor,
    botId: BotId.optional(),
    version: FileVersion,
  }),
  /** Ephemeral: a bot is reading a file (the screen shows it). */
  z.strictObject({ ...base, type: z.literal("file.opened"), botId: BotId, path: ProjectPath }),
  /** Files the order read changed before its commit: it runs again on fresh files (not a failure). */
  z.strictObject({
    ...base,
    type: z.literal("order.rerun"),
    orderId: OrderId,
    stalePaths: z.array(ProjectPath).min(1).max(20),
  }),
  z.strictObject({ ...base, type: z.literal("build.result"), result: BuildResult }),
  z
    .strictObject({
      ...base,
      type: z.literal("questions.asked"),
      round: z.int().min(1).max(999),
      questions: z.array(StudioQuestion).min(ROUND_SIZE.min).max(ROUND_SIZE.max),
    })
    .superRefine((e, ctx) => {
      // The round's own rules (question ids and card topics unique) live in one place.
      const r = QuestionRound.safeParse({ n: e.round, questions: e.questions });
      if (!r.success) {
        const message = r.error.issues[0]?.message ?? "Not a valid round";
        ctx.addIssue({ code: "custom", path: ["questions"], message });
      }
    }, ONLY_IF_VALID),
  z
    .strictObject({
      ...base,
      type: z.literal("questions.answered"),
      round: z.int().min(1).max(999),
      answers: z.array(StudioAnswer).min(ROUND_SIZE.min).max(ROUND_SIZE.max),
    })
    .superRefine((e, ctx) => {
      if (!unique(e.answers.map((a) => a.questionId))) {
        ctx.addIssue({
          code: "custom",
          path: ["answers"],
          message: "A question is answered twice",
        });
      }
    }, ONLY_IF_VALID),
  /** A brief, or a revision, waits for approval; a revision carries its diff from the approved version. */
  z
    .strictObject({
      ...base,
      type: z.literal("brief.proposed"),
      record: BriefRecord,
      diff: BriefDiff.optional(),
    })
    .superRefine((e, ctx) => {
      if (e.record.status !== "proposed") {
        ctx.addIssue({
          code: "custom",
          path: ["record", "status"],
          message: "A proposal is proposed",
        });
      }
      if (e.diff && (e.diff.to !== e.record.version || e.diff.from >= e.diff.to)) {
        ctx.addIssue({
          code: "custom",
          path: ["diff"],
          message: "The diff runs from an earlier version to this one",
        });
      }
    }, ONLY_IF_VALID),
  z
    .strictObject({
      ...base,
      type: z.literal("brief.approved"),
      version: z.int().min(1).max(9999),
      /** "Approve with edits": the fields the customer changed; empty for a plain approval. */
      editedFields: z.array(BriefField).max(20),
    })
    .superRefine((e, ctx) => {
      if (!unique(e.editedFields)) {
        ctx.addIssue({ code: "custom", path: ["editedFields"], message: "Fields repeat" });
      }
    }, ONLY_IF_VALID),
  z
    .strictObject({
      ...base,
      type: z.literal("design.updated"),
      modules: z
        .array(
          z.strictObject({
            id: ModuleId,
            owner: ModuleOwner,
            paths: z.array(PathGlob).min(1).max(8),
          }),
        )
        .min(1)
        .max(40),
    })
    .superRefine((e, ctx) => {
      if (!unique(e.modules.map((m) => m.id))) {
        ctx.addIssue({ code: "custom", path: ["modules"], message: "Module ids repeat" });
      }
    }, ONLY_IF_VALID),
  z.strictObject({ ...base, type: z.literal("game.updated"), game: GameJson }),
  z.strictObject({ ...base, type: z.literal("proof.result"), result: ProofResult }),
  z.strictObject({ ...base, type: z.literal("fuzz.result"), result: FuzzResult }),
  /** The text check ran on this project key: strings extracted from code, text entries captured by the proof replay. */
  z.strictObject({
    ...base,
    type: z.literal("strings.checked"),
    key: Sha256,
    extracted: z.int().min(0).max(5000),
    captured: z.int().min(0).max(100_000),
  }),
]);
export type EngineEvent = z.infer<typeof EngineEvent>;
