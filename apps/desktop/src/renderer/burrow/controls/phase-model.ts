/* Pure model of the phase rail (Burrow spec section 6): the order DAG folded into seven phases, Questions → Brief →
   Design → Build → Art & Sound → Check → Play-test, with counts per phase and the phase the crew is in right now. No
   React, no DOM. The studio rail is the only rail. It goes by role:

     director, plan "questions"  → Questions   (a question round: running = waiting for you, completed = answered)
     director, plan "brief"      → Brief       (running = waiting for your OK, completed = approved)
     archivist, designer         → Design
     coder, builder, scribe      → Build
     artist, sound               → Art & Sound
     inspector, tester           → Check
     critic                      → Play-test

   The two Director lines are the only orders of the Director that appear. The caller adds one per question round and
   one for the brief (from `questions.asked` / `questions.answered` and `brief.proposed` / `brief.approved`); the model
   itself only counts them. Any other order of the Director, and any role without a phase (the retired mystery roles),
   count nowhere.

   Order states fold into four counts: queued (queued, admitted, interrupted: it will be re-queued), running (running,
   input-required), done (completed) and failed (failed, rejected). Canceled orders left the plan and count nowhere. */
import type { BotType, OrderState } from "@ce/contracts";

export const STUDIO_PHASES = [
  "questions",
  "brief",
  "design",
  "build",
  "art-sound",
  "check",
  "playtest",
] as const;
export type PhaseId = (typeof STUDIO_PHASES)[number];

/** What the rail needs to know about one order. The caller maps its richer order record onto this. */
export interface PhaseOrder {
  botType: BotType;
  /** The Director's two lines on the rail: a question round, or the brief. Absent on every other order. */
  plan?: "questions" | "brief";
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
  /** "Questions", "Brief", ... */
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

interface PhaseDef {
  id: PhaseId;
  label: string;
  /** What the phase is, in plain words. */
  gloss: string;
}

const STUDIO_DEFS: readonly PhaseDef[] = [
  { id: "questions", label: "Questions", gloss: "the crew asks what you want" },
  { id: "brief", label: "Brief", gloss: "agreeing on what we are making" },
  { id: "design", label: "Design", gloss: "planning how the game fits together" },
  { id: "build", label: "Build", gloss: "writing the game itself" },
  { id: "art-sound", label: "Art & Sound", gloss: "making the pictures and sounds" },
  { id: "check", label: "Check", gloss: "making sure it builds and runs" },
  { id: "playtest", label: "Play-test", gloss: "critics play it through" },
];

const STUDIO_BY_TYPE: Partial<Record<BotType, PhaseId>> = {
  archivist: "design",
  designer: "design",
  coder: "build",
  builder: "build",
  scribe: "build",
  artist: "art-sound",
  sound: "art-sound",
  inspector: "check",
  tester: "check",
  critic: "playtest",
};

/** The phase one order belongs to, or null (the Director's other orders, and roles with no phase). */
export function studioPhaseOf(order: Pick<PhaseOrder, "botType" | "plan">): PhaseId | null {
  if (order.botType === "director") return order.plan ?? null;
  return STUDIO_BY_TYPE[order.botType] ?? null;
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

/** The studio's first two phases are the customer's turns, so they say so in words ("waiting for your OK"). */
function studioCounts(
  id: PhaseId,
  c: Pick<PhaseSummary, "queued" | "running" | "done" | "failed">,
): string | null {
  if (id === "questions") {
    const parts = [
      c.done ? `${c.done} answered` : "",
      c.running ? "waiting for your answers" : "",
      c.failed ? `${c.failed} failed` : "",
    ].filter(Boolean);
    return parts.length > 0 ? parts.join(" · ") : null;
  }
  if (id === "brief") {
    if (c.running > 0) return "waiting for your OK";
    if (c.failed > 0) return `${c.failed} failed`;
    return c.done > 0 ? "approved" : null;
  }
  return null;
}

/** Fold the order DAG into the seven phases of the rail. Always returns all seven, in order, so the rail never
 *  changes shape. */
export function buildPhases(orders: readonly PhaseOrder[]): PhaseRail {
  const tally = new Map<PhaseId, Record<Bucket, number>>(
    STUDIO_DEFS.map((d) => [d.id, { queued: 0, running: 0, done: 0, failed: 0 }]),
  );
  for (const order of orders) {
    const id = studioPhaseOf(order);
    const bucket = BUCKET[order.state];
    if (id && bucket) {
      const t = tally.get(id);
      if (t) t[bucket] += 1;
    }
  }
  const phases = STUDIO_DEFS.map((d): PhaseSummary => {
    const t = tally.get(d.id) ?? { queued: 0, running: 0, done: 0, failed: 0 };
    const total = t.queued + t.running + t.done + t.failed;
    return {
      id: d.id,
      label: d.label,
      gloss: d.gloss,
      ...t,
      total,
      status: statusOf({ ...t, total }),
      counts: studioCounts(d.id, t) ?? describeCounts(t),
    };
  });
  const current =
    phases.find((p) => p.running > 0)?.id ?? phases.find((p) => p.queued > 0)?.id ?? null;
  return { phases, current };
}
