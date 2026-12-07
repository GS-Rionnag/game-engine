import {
  type Diagnostic,
  type DiagnosticSource,
  FILE_LIMITS,
  type LintRule,
  ProjectPath,
} from "@ce/contracts";

/**
 * One place that turns tool output into a contract `Diagnostic` (N §8 N2): a location outside the project (kit d.ts,
 * a virtual module, a lib file, an invalid name) drops file, line and column and keeps the message, so a stray
 * location never fails `BuildResult` parsing. Messages are capped at the contract's 500 characters.
 */

const MAX_MESSAGE = 500;
const MAX_LINE = 1_000_000;

export interface DiagnosticInput {
  source: DiagnosticSource;
  severity?: "error" | "warning";
  message: string;
  /** Any file name; kept only when it is a project path. */
  file?: string;
  /** 1-based. */
  line?: number;
  /** 1-based. */
  col?: number;
  code?: string;
  rule?: LintRule;
}

/** A project path, or undefined for anything else (kit files, `ce:*` modules, absolute paths). */
export function projectFile(name: string | undefined): string | undefined {
  if (name === undefined || name === "") return undefined;
  return ProjectPath.safeParse(name).success ? name : undefined;
}

const intIn = (n: number | undefined, max: number): number | undefined =>
  n !== undefined && Number.isInteger(n) && n >= 1 && n <= max ? n : undefined;

export function diagnostic(d: DiagnosticInput): Diagnostic {
  const file = projectFile(d.file);
  const line = file === undefined ? undefined : intIn(d.line, MAX_LINE);
  const col = line === undefined ? undefined : intIn(d.col, FILE_LIMITS.textBytes);
  const text = d.message.trim() || "Unknown problem";
  const out: Diagnostic = {
    source: d.source,
    severity: d.severity ?? "error",
    message: text.length > MAX_MESSAGE ? `${text.slice(0, MAX_MESSAGE - 1)}…` : text,
  };
  if (file !== undefined) out.file = file;
  if (line !== undefined) out.line = line;
  if (col !== undefined) out.col = col;
  if (d.code !== undefined) out.code = d.code.slice(0, 24);
  if (d.rule !== undefined) out.rule = d.rule;
  return out;
}

/** Errors first, then file (none last), line, column, message: the order `build.check` reports. */
export function sortDiagnostics(ds: readonly Diagnostic[]): Diagnostic[] {
  const rank = (d: Diagnostic) => (d.severity === "error" ? 0 : 1);
  return [...ds].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      (a.file === undefined ? 1 : 0) - (b.file === undefined ? 1 : 0) ||
      (a.file ?? "").localeCompare(b.file ?? "") ||
      (a.line ?? 0) - (b.line ?? 0) ||
      (a.col ?? 0) - (b.col ?? 0) ||
      a.message.localeCompare(b.message),
  );
}
