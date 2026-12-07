/**
 * Crash recovery (WO11.B2c3, spec §4.7 "Durability"). The journal is the source of truth: a restarted
 * app sweeps its orphaned processes, folds the journal and continues the build from there.
 *
 * - **In-flight orders.** Every order the journal leaves `admitted`, `running` or `input-required` had a
 *   run (or a pending answer) that died with the old process. Those orders, and any the journal already
 *   left `interrupted` (a crash between a pause's `order.end interrupted` and its `order.requeue`), are
 *   listed in `requeue`, oldest first. The engine journals `order.end interrupted` (where needed) and
 *   `order.requeue` for each, so they queue again and re-run on the next pump.
 * - **Memoised results.** A requeued order goes through the normal run path, which looks the result up
 *   by `memoKey(promptFile, model, effort, inputSlice)` first: a hit completes the order with the stored
 *   outcome and spawns nothing. A requeued order's input slice is what it was before the crash (its
 *   reads haven't moved), so a run that finished but whose completion never reached the journal costs
 *   nothing to recover.
 * - **Pins.** `build.start` pins each bot type's prompt-file hash and the CLI version of each provider
 *   (`cliVersions`). A bot type that gained or lost a hash counts as changed.
 *
 *   **What replay means (WO12.B8).** The results of a changed role were made with prompts (or a CLI) the app no
 *   longer ships. Replay goes by path: the plan's `replay` lists the orders to re-run, in completion order. It starts
 *   with every completed order whose role's prompt changed (all of them when a CLI version changed), then adds each
 *   later completed order whose read set includes a path an order already in the list wrote (a file read of that
 *   path, or a tree read whose glob covers it; deletions count as writes), transitively. An order's writes are the
 *   ones of its accepted commit: the last `order.complete` record it has (earlier ones were stale and re-ran).
 *   `replayFrom` is the first of them. `reconcile` only finds them; the caller decides whether to replay (the engine
 *   reports it from `resume`).
 * - **Orphans.** `prepareResume` sweeps the PID ledger first: it kills only trees that the ledger
 *   recorded and whose OS start time still matches (see `pid-ledger.ts`), then reads the journal.
 */
import { foldKey, type OrderId, type OrderState, PathGlob } from "@ce/contracts";
import { readJournal } from "./journal";
import type { PidLedger, ProcessProbe } from "./pid-ledger";
import { fold } from "./state";
import type { BurrowConfig, JournalRecord, OrderRecord, ReadEntry, Workbench } from "./types";

/** The pins of a build: prompt-file hash per bot type, and the CLI version. @public */
export type BurrowPins = BurrowConfig["pins"];

/** What a restarted engine does with a journal. */
export interface ResumePlan {
  /** Orders to re-queue, oldest first (`interrupted` ones need only the `order.requeue`). */
  requeue: OrderId[];
  /** The first completed order made with a changed prompt or CLI: replay from here. */
  replayFrom?: OrderId;
  /** Every order to re-run, in completion order (starts with `replayFrom`); see the module comment. */
  replay?: OrderId[];
}

/** The folded workbench and the plan for it. */
export interface Reconciliation extends ResumePlan {
  wb: Workbench;
}

/** States whose run or answer died with the old process. */
const IN_FLIGHT: ReadonlySet<OrderState> = new Set([
  "admitted",
  "running",
  "input-required",
  "interrupted",
]);

/**
 * A journal this engine can't resume: it was written before the CLI versions were pinned per provider (a build from
 * before Phase N's studio path, whose `build.start` has only the old single `cliVersion`).
 */
export class UnsupportedBuildError extends Error {
  constructor(detail: string) {
    super(`unsupported old build: ${detail}`);
    this.name = "UnsupportedBuildError";
  }
}

/** The pinned CLI versions, or `UnsupportedBuildError` when the pins have none (an old journal). */
function cliVersionsOf(pins: BurrowPins, whose: string): Record<string, string | undefined> {
  const v = (pins as { cliVersions?: unknown }).cliVersions;
  if (typeof v !== "object" || v === null || Array.isArray(v)) {
    throw new UnsupportedBuildError(`${whose} pins have no cliVersions; start a new build`);
  }
  return v as Record<string, string | undefined>;
}

/** Whether the CLI changed: every provider pinned on either side is compared. */
function cliChanged(then: BurrowPins, now: BurrowPins): boolean {
  const a = cliVersionsOf(then, "the journal's");
  const b = cliVersionsOf(now, "the app's");
  const providers = new Set(["claude", ...Object.keys(a), ...Object.keys(b)]);
  return [...providers].some((p) => a[p] !== b[p]);
}

