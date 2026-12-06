import { z } from "zod";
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

export const EngineEvent = z.discriminatedUnion("type", [
  z.object({ ...base, type: z.literal("build.started"), prompt: z.string() }),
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
    questions: z.array(DirectorQuestion).min(3).max(5),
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
