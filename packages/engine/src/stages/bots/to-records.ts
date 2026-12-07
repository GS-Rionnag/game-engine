/**
 * Record mappers (WO12.B5, Phase N §2.2, §2.6): turn one studio role's run (its staged writes, its read set and its
 * validated report) into the Burrow actions that record it. Pure: no I/O, inputs are never mutated. The engine loop
 * calls it inside the run's try (WO12.B10), so `invalid` retries; it adds the memo key itself (noop or not).
 *
 * Error boundary: a mistake by the CALLER (a role that has no studio report) throws
 * `ToRecordsCallerError`; `{ kind: "invalid" }` is for problems in the MODEL's output (it fails its report schema,
 * names an asset it did not write, wrote more files than one order may), which a retry with the reason can fix. A
 * hostile report never throws: it is `invalid`.
 *
 * What a run becomes, in order (the engine applies the actions in sequence, and the follow-up actions only when the
 * commit was accepted: a stale read set reruns the order instead):
 * - a **stale stop** (R1 A5: the executor stopped the run early because files it read changed; its report is the
 *   object `staleStopReport()` made): one `order.complete { orderId, writes, reads, noop, costUsd }` with no report.
 *   The reads are stale, so the commit reducer journals `order.rerun` (the noop only lets a run that staged nothing
 *   reach that check).
 * - `decline` (read first; wins over `noop`): no actions, `{ kind: "declined" }`.
 * - `noop`: one `order.complete { orderId, noop, report, costUsd, memoKey? }` with no writes and no reads.
 * - every other run: `order.complete { orderId, writes?, reads?, report, costUsd, memoKey? }`. `report` is the
 *   validated report without `noop`/`decline` (and, for the Designer, without `meta`, which `design.set` carries).
 * - Designer: then `design.set { design: meta, orderId }`. Physics against the brief's engine is checked there (B4).
 * - Tester: then `tester.report { orderId, report }` (the route is never taken from it; the engine reads the
 *   recorded one).
 * - Archivist: nothing more. Its `cards` stay in `order.report`; the engine renders them into `lore/` through
 *   `files.engine { reason: "lore" }`, which needs blobs this pure function cannot write.
 * - Artist and Sound: nothing more, but every reported asset must be a file the run wrote (staged, not deleted)
 *   unless its source is `uploads` and it lies under `assets/uploads/**` / `sounds/uploads/**` (the customer's own
 *   file). Whether the source was approved is B4's check.
 */
import { foldKey, globCovers, type OrderId, type ProjectPath } from "@ce/contracts";
import type { z } from "zod";
import type { BotReport, BurrowAction, FileWrite, ReadEntry } from "../../burrow/types";
import { REPORT_ROLES, type ReportRole, ROLE_REPORT_SCHEMAS, TesterReport } from "./role-schemas";

/** One order commits at most this many files and records at most this many reads (§2.2). */
export const MAX_ORDER_WRITES = 200;
export const MAX_ORDER_READS = 2000;

/**
 * What `toRecords` made of one run. `invalid` means the MODEL's output cannot be recorded as given: the executor
 * retries with `reason`.
 * @public
 */
export type ToRecordsResult =
  | { kind: "records"; actions: BurrowAction[] }
  | { kind: "declined"; reason: string }
  | { kind: "invalid"; reason: string };

/** `toRecords` was asked about a role that has no studio report (director, critic…). A caller bug. @public */
export class ToRecordsCallerError extends Error {
  constructor(readonly role: string) {
    super(`${role} has no studio report to record`);
    this.name = "ToRecordsCallerError";
  }
}

/** One finished run, as the executor hands it over. @public */
export interface RoleRun {
  role: ReportRole;
  orderId: OrderId;
  /** The run's structured output, not yet validated. */
  report: unknown;
  /** The files the run staged (`done` outcome's `writes`). */
  writes?: readonly FileWrite[];
  reads?: readonly ReadEntry[];
  costUsd: number;
  memoKey?: string;
}

const isReportRole = (r: string): r is ReportRole =>
  (REPORT_ROLES as readonly string[]).includes(r);

/** The noop text of a stale stop's commit (it reruns; the text shows only if the commit somehow was not stale). */
export const STALE_STOP_NOOP = "stopped early: files this order read changed";

/** Reports the executor made for its stale stops: identity only, so no model output can pose as one. */
const staleStops = new WeakSet<object>();

/**
 * A report marking a stale stop (R1 A5): the executor returns it with the overlay's writes and reads. Only an object
 * made here counts; a model's report with the same fields does not.
 */
export function staleStopReport(): BotReport {
  const r: BotReport = { summary: STALE_STOP_NOOP };
  staleStops.add(r);
  return r;
}

/** The first few problems of a failed parse, with their paths, in one line the model can read. */
function describeIssues(issues: readonly z.core.$ZodIssue[]): string {
  return issues
    .slice(0, 3)
    .map((i) => `${i.path.join(".") || "(report)"}: ${i.message}`)
    .join("; ");
}

/** Parses without ever throwing, whatever the report is (a throwing getter or proxy is `invalid`). */
function parse<S extends z.ZodType>(
  schema: S,
  report: unknown,
): { ok: true; data: z.output<S> } | { ok: false; reason: string } {
  try {
    const res = schema.safeParse(report);
    return res.success
      ? { ok: true, data: res.data }
      : { ok: false, reason: describeIssues(res.error.issues) };
  } catch {
    return { ok: false, reason: "the report could not be read" };
  }
}

