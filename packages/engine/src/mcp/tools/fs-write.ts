/**
 * `fs_write`, `fs_edit` and `fs_delete` (WO12.W8, Phase W §1.14–1.15): thin MCP wrappers over W6's FsPort, which
 * applies the write policy at stage time (read-only, role roots, leases, `refusePath`, text only, content, limits),
 * puts the blob on disk at once and stages it in the order's overlay. Nothing reaches the committed files before
 * `order.complete`, where the reducer checks again and is authoritative. `fs_edit` is atomic: every edit applies to
 * the current text in order, or none does.
 */
import { FILE_LIMITS } from "@ce/contracts";
import { z } from "zod";
import { defineTool, TOOL_TIMEOUTS } from "../registry";
import { failureOutput } from "./fs-read";

const PathArg = z.string().min(1).max(512);
/** Characters never outnumber UTF-8 bytes, so this bounds the text; the port checks the bytes. */
const TextArg = z.string().max(FILE_LIMITS.textBytes);

const fsWrite = defineTool({
  name: "fs_write",
  description:
    "Create or replace a project text file with the given content. Changes are staged for your order and land " +
    "together when it completes. Only paths your role and order may write are accepted.",
  input: z.strictObject({
    path: PathArg.describe("Project path, e.g. src/game/sim.ts"),
    content: TextArg.describe("The whole new file content (UTF-8 text)"),
  }),
  timeoutMs: TOOL_TIMEOUTS.fs,
  async run(i, ctx) {
    ctx.signal.throwIfAborted();
    const r = await ctx.port.write(i.path, i.content);
    if (!r.ok) return failureOutput(r);
    const v = r.value;
    return { text: `${v.created ? "Created" : "Replaced"} ${v.path} (${v.bytes} bytes, staged).` };
  },
});

const fsEdit = defineTool({
  name: "fs_edit",
  description:
    "Replace exact text in a project text file. Each `old` must occur exactly once (or set `all` to replace every " +
    "occurrence). Edits apply in order to the current text, all or none.",
  input: z.strictObject({
    path: PathArg.describe("Project path of an existing text file"),
    edits: z
      .array(
        z.strictObject({
          old: TextArg.min(1).describe("Exact text to replace"),
          new: TextArg.describe("Replacement text"),
          all: z.boolean().optional().describe("Replace every occurrence (default: exactly one)"),
        }),
      )
      .min(1)
      .max(20),
  }),
  timeoutMs: TOOL_TIMEOUTS.fs,
  async run(i, ctx) {
    ctx.signal.throwIfAborted();
    const edits = i.edits.map((e) => ({
      old: e.old,
      new: e.new,
      ...(e.all !== undefined ? { all: e.all } : {}),
    }));
    const r = await ctx.port.edit(i.path, edits);
    if (!r.ok) return failureOutput(r);
    const n = edits.length;
    return {
      text: `Edited ${r.value.path} (${n} edit${n === 1 ? "" : "s"}, now ${r.value.bytes} bytes, staged).`,
    };
  },
});

const fsDelete = defineTool({
  name: "fs_delete",
  description: "Delete a project file. The deletion is staged and lands when your order completes.",
  input: z.strictObject({ path: PathArg.describe("Project path to delete") }),
  timeoutMs: TOOL_TIMEOUTS.fs,
  async run(i, ctx) {
    ctx.signal.throwIfAborted();
    const r = await ctx.port.delete(i.path);
    if (!r.ok) return failureOutput(r);
    return { text: `Deleted ${r.value.path} (staged).` };
  },
});

/** The write tools, for the registry. */
export const FS_WRITE_TOOLS = [fsWrite, fsEdit, fsDelete];
