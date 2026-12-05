import { z } from "zod";
import { Blueprint, Provenance, TilePos } from "./blueprint";
import { ProviderErrorShape } from "./errors";
import { DirectorOutput } from "./stages";
import { FactId } from "./world";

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
        factIds: z.array(FactId).optional(),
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
    factId: FactId,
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
    factId: FactId.optional(),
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
        placeId: FactId.optional(),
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
    factIds: z.array(FactId),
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
  }),
  z.object({
    ...base,
    type: z.literal("build.failed"),
    reason: BuildFailReason,
    detail: z.string().optional(),
    resetsAt: z.number().optional(),
  }),
]);
export type EngineEvent = z.infer<typeof EngineEvent>;
