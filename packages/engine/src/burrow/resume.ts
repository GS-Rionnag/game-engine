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
 * - **Pins.** `build.start` pins each bot type's prompt-file hash and the CLI version. When the current
 *   pins differ, `replayFrom` is the first completed order (in journal order) whose bot type's prompt
 *   hash changed — any completed order when the CLI version changed. A bot type that gained or lost a
 *   hash counts as changed.
 *
 *   **What replay means.** The results from `replayFrom` on were made with prompts (or a CLI) the app no
 *   longer ships. Replay re-runs `replayFrom` and every later completed order whose inputs depend on it
 *   (it reads, directly or transitively, a slot a re-run order writes); results from before
 *   `replayFrom`, and later ones that depend on none of the re-run slots, stay as they are. `reconcile`
 *   only finds the point; the caller decides whether to replay (the engine reports it from `resume`).
 * - **Orphans.** `prepareResume` sweeps the PID ledger first: it kills only trees that the ledger
 *   recorded and whose OS start time still matches (see `pid-ledger.ts`), then reads the journal.
 */
import type { OrderId, OrderState } from "@ce/contracts";
import { readJournal } from "./journal";
import type { PidLedger, ProcessProbe } from "./pid-ledger";
import { fold } from "./state";
import type { BurrowConfig, JournalRecord, Workbench } from "./types";

/** The pins of a build: prompt-file hash per bot type, and the CLI version. @public */
export type BurrowPins = BurrowConfig["pins"];

/** What a restarted engine does with a journal. */
export interface ResumePlan {
  /** Orders to re-queue, oldest first (`interrupted` ones need only the `order.requeue`). */
  requeue: OrderId[];
  /** The first completed order made with a changed prompt or CLI: replay from here. */
  replayFrom?: OrderId;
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

/** Bot types whose pinned prompt hash differs (present on one side only counts). `"*"` = all. */
function changedTypes(then: BurrowPins, now: BurrowPins): Set<string> | "*" {
  if (then.cliVersion !== now.cliVersion) return "*";
  const changed = new Set<string>();
  for (const t of new Set([...Object.keys(then.promptHashes), ...Object.keys(now.promptHashes)])) {
    if (then.promptHashes[t] !== now.promptHashes[t]) changed.add(t);
  }
  return changed;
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
  for (const r of records) {
    if (!("a" in r) || r.a.t !== "order.complete") continue;
    const o = wb.orders[r.a.orderId];
    // A completion can fail (a patch conflict): only orders that ended completed hold results.
    if (o?.state !== "completed") continue;
    if (changed === "*" || changed.has(o.botType)) return { requeue, replayFrom: o.id };
  }
  return { requeue };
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
