import { z } from "zod";

export const Question = z.object({
  id: z.string().describe("Short stable id, e.g. tone."),
  text: z.string().describe("The question as shown to the player, one sentence."),
  options: z.array(z.string()).min(2).max(4).describe("2-4 short, mutually exclusive answers."),
  default: z.string().describe("The recommended answer; must be exactly one of options."),
});

export type Question = z.infer<typeof Question>;
