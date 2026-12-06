/**
 * The order state machine (WO11.B2a1): legal transitions, the terminal check, the completion (noop) rule
 * and the duplicate-work guard. Pure: no `node:*`, no timers. Spec §4.2 "Order states"; decisions 5 and 10.
 */
import { type OrderId, type OrderState, type Slot, TERMINAL_ORDER_STATES } from "@ce/contracts";
import { MAX_BOUNCES_PER_SLOT } from "./constants";
import type { OrderRecord, Patch, Workbench } from "./types";

/**
 * Legal next states. `interrupted → queued` is listed but only reachable through the requeue path
 * (`order.requeue` on resume); `running → admitted` is a retry (the lease is kept). The other terminal
 * states have no exits.
 */
export const TRANSITIONS: Record<OrderState, readonly OrderState[]> = {
  queued: ["admitted", "canceled", "failed"],
  admitted: ["running", "queued", "canceled", "interrupted"],
  running: [
    "input-required",
    "completed",
    "failed",
    "canceled",
    "rejected",
    "interrupted",
    "admitted",
  ],
  "input-required": ["running", "canceled", "failed", "interrupted"],
  completed: [],
  failed: [],
  canceled: [],
  rejected: [],
  interrupted: ["queued"],
};

export function isTerminal(s: OrderState): boolean {
  return TERMINAL_ORDER_STATES.includes(s);
}

export class IllegalTransition extends Error {
  constructor(
    readonly orderId: OrderId,
    readonly from: OrderState,
    readonly to: OrderState,
    detail?: string,
  ) {
    super(
      `illegal order transition ${from} → ${to} (order ${orderId})${detail ? `: ${detail}` : ""}`,
    );
    this.name = "IllegalTransition";
  }
}

/**
 * The order in state `to`, or `IllegalTransition`. `via: "requeue"` is the only way out of
 * `interrupted` (to `queued`) and is refused anywhere else.
 */
export function transition(o: OrderRecord, to: OrderState, via?: "requeue"): OrderRecord {
  const from = o.state;
  if (!TRANSITIONS[from].includes(to)) throw new IllegalTransition(o.id, from, to);
  const requeue = from === "interrupted";
  if (requeue && via !== "requeue") {
    throw new IllegalTransition(o.id, from, to, "only order.requeue leaves interrupted");
  }
  if (!requeue && via === "requeue") {
    throw new IllegalTransition(o.id, from, to, "requeue applies to interrupted orders only");
  }
  return { ...o, state: to };
}

export type CompletionCheck = { ok: true } | { ok: false; reason: "empty-without-noop" };

/** A completion must change something (a patch with ops) or say why not (a non-blank `noop`). */
export function checkCompletion(patch?: Patch, noop?: string): CompletionCheck {
  if (patch && patch.ops.length > 0) return { ok: true };
  if (noop !== undefined && noop.trim() !== "") return { ok: true };
  return { ok: false, reason: "empty-without-noop" };
}

export type DupGuard =
  | { kind: "new" }
  | { kind: "attach"; to: OrderId }
  | { kind: "escalate"; failures: number };

/**
 * Duplicate-work guard; the key is the write slot (decision 5). A slot with ≥ 2 failures/bounces
 * escalates (checked first: no new work on it either way); otherwise a new order on a slot that a live
 * (non-terminal) order already writes attaches to the earliest such order that isn't itself attached.
 * Orders that write no slot (critics) are always new.
 */
export function dupGuard(wb: Workbench, slot: Slot | null): DupGuard {
  if (slot === null) return { kind: "new" };
  const failures = wb.failuresBySlot[slot] ?? 0;
  if (failures >= MAX_BOUNCES_PER_SLOT) return { kind: "escalate", failures };
  let live: OrderRecord | undefined;
  for (const o of Object.values(wb.orders)) {
    if (o.slot !== slot || isTerminal(o.state) || o.attachedTo !== undefined) continue;
    if (!live || o.createdSeq < live.createdSeq) live = o;
  }
  return live ? { kind: "attach", to: live.id } : { kind: "new" };
}
