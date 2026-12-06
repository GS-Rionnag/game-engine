/* Pure model of the phase rail (Burrow spec section 6): the order DAG folded into seven phases, Lore → Case → Words →
   Art → Assemble → Check → Playtest, with counts per phase and the phase the crew is in right now. No React, no DOM.

   Mapping (slot wins, then bot type; the Director's own orders are not part of the plan):

     slot lore                  → Lore       (Archivist)
     slot case                  → Case       (Planner)
     slot dialogue/<id>         → Words      (Scribe)
     slot art/<id>              → Art        (Artist)
     slots board, blueprint,
       tuning                   → Assemble   (Tinker, Tuner)
     slot report                → Check      when the bot is an Inspector (or anything but a Critic)
                                → Playtest   when the bot is a Critic
     no slot                    → by bot type: archivist Lore, planner Case, scribe Words, artist Art, tinker and
                                  tuner Assemble, inspector Check, critic Playtest

   Order states fold into four counts: queued (queued, admitted, interrupted: it will be re-queued), running (running,
   input-required), done (completed) and failed (failed, rejected). Canceled orders left the plan and count nowhere. */
import type { BotType, OrderState } from "@ce/contracts";

export const PHASES = ["lore", "case", "words", "art", "assemble", "check", "playtest"] as const;
export type PhaseId = (typeof PHASES)[number];

/** What the rail needs to know about one order. The caller maps its richer order record onto this. */
export interface PhaseOrder {
  botType: BotType;
  /** The order's work slot (`lore`, `dialogue/<id>`, ...). Optional: the Director's hint may be missing. */
  slot?: string;
  state: OrderState;
}

type PhaseStatus =
  /** Nothing planned in this phase (yet). */
  | "idle"
  /** Orders exist but none is running. */
  | "waiting"
  /** At least one order is running. */
  | "active"
  /** Every order finished. */
  | "done"
  /** Nothing left to run and at least one order failed. */
  | "failed";

export interface PhaseSummary {
  id: PhaseId;
  /** "Lore", "Case", ... */
  label: string;
  /** What the phase is, in plain words. */
  gloss: string;
  queued: number;
  running: number;
  done: number;
  failed: number;
  /** queued + running + done + failed. */
  total: number;
  status: PhaseStatus;
  /** "3 done · 2 running · 1 queued · 1 failed", or "nothing planned yet". Zero counts are left out. */
  counts: string;
}

export interface PhaseRail {
  phases: PhaseSummary[];
  /** The earliest phase with a running order; else the earliest with a queued one; else null (idle, or all settled). */
  current: PhaseId | null;
}

const LABEL: Record<PhaseId, string> = {
  lore: "Lore",
  case: "Case",
  words: "Words",
  art: "Art",
  assemble: "Assemble",
  check: "Check",
  playtest: "Playtest",
};

const GLOSS: Record<PhaseId, string> = {
  lore: "gathering the facts the game stands on",
  case: "planning the mystery",
  words: "writing what the characters say",
  art: "painting the pictures",
  assemble: "putting the game together",
  check: "making sure it holds up",
  playtest: "playing it through",
};

const BY_TYPE: Partial<Record<BotType, PhaseId>> = {
  archivist: "lore",
  planner: "case",
  scribe: "words",
  artist: "art",
  tinker: "assemble",
  tuner: "assemble",
  inspector: "check",
  critic: "playtest",
};

/** The phase one order belongs to, or null for the Director's own orders. */
export function phaseOf(order: Pick<PhaseOrder, "botType" | "slot">): PhaseId | null {
  const root = order.slot?.split("/")[0];
  switch (root) {
    case "lore":
      return "lore";
    case "case":
      return "case";
    case "dialogue":
      return "words";
    case "art":
      return "art";
    case "board":
    case "blueprint":
    case "tuning":
      return "assemble";
    case "report":
      return order.botType === "critic" ? "playtest" : "check";
    default:
      return BY_TYPE[order.botType] ?? null;
  }
}

type Bucket = "queued" | "running" | "done" | "failed";

const BUCKET: Record<OrderState, Bucket | null> = {
  queued: "queued",
  admitted: "queued",
  interrupted: "queued",
  running: "running",
  "input-required": "running",
  completed: "done",
  failed: "failed",
  rejected: "failed",
  canceled: null,
};

function describeCounts(c: Pick<PhaseSummary, "queued" | "running" | "done" | "failed">): string {
  const parts = [
    c.done ? `${c.done} done` : "",
    c.running ? `${c.running} running` : "",
    c.queued ? `${c.queued} queued` : "",
    c.failed ? `${c.failed} failed` : "",
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : "nothing planned yet";
}

function statusOf(
  c: Pick<PhaseSummary, "queued" | "running" | "done" | "failed" | "total">,
): PhaseStatus {
  if (c.running > 0) return "active";
  if (c.queued > 0) return "waiting";
  if (c.failed > 0) return "failed";
  return c.done > 0 ? "done" : "idle";
}

/** Fold the order DAG into the seven phases. Always returns all seven, in order, so the rail never changes shape. */
export function buildPhases(orders: readonly PhaseOrder[]): PhaseRail {
  const tally = new Map<PhaseId, Record<Bucket, number>>(
    PHASES.map((id) => [id, { queued: 0, running: 0, done: 0, failed: 0 }]),
  );
  for (const order of orders) {
    const id = phaseOf(order);
    const bucket = BUCKET[order.state];
    if (id && bucket) {
      const t = tally.get(id);
      if (t) t[bucket] += 1;
    }
  }
  const phases = PHASES.map((id): PhaseSummary => {
    const t = tally.get(id) ?? { queued: 0, running: 0, done: 0, failed: 0 };
    const total = t.queued + t.running + t.done + t.failed;
    return {
      id,
      label: LABEL[id],
      gloss: GLOSS[id],
      ...t,
      total,
      status: statusOf({ ...t, total }),
      counts: describeCounts(t),
    };
  });
  const current =
    phases.find((p) => p.running > 0)?.id ?? phases.find((p) => p.queued > 0)?.id ?? null;
  return { phases, current };
}
