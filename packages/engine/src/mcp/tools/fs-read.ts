/**
 * `fs_read`, `fs_list` and `fs_search` (WO12.W7, Phase W §1.16–1.17): thin MCP wrappers over W6's FsPort, which owns
 * the read set, staleness, path checks and the literal search. This layer only shapes text for the model and keeps
 * every result under the CLI's output cap (W0 row 7: ≤ 24 KiB of text; past the cap the CLI swaps the result for an
 * error and a file on disk). `fs_read` pages by lines; listings and searches truncate by bytes and say so.
 *
 * Staleness: every port call first checks the order's read set against the committed files, engine writes included,
 * so a reader whose file moved gets `stale` (and the session marks itself stale).
 */
import { z } from "zod";
import type { FsFailure } from "../../project/fs-port";
import { MAX_RESULT_TEXT_BYTES } from "../protocol";
import { defineTool, TOOL_TIMEOUTS, type ToolOutput } from "../registry";

/** Lines per `fs_read` page at most. */
const MAX_LINES = 2000;
/** Room left under the result cap for the header and the continuation note. */
const BODY_BYTES = MAX_RESULT_TEXT_BYTES - 1024;
/** A path argument: the port validates it; this only bounds it. */
const PathArg = z.string().min(1).max(512);

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const bytesOf = (s: string): number => encoder.encode(s).length;

/** A port refusal as a tool refusal (the port's messages are written for the bot). */
export function failureOutput(f: FsFailure): ToolOutput {
  return { error: f.code, message: f.message };
}

/** `text` cut to at most `max` UTF-8 bytes, never inside a code point. */
function cutBytes(text: string, max: number): string {
  const all = encoder.encode(text);
  if (all.length <= max) return text;
  let keep = max;
  while (keep > 0 && ((all[keep] ?? 0) & 0xc0) === 0x80) keep--;
  return decoder.decode(all.subarray(0, keep));
}

/** How many of `rows` (each joined by "\n") fit in `budget` bytes. */
function fitRows(rows: readonly string[], budget: number): number {
  let used = 0;
  for (let i = 0; i < rows.length; i++) {
    used += bytesOf(rows[i] ?? "") + 1;
    if (used > budget) return i;
  }
  return rows.length;
}

/** A file's lines: a final newline ends the last line rather than starting an empty one. */
function splitLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

const fsRead = defineTool({
  name: "fs_read",
  description:
    "Read a project text file by lines. Long files come in pages: the result says which lines it holds and the " +
    "offset to continue from. Reading a file records the version you saw; if it changes before you finish, your " +
    "calls answer `stale`.",
  input: z.strictObject({
    path: PathArg.describe("Project path, e.g. src/game/sim.ts"),
    offset: z.int().min(1).optional().describe("First line to read, 1-based (default 1)"),
    limit: z
      .int()
      .min(1)
      .max(MAX_LINES)
      .optional()
      .describe(`Lines to read (default and max ${MAX_LINES})`),
  }),
  timeoutMs: TOOL_TIMEOUTS.fs,
  async run(i, ctx) {
    ctx.signal.throwIfAborted();
    const r = await ctx.port.read(i.path);
    ctx.signal.throwIfAborted();
    if (!r.ok) return failureOutput(r);
    const f = r.value;
    const lines = splitLines(f.text);
    const first = i.offset ?? 1;
    const head = `${f.path} (version ${f.version}${f.staged ? ", your staged copy" : ""}, ${lines.length} lines, ${f.bytes} bytes)`;
    if (lines.length === 0) return { text: `${head}\n[empty file]` };
    if (first > lines.length) {
      return {
        error: "invalid-input",
        message: `offset ${first} is past the end of "${f.path}" (${lines.length} lines)`,
      };
    }
    const page = lines.slice(first - 1, first - 1 + (i.limit ?? MAX_LINES));
    let shown = fitRows(page, BODY_BYTES);
    let body: string;
    let cutLine = false;
    if (shown === 0) {
      // One line longer than the whole budget: show its start.
      body = cutBytes(page[0] ?? "", BODY_BYTES);
      shown = 1;
      cutLine = true;
    } else {
      body = page.slice(0, shown).join("\n");
    }
    const last = first + shown - 1;
    const notes: string[] = [];
    if (cutLine) notes.push(`[line ${first} is too long to show whole; only its start is shown]`);
    if (last < lines.length) {
      notes.push(
        `[lines ${last + 1}–${lines.length} not shown; call fs_read with offset ${last + 1}]`,
      );
    }
    const range = `lines ${first}–${last}`;
    return { text: [`${head}, ${range}:`, body, ...notes].join("\n") };
  },
});

const fsList = defineTool({
  name: "fs_list",
  description:
    "List the project's files (yours staged included) under a folder, or the whole project. Shows path, bytes and " +
    "version.",
  input: z.strictObject({
    under: PathArg.optional().describe(
      "Folder to list, e.g. src/game (default: the whole project)",
    ),
  }),
  timeoutMs: TOOL_TIMEOUTS.fs,
  async run(i, ctx) {
    ctx.signal.throwIfAborted();
    const r = await ctx.port.list(i.under ?? null);
    if (!r.ok) return failureOutput(r);
    const where = i.under === undefined ? "in the project" : `under ${i.under}`;
    if (r.value.length === 0) return { text: `No files ${where}.` };
    const rows = r.value.map(
      (f) => `${f.path}\t${f.bytes} B\tv${f.version}${f.staged ? "\tstaged" : ""}`,
    );
    const shown = fitRows(rows, BODY_BYTES);
    const out = [`${r.value.length} files ${where}:`, ...rows.slice(0, shown)];
    if (shown < rows.length) {
      out.push(
        `[${rows.length - shown} more not shown: the list is too long; list a narrower folder]`,
      );
    }
    return { text: out.join("\n") };
  },
});

const fsSearch = defineTool({
  name: "fs_search",
  description:
    "Find literal text (not a regex) in the project's text files. Answers up to 100 hits as path:line: text.",
  input: z.strictObject({
    text: z.string().min(1).max(200).describe("Literal text to find"),
    under: PathArg.optional().describe("Only search under this folder"),
    caseSensitive: z.boolean().optional().describe("Match case (default: no)"),
  }),
  timeoutMs: TOOL_TIMEOUTS.fs,
  async run(i, ctx) {
    ctx.signal.throwIfAborted();
    const r = await ctx.port.search(i.text, {
      under: i.under ?? null,
      ...(i.caseSensitive !== undefined ? { caseSensitive: i.caseSensitive } : {}),
    });
    if (!r.ok) return failureOutput(r);
    const { hits, truncated } = r.value;
    if (hits.length === 0) return { text: "No matches." };
    const rows = hits.map((h) => `${h.path}:${h.line}: ${h.text}`);
    const shown = fitRows(rows, BODY_BYTES);
    const out = [`${hits.length}${truncated ? "+" : ""} matches:`, ...rows.slice(0, shown)];
    if (shown < rows.length) {
      out.push(
        `[truncated: ${rows.length - shown} more matches did not fit; search under a narrower folder or for longer text]`,
      );
    }
    if (truncated) out.push("[the search stopped at 100 matches; narrow it to see the rest]");
    return { text: out.join("\n") };
  },
});

/** The read tools, for the registry. */
export const FS_READ_TOOLS = [fsRead, fsList, fsSearch];
