/**
 * `kit_list` and `kit_read` (R1, R/Q plan A3): a bot's skills come through the engine's MCP server, never the CLI's
 * Skill/Read built-ins (which need `Read`, and `Read` reaches the whole disk). The run's `KitView` is bound to its
 * port by the executor (`RunContexts`); the view serves lock-verified text from memory. Every result stays under the
 * CLI's 24 KiB result cap (W0 row 7): `kit_read` pages by lines and hard-wraps any line over 20 KiB.
 */
import { z } from "zod";
import { KitRequestError } from "../../kit";
import { MAX_RESULT_TEXT_BYTES } from "../protocol";
import {
  defineTool,
  type McpTool,
  type RunContexts,
  TOOL_TIMEOUTS,
  type ToolOutput,
} from "../registry";

const encoder = new TextEncoder();
const NO_KIT: ToolOutput = { error: "internal", message: "This run has no skills bound" };

/** `kit_list` and `kit_read` over the views `contexts` binds per run. */
export function createKitTools(contexts: RunContexts): McpTool[] {
  const kitList = defineTool({
    name: "kit_list",
    description:
      "List the skills your role may read: each skill's id and what it covers. Your core skills are already in your " +
      "instructions; read any other with kit_read.",
    input: z.strictObject({}),
    timeoutMs: TOOL_TIMEOUTS.fs,
    async run(_i, ctx) {
      const kit = contexts.of(ctx.port)?.kit;
      if (kit === undefined) return NO_KIT;
      const rows = kit
        .list()
        .map(
          (s) => `- ${s.skill}${s.core ? " (core, in your instructions)" : ""}: ${s.description}`,
        );
      if (rows.length === 0) return { text: "No skills for your role." };
      const out: string[] = [];
      let used = 0;
      for (const r of rows) {
        used += encoder.encode(r).length + 1;
        if (used > MAX_RESULT_TEXT_BYTES - 512) {
          out.push(`[${rows.length - out.length} more skills not shown]`);
          break;
        }
        out.push(r);
      }
      return { text: `Skills (${rows.length}):\n${out.join("\n")}` };
    },
  });

  const kitRead = defineTool({
    name: "kit_read",
    description:
      "Read one skill file by lines: SKILL.md by default, or one of its reference files. Long files come in pages: " +
      "the result says which lines it holds and the fromLine to continue from. A line over 20 KiB is split, marked.",
    input: z.strictObject({
      skill: z.string().min(1).max(160).describe("Skill id from kit_list, e.g. ours/tester-api"),
      file: z
        .string()
        .min(1)
        .max(256)
        .optional()
        .describe("File in the skill folder (default SKILL.md), e.g. references/input.md"),
      fromLine: z.int().min(1).optional().describe("First line to read, 1-based (default 1)"),
    }),
    timeoutMs: TOOL_TIMEOUTS.fs,
    async run(i, ctx) {
      const kit = contexts.of(ctx.port)?.kit;
      if (kit === undefined) return NO_KIT;
      try {
        return { text: kit.read(i.skill, i.file, i.fromLine).text };
      } catch (e) {
        if (e instanceof KitRequestError) return { error: e.code, message: e.message };
        throw e;
      }
    },
  });

  return [kitList, kitRead];
}