/** Bot types whose pinned prompt hash differs (present on one side only counts). `"*"` = all. */
function changedTypes(then: BurrowPins, now: BurrowPins): Set<string> | "*" {
  if (cliChanged(then, now)) return "*";
  const changed = new Set<string>();
  for (const t of new Set([...Object.keys(then.promptHashes), ...Object.keys(now.promptHashes)])) {
    if (then.promptHashes[t] !== now.promptHashes[t]) changed.add(t);
  }
  return changed;
}

// ── Replay by path ───────────────────────────────────────────────────────────────────────

/** Whether a read set read anything in `written` (folded paths): a file entry on one, or a tree covering one. */
function readsAny(readSet: readonly ReadEntry[], written: ReadonlySet<string>): boolean {
  if (written.size === 0) return false;
  // Each tree glob is parsed once per order, not once per written path.
  const trees: { key: string; subtree: boolean }[] = [];
  for (const e of readSet) {
    if (e.kind === "file") {
      if (written.has(foldKey(e.path))) return true;
    } else if (PathGlob.safeParse(e.glob).success) {
      const subtree = e.glob.endsWith("/**");
      trees.push({ key: foldKey(subtree ? e.glob.slice(0, -3) : e.glob), subtree });
    }
  }
  for (const t of trees) {
    for (const p of written) {
      if (p === t.key || (t.subtree && p.startsWith(`${t.key}/`))) return true;
    }
  }
  return false;
}

/**
 * The orders that ended completed, in the order of their accepted commit, each with the folded paths it
 * wrote. An order that re-ran after a stale commit has several `order.complete` records: the last one is accepted.
 */
function acceptedCommits(
  wb: Workbench,
  records: readonly JournalRecord[],
): { order: OrderRecord; wrote: Set<string> }[] {
  const last = new Map<OrderId, { at: number; wrote: Set<string> }>();
  records.forEach((r, at) => {
    if (!("a" in r) || r.a.t !== "order.complete") return;
    last.set(r.a.orderId, { at, wrote: new Set((r.a.writes ?? []).map((w) => foldKey(w.path))) });
  });
  const out: { at: number; order: OrderRecord; wrote: Set<string> }[] = [];
  for (const [id, c] of last) {
    const order = wb.orders[id];
    if (order?.state === "completed") out.push({ at: c.at, order, wrote: c.wrote });
  }
  return out.sort((a, b) => a.at - b.at);
}

/** The orders a resumed build re-runs (see the module comment); empty when nothing is invalidated. */
function replayOf(
  wb: Workbench,
  records: readonly JournalRecord[],
  changed: Set<string> | "*",
): OrderId[] {
  const rerun: OrderId[] = [];
  const rewritten = new Set<string>();
  for (const { order, wrote } of acceptedCommits(wb, records)) {
    const seed = changed === "*" || changed.has(order.botType);
    if (!seed && !readsAny(order.reads ?? [], rewritten)) continue;
    rerun.push(order.id);
    for (const p of wrote) rewritten.add(p);
  }
  return rerun;
}

/** The plan for an already-folded workbench (`records` gives the completion order). */
export function planResume(
  wb: Workbench,
  records: readonly JournalRecord[],
  pins: BurrowPins,
): ResumePlan {
  const requeue =
    wb.status === "running"
      ? Object.values(wb.orders)
          .filter((o) => IN_FLIGHT.has(o.state))
          .sort((a, b) => a.createdSeq - b.createdSeq)
          .map((o) => o.id)
      : [];
  const changed = changedTypes(wb.config.pins, pins);
  if (changed !== "*" && changed.size === 0) return { requeue };
  const replay = replayOf(wb, records, changed);
  const [replayFrom] = replay;
  return replayFrom === undefined ? { requeue } : { requeue, replayFrom, replay };
}

/** Folds a journal and plans its resume against the app's current `pins`. */
export function reconcile(records: readonly JournalRecord[], pins: BurrowPins): Reconciliation {
  const wb = fold(records);
  return { wb, ...planResume(wb, records, pins) };
}

/** A restart's startup work: the orphan sweep, then the journal and its plan. */
export async function prepareResume(opts: {
  journalPath: string;
  pidLedger: Pick<PidLedger, "sweep">;
  probe: ProcessProbe;
  pins: BurrowPins;
}): Promise<
  Reconciliation & {
    records: JournalRecord[];
    tornTail: boolean;
    swept: { killed: number[]; skipped: number[] };
  }
> {
  const swept = await opts.pidLedger.sweep(opts.probe);
  const { records, tornTail } = await readJournal(opts.journalPath);
  return { ...reconcile(records, opts.pins), records, tornTail, swept };
}
