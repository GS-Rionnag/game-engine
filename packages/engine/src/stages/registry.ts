/// <reference path="./md-raw.d.ts" />
import {
  DesignerOutput,
  DirectorOutput,
  LorekeeperOutput,
  type StageId,
  WriterOutput,
} from "@ce/contracts";
import type { z } from "zod";
import directorInstructions from "./director.md?raw";

export interface StageSpec<T> {
  id: StageId;
  /** System prompt for the stage's agent. */
  instructions: string;
  output: z.ZodType<T>;
  model: string;
  timeoutMs: number;
  tools?: string[];
}

// TODO(Task 5/6/7): replace these with real instruction files (lorekeeper.md, designer.md,
// writer.md) loaded via `?raw` like the Director's.
const PLACEHOLDER_INSTRUCTIONS = "TODO: instructions arrive with this stage's implementation task.";

/** Every agent stage, keyed by id. Code stages (builder, checks) have no spec. */
export const STAGE_SPECS = {
  director: {
    id: "director",
    instructions: directorInstructions,
    output: DirectorOutput,
    model: "sonnet",
    timeoutMs: 90_000,
  },
  lorekeeper: {
    id: "lorekeeper",
    instructions: PLACEHOLDER_INSTRUCTIONS,
    output: LorekeeperOutput,
    model: "haiku",
    timeoutMs: 90_000,
  },
  designer: {
    id: "designer",
    instructions: PLACEHOLDER_INSTRUCTIONS,
    output: DesignerOutput,
    model: "sonnet",
    timeoutMs: 180_000,
  },
  writer: {
    id: "writer",
    instructions: PLACEHOLDER_INSTRUCTIONS,
    output: WriterOutput,
    model: "sonnet",
    timeoutMs: 180_000,
  },
} satisfies Record<string, StageSpec<unknown>>;

export type AgentStageId = keyof typeof STAGE_SPECS;

export function stageSpec<K extends AgentStageId>(id: K): (typeof STAGE_SPECS)[K] {
  return STAGE_SPECS[id];
}
