/**
 * `build_check` and `strings_extract` (WO12.T17, Phase W+T §1.35, §1.39): MCP tools over the build worker.
 *
 * - **`build_check` is advisory.** It builds the session's view — the committed files with the order's own staged
 *   overlay on top (`FsPort.view`) — in test mode with no dist, and answers diagnostics as text. Its result is
 *   **never** journaled as `build.result` and never feeds a gate: the gate build is the engine's own, after
 *   `order.complete`. The session counts it against its 30 `build_check`s (`buildCheck: true`); timeout 120 s.
 * - **`strings_extract`** (the Inspector) lists the player-facing strings of the view with their `s-<n>` ids;
 *   timeout 60 s.
 *
 * Both keep their text under the CLI's result cap (W0: ≤ 24 KiB) and say when they cut it. Neither records a read.
 */
import type { BuildResult, Diagnostic, StringsReport } from "@ce/contracts";
import { z } from "zod";
import type { BuildView, BuildWorkerClient, StringsOutcome } from "../../build/worker-client";
import { MAX_RESULT_TEXT_BYTES } from "../protocol";
import { defineTool, type McpTool, TOOL_TIMEOUTS, type ToolOutput } from "../registry";
import { failureOutput } from "./fs-read";

/** What the tools need from the engine host (the build worker client, bound by Phase R). */
export interface BuildToolDeps {
  /** A test build of `view`, purpose `advisory`: never a dist, never journaled. */
  advisoryBuild(view: BuildView, signal: AbortSignal): Promise<BuildResult>;
  strings(view: BuildView, signal: AbortSignal): Promise<StringsOutcome>;
}

const BODY_BYTES = MAX_RESULT_TEXT_BYTES - 1024;
const encoder = new TextEncoder();
const bytesOf = (s: string): number => encoder.encode(s).length;

/** `rows` joined by newlines, as many as fit in the body budget; `more` is how many were left out. */
function fit(rows: readonly string[]): { text: string; more: number } {
  let used = 0;
  for (let i = 0; i < rows.length; i++) {
    used += bytesOf(rows[i] ?? "") + 1;
    if (used > BODY_BYTES) return { text: rows.slice(0, i).join("\n"), more: rows.length - i };
  }
  return { text: rows.join("\n"), more: 0 };
}

function diagnosticLine(d: Diagnostic): string {
  const at = d.file
    ? `${d.file}${d.line ? `:${d.line}${d.col ? `:${d.col}` : ""}` : ""}`
    : "(project)";
  const tag = [d.source, d.rule ?? d.code].filter(Boolean).join(" ");
  return `${d.severity} ${at} [${tag}] ${d.message}`;
}

/** The build result as the model reads it. */
export function buildText(r: BuildResult): string {
  const { errors, warnings } = r.counts;
  const head = r.ok
    ? `Build check passed (test build of your staged view): ${warnings} warning(s).`
    : `Build check failed: ${errors} error(s), ${warnings} warning(s).`;
  const rows = r.diagnostics.map(diagnosticLine);
  const body = fit(rows);
  const hidden = body.more + (r.truncated ? errors + warnings - r.diagnostics.length : 0);
  return [
    head,
    ...(body.text ? [body.text] : []),
    ...(hidden > 0 ? [`… ${hidden} more not shown; fix the ones above first.`] : []),
    "Advisory only: the engine runs its own build when this order completes.",
  ].join("\n");
}

/** The strings report as the model reads it: one `id path:line:col "text"` row each. */
function stringsText(r: StringsReport): string {
  const rows = r.strings.map(
    (s) =>
      `${s.id} ${s.path}:${s.line}:${s.col}${s.context ? ` (${s.context})` : ""} ${JSON.stringify(s.text)}`,
  );
  const body = fit(rows);
  const more = body.more + (r.truncated ? 1 : 0);
  return [
    `${r.strings.length}${r.truncated ? "+" : ""} player-facing string(s).`,
    ...(body.text ? [body.text] : []),
    ...(more > 0
      ? [
          `… more strings not shown (${body.more} cut here${r.truncated ? "; the report itself is capped" : ""}).`,
        ]
      : []),
  ].join("\n");
}

export function buildTools(deps: BuildToolDeps): McpTool[] {
  const buildCheck = defineTool({
    name: "build_check",
    description:
      "Build the game as you see it now (committed files plus your staged changes) in test mode and list the " +
      "type, bundle and lint errors. Advisory: it doesn't count as the order's build. At most 30 per run.",
    input: z.strictObject({}),
    timeoutMs: TOOL_TIMEOUTS.build,
    buildCheck: true,
    async run(_i, ctx): Promise<ToolOutput> {
      ctx.signal.throwIfAborted();
      const v = ctx.port.view();
      if (!v.ok) return failureOutput(v);
      const r = await deps.advisoryBuild(v.value, ctx.signal);
      ctx.signal.throwIfAborted();
      return { text: buildText(r) };
    },
  });

  const stringsExtract = defineTool({
    name: "strings_extract",
    description:
      "List the player-facing strings in the game's source (string literals and template text), each with an id " +
      "s-<n>, its file, line and column.",
    input: z.strictObject({}),
    timeoutMs: TOOL_TIMEOUTS.strings,
    async run(_i, ctx): Promise<ToolOutput> {
      ctx.signal.throwIfAborted();
      const v = ctx.port.view();
      if (!v.ok) return failureOutput(v);
      const r = await deps.strings(v.value, ctx.signal);
      ctx.signal.throwIfAborted();
      return r.ok ? { text: stringsText(r.report) } : { error: "internal", message: r.message };
    },
  });

  return [buildCheck, stringsExtract];
}

/** The deps over the build worker client: advisory builds and extracts, aborted with the tool call. */
export function workerBuildToolDeps(
  client: Pick<BuildWorkerClient, "build" | "strings">,
): BuildToolDeps {
  return {
    advisoryBuild: async (view, signal) =>
      (await client.build(view, { mode: "test", purpose: "advisory", signal })).result,
    strings: (view, signal) => client.strings(view, { signal }),
  };
}
