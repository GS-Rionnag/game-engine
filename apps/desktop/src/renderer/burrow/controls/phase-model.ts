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
   input-required), done (completed) and failed (failed, rejected). Canceled orders left the plan and count nowhere.

   The studio rail (a second list of seven, used when the build is a studio build): Questions → Brief → Design → Build →
   Art & Sound → Check → Play-test. It ignores work slots and goes by role:

     director, slot "questions"  → Questions   (a question round: running = waiting for you, completed = answered)
     director, slot "brief"      → Brief       (running = waiting for your OK, completed = approved)
     archivist, designer         → Design
     coder, builder, scribe      → Build
     artist, sound               → Art & Sound
     inspector, tester           → Check
     critic                      → Play-test

   The two Director lines are the only orders of the Director that appear. The caller adds one per question round and
   one for the brief (from `questions.asked` / `questions.answered` and `brief.proposed` / `brief.approved`); the model
   itself only counts them.

   WHICH RAIL: `buildPhases(orders, { studio })`. The caller passes `studio` when it knows (`config.studio`, or any studio
   event seen, such as `questions.asked`). Without it the rail decides from the orders: a studio-only role
   (designer, coder, sound, builder, tester) or a Director "questions" / "brief" line means studio; everything else is a
   mystery build, whose rail and behaviour are exactly as before. */
import type { BotType, OrderState } from "@ce/contracts";

export const PHASES = ["lore", "case", "words", "art", "assemble", "check", "playtest"] as const;
export const STUDIO_PHASES = [
  "questions",
  "brief",
  "design",
  "build",
  "art-sound",
  "check",
  "playtest",
] as const;
export type PhaseId = (typeof PHASES)[number] | (typeof STUDIO_PHASES)[number];
export type RailKind = "mystery" | "studio";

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

interface PhaseDef {
  id: PhaseId;
  label: string;
  /** What the phase is, in plain words. */
  gloss: string;
}

const MYSTERY_DEFS: readonly PhaseDef[] = [
  { id: "lore", label: "Lore", gloss: "gathering the facts the game stands on" },
  { id: "case", label: "Case", gloss: "planning the mystery" },
  { id: "words", label: "Words", gloss: "writing what the characters say" },
  { id: "art", label: "Art", gloss: "painting the pictures" },
  { id: "assemble", label: "Assemble", gloss: "putting the game together" },
  { id: "check", label: "Check", gloss: "making sure it holds up" },
  { id: "playtest", label: "Playtest", gloss: "playing it through" },
];

const STUDIO_DEFS: readonly PhaseDef[] = [
  { id: "questions", label: "Questions", gloss: "the crew asks what you want" },
  { id: "brief", label: "Brief", gloss: "agreeing on what we are making" },
  { id: "design", label: "Design", gloss: "planning how the game fits together" },
  { id: "build", label: "Build", gloss: "writing the game itself" },
  { id: "art-sound", label: "Art & Sound", gloss: "making the pictures and sounds" },
  { id: "check", label: "Check", gloss: "making sure it builds and runs" },
  { id: "playtest", label: "Play-test", gloss: "critics play it through" },
];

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

/** Roles only a studio build has (the mystery roster never uses them). */
const STUDIO_ONLY_ROLES: ReadonlySet<BotType> = new Set([
  "designer",
  "coder",
  "sound",
  "builder",
  "tester",
]);

/** The Director's two lines on the studio rail: a question round and the brief. */
const isPlanLine = (o: Pick<PhaseOrder, "botType" | "slot">) =>
  o.botType === "director" && (o.slot === "questions" || o.slot === "brief");

/** The studio phase one order belongs to, or null (the Director's other orders, and roles with no studio phase). */
export function studioPhaseOf(order: Pick<PhaseOrder, "botType" | "slot">): PhaseId | null {
  if (order.botType === "director") {
    if (order.slot === "questions") return "questions";
    if (order.slot === "brief") return "brief";
    return null;
  }
  return STUDIO_BY_TYPE[order.botType] ?? null;
}

/** Which rail to draw. `studio` is the caller's word when it has one (`config.studio`, or any studio event seen);
 *  without it, a studio-only role or a Director plan line in the orders means studio. Mystery builds have neither. */
export function railKindOf(
  orders: readonly Pick<PhaseOrder, "botType" | "slot">[],
  opts: { studio?: boolean } = {},
): RailKind {
  if (opts.studio !== undefined) return opts.studio ? "studio" : "mystery";
  return orders.some((o) => STUDIO_ONLY_ROLES.has(o.botType) || isPlanLine(o))
    ? "studio"
    : "mystery";
}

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

/** Fold the order DAG into the seven phases of the right rail (see the header: which rail). Always returns all seven,
 *  in order, so the rail never changes shape. */
export function buildPhases(
  orders: readonly PhaseOrder[],
  opts: { studio?: boolean } = {},
): PhaseRail {
  const studio = railKindOf(orders, opts) === "studio";
  const defs = studio ? STUDIO_DEFS : MYSTERY_DEFS;
  const of = studio ? studioPhaseOf : phaseOf;
  const tally = new Map<PhaseId, Record<Bucket, number>>(
    defs.map((d) => [d.id, { queued: 0, running: 0, done: 0, failed: 0 }]),
  );
  for (const order of orders) {
    const id = of(order);
    const bucket = BUCKET[order.state];
    if (id && bucket) {
      const t = tally.get(id);
      if (t) t[bucket] += 1;
    }
  }
  const phases = defs.map((d): PhaseSummary => {
    const t = tally.get(d.id) ?? { queued: 0, running: 0, done: 0, failed: 0 };
    const total = t.queued + t.running + t.done + t.failed;
    return {
      id: d.id,
      label: d.label,
      gloss: d.gloss,
      ...t,
      total,
      status: statusOf({ ...t, total }),
      counts: (studio ? studioCounts(d.id, t) : null) ?? describeCounts(t),
    };
  });
  const current =
    phases.find((p) => p.running > 0)?.id ?? phases.find((p) => p.queued > 0)?.id ?? null;
  return { phases, current };
}