/** The non-deleted paths a run wrote, folded. */
function writtenKeys(writes: readonly FileWrite[]): Set<string> {
  const keys = new Set<string>();
  for (const w of writes) if (!("deleted" in w)) keys.add(foldKey(w.path));
  return keys;
}

/** Where the customer's own files live: an `uploads` asset must be one of them (§8 B5 review). */
const UPLOAD_ROOTS = ["assets/uploads/**", "sounds/uploads/**"];

const isUpload = (path: ProjectPath): boolean =>
  UPLOAD_ROOTS.some((g) => {
    try {
      return globCovers(g, path);
    } catch {
      return false;
    }
  });

/**
 * Reported assets the run did not write. An `uploads` asset is the customer's, already in the project, so it needs no
 * write — but only under `assets/uploads/**` or `sounds/uploads/**`; anywhere else it must be written like any other.
 */
function unwrittenAssets(
  assets: readonly { path: ProjectPath; source: string }[],
  writes: readonly FileWrite[],
): ProjectPath[] {
  const written = writtenKeys(writes);
  return assets
    .filter((a) => !(a.source === "uploads" && isUpload(a.path)) && !written.has(foldKey(a.path)))
    .map((a) => a.path);
}

/** The `order.complete` of a run that changed files; keys are left out when absent so the journal stays small. */
function complete(
  run: RoleRun,
  report: BotReport,
  writes: readonly FileWrite[] | undefined,
): BurrowAction {
  return {
    t: "order.complete",
    orderId: run.orderId,
    ...(writes === undefined ? {} : { writes: [...writes] }),
    ...(run.reads === undefined ? {} : { reads: [...run.reads] }),
    report,
    costUsd: run.costUsd,
    ...(run.memoKey === undefined ? {} : { memoKey: run.memoKey }),
  };
}

/**
 * Converts one studio run into actions. Throws `ToRecordsCallerError` for a role without a studio report; every
 * problem in the model's output is `invalid`.
 */
export function toRecords(run: RoleRun): ToRecordsResult {
  const role: string = run.role;
  if (!isReportRole(role)) throw new ToRecordsCallerError(role);
  const writes = run.writes ?? [];
  const reads = run.reads ?? [];

  if (typeof run.report === "object" && run.report !== null && staleStops.has(run.report)) {
    return {
      kind: "records",
      actions: [
        {
          t: "order.complete",
          orderId: run.orderId,
          ...(run.writes === undefined ? {} : { writes: [...run.writes] }),
          reads: [...reads],
          noop: STALE_STOP_NOOP,
          costUsd: run.costUsd,
        },
      ],
    };
  }

  if (role === "tester") {
    const parsed = parse(TesterReport, run.report);
    if (!parsed.ok) return { kind: "invalid", reason: parsed.reason };
    const tooMany = sizeProblem(writes, reads);
    if (tooMany) return { kind: "invalid", reason: tooMany };
    const report = parsed.data;
    return {
      kind: "records",
      actions: [
        complete(run, report, run.writes),
        { t: "tester.report", orderId: run.orderId, report },
      ],
    };
  }

  const parsed = parse(ROLE_REPORT_SCHEMAS[role], run.report);
  if (!parsed.ok) return { kind: "invalid", reason: parsed.reason };
  const { noop, decline, ...rest } = parsed.data;
  if (decline !== undefined) return { kind: "declined", reason: decline };
  if (noop !== undefined) {
    return {
      kind: "records",
      actions: [
        {
          t: "order.complete",
          orderId: run.orderId,
          noop,
          report: stripped(rest),
          costUsd: run.costUsd,
          ...(run.memoKey === undefined ? {} : { memoKey: run.memoKey }),
        },
      ],
    };
  }

  const tooMany = sizeProblem(writes, reads);
  if (tooMany) return { kind: "invalid", reason: tooMany };
  if ("assets" in rest && Array.isArray(rest.assets)) {
    const missing = unwrittenAssets(rest.assets, writes);
    if (missing.length > 0) {
      return {
        kind: "invalid",
        reason: `assets not written by this order: ${missing.slice(0, 5).join(", ")}`,
      };
    }
  }

  if ("meta" in rest && rest.meta !== undefined) {
    const { meta, ...head } = rest;
    return {
      kind: "records",
      actions: [
        complete(run, stripped(head), run.writes),
        { t: "design.set", design: meta, orderId: run.orderId },
      ],
    };
  }
  return { kind: "records", actions: [complete(run, stripped(rest), run.writes)] };
}

function sizeProblem(writes: readonly FileWrite[], reads: readonly ReadEntry[]): string | null {
  if (writes.length > MAX_ORDER_WRITES) {
    return `too many files: ${writes.length} (at most ${MAX_ORDER_WRITES} per order)`;
  }
  if (reads.length > MAX_ORDER_READS) {
    return `too many reads: ${reads.length} (at most ${MAX_ORDER_READS} per order)`;
  }
  return null;
}

/** A report without its undefined members, so the journal line and a replayed one are the same value. */
function stripped(report: Record<string, unknown>): BotReport {
  return Object.fromEntries(Object.entries(report).filter(([, v]) => v !== undefined));
}
