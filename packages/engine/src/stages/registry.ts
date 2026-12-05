/// <reference path="./md-raw.d.ts" />
import { DirectorOutput } from "@ce/contracts";
import { designerSpec } from "./designer";
import directorInstructions from "./director.md?raw";
import { lorekeeperSpec } from "./lorekeeper";
import type { StageSpec } from "./spec";
import { writerSpec } from "./writer";

/** Every agent stage, keyed by id. Code stages (builder, checks) have no spec. */
export const STAGE_SPECS = {
  director: {
    id: "director",
    instructions: directorInstructions,
    output: DirectorOutput,
    model: "sonnet",
    timeoutMs: 90_000,
  },
  lorekeeper: lorekeeperSpec,
  designer: designerSpec,
  writer: writerSpec,
} satisfies Record<string, StageSpec<unknown>>;

export type AgentStageId = keyof typeof STAGE_SPECS;

export function stageSpec<K extends AgentStageId>(id: K): (typeof STAGE_SPECS)[K] {
  return STAGE_SPECS[id];
}
