import type { StageId } from "@ce/contracts";
import type { z } from "zod";

export interface StageSpec<T> {
  id: StageId;
  /** System prompt for the stage's agent. */
  instructions: string;
  output: z.ZodType<T>;
  model: string;
  timeoutMs: number;
  tools?: string[];
}
