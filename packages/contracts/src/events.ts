import { z } from "zod";
import { Blueprint, Provenance, TilePos, WorldRef } from "./blueprint";
import { Critique, FindingId, FindingRecord, Persona, PlaytestResult, Severity } from "./critics";
import { DatasetSlug } from "./dataset";
import { ProviderErrorShape } from "./errors";
import {
  BotId,
  BotName,
  BotType,
  MessageKind,
  OrderId,
  Slot,
  ThreadId,
  WaitReason,
} from "./orchestrator";
import { DirectorOutput } from "./stages";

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

export const EngineEvent = z.discriminatedUnion("type", [
  z.object({ ...base, type: z.literal("build.started"), prompt: z.string() }),
  z.object({ ...base, type: z.literal("stage.started"), stage: StageId }),
  z.object({
    ...base,
    type: z.literal("stage.progress"),
    stage: StageId,
    message: z.string(),
    focus: z
      .object({
        kind: z.string(),
        elementId: z.string().optional(),
        factIds: z.array(WorldRef).optional(),
      })
      .optional(),
    done: z.number().int().min(0).optional(),
    total: z.number().int().min(0).optional(),
  }),
  z.object({
    ...base,
    type: z.literal("stage.completed"),
    stage: StageId,
    output: z.unknown().optional(),
  }),
  z.object({
    ...base,
    type: z.literal("stage.failed"),
    stage: StageId,
    error: ProviderErrorShape,
  }),
  z.object({ ...base, type: z.literal("agent.thinking"), stage: StageId, textDelta: z.string() }),
  z.object({ ...base, type: z.literal("agent.tool"), stage: StageId, name: z.string() }),
  z.object({
    ...base,
    type: z.literal("fact.selected"),
    stage: StageId,
    factId: WorldRef,
    why: z.string().optional(),
    source: z
      .object({
        chapter: z.number().int().min(0),
        start: z.number().int().min(0),
        end: z.number().int().min(0),
      })
      .optional(),
  }),
  z.object({
    ...base,
    type: z.literal("asset.created"),
    assetId: z.string(),
    path: z.string(),
    kind: z.enum(["portrait", "sprite", "tile", "prop"]),
    factId: WorldRef.optional(),
    thumbnailPath: z.string().optional(),
  }),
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
    type: z.literal("canon.issue"),
    issueId: z.string(),
    path: z.string(),
    stage: StageId,
    severity: z.enum(["error", "warning"]),
    message: z.string(),
    factIds: z.array(WorldRef),
    elementId: z.string().optional(),
  }),
  z.object({
    ...base,
    type: z.literal("canon.resolved"),
    issueId: z.string(),
    byStage: StageId.optional(),
  }),
  z.object({ ...base, type: z.literal("canon.passed") }),
  z.object({ ...base, type: z.literal("repair.started"), stage: StageId, reason: z.string() }),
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
    questions: DirectorOutput.shape.questions,
  }),
  z.object({
    ...base,
    type: z.literal("build.completed"),
    gameId: z.string(),
    blueprint: Blueprint.optional(),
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
    reason: z.enum(["quota", "auth", "customer"]),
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
]);
export type EngineEvent = z.infer<typeof EngineEvent>;
