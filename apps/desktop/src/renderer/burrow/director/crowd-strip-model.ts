/* Pure model of the crowd status strip (Burrow spec section 6): counts by state, "waiting on you" first, and for the
   queued bots the most common wait reason in plain words. No React, no DOM. */
import type { WaitReason } from "@ce/contracts";

/** What the strip needs to know about one bot. The caller maps its richer bot state onto this. */
export type CrowdStatus = "needs-you" | "working" | "queued" | "idle" | "sleeping";

export interface CrowdMember {
  status: CrowdStatus;
  /** Why a queued bot waits. Ignored for every other status. */
  waitReason?: WaitReason;
}

/** The strip's four groups. Idle and sleeping bots both count as napping (they share the nap pile). */
export type StripState = "needs-you" | "working" | "queued" | "napping";

export interface StripSegment {
  state: StripState;
  count: number;
  /** "waiting on you", "working", "queued", "napping". */
  label: string;
  /** The queued bots' most common wait reason in plain words, if any. */
  reason?: string;
  /** The line as written in the spec: "queued 3 (quota)". */
  text: string;
  /** Screen-reader form: "3 queued (quota)". */
  description: string;
}

/** Left to right: needs-you first, then the rest in the order work flows. */
const ORDER: readonly StripState[] = ["needs-you", "working", "queued", "napping"];

const LABEL: Record<StripState, string> = {
  "needs-you": "waiting on you",
  working: "working",
  queued: "queued",
  napping: "napping",
};

/** Plain-language wait reasons (the contract enum is for machines). */
const REASON_LABEL: Record<WaitReason, string> = {
  quota: "quota",
  memory: "low memory",
  crew: "crew full",
  renderer: "renderer busy",
  scope: "area in use",
  dependency: "waiting on others",
};

/** When two reasons are equally common, the one that is more likely to need the user first. */
const REASON_PRIORITY: readonly WaitReason[] = [
  "quota",
  "memory",
  "crew",
  "renderer",
  "scope",
  "dependency",
];

const stateOf = (m: CrowdMember): StripState =>
  m.status === "idle" || m.status === "sleeping" ? "napping" : m.status;

function commonestReason(members: readonly CrowdMember[]): WaitReason | undefined {
  const tally = new Map<WaitReason, number>();
  for (const m of members) {
    if (m.status === "queued" && m.waitReason) {
      tally.set(m.waitReason, (tally.get(m.waitReason) ?? 0) + 1);
    }
  }
  let best: WaitReason | undefined;
  for (const reason of REASON_PRIORITY) {
    const n = tally.get(reason) ?? 0;
    if (n > 0 && n > (best ? (tally.get(best) ?? 0) : 0)) best = reason;
  }
  return best;
}

/** The strip's segments: only groups with at least one bot, needs-you first. */
export function buildStrip(members: readonly CrowdMember[]): StripSegment[] {
  const count: Record<StripState, number> = { "needs-you": 0, working: 0, queued: 0, napping: 0 };
  for (const m of members) count[stateOf(m)] += 1;
  const reason = commonestReason(members);
  return ORDER.filter((state) => count[state] > 0).map((state) => {
    const n = count[state];
    const why = state === "queued" && reason ? REASON_LABEL[reason] : undefined;
    const suffix = why ? ` (${why})` : "";
    return {
      state,
      count: n,
      label: LABEL[state],
      ...(why ? { reason: why } : {}),
      text: `${LABEL[state]} ${n}${suffix}`,
      description: `${n} ${LABEL[state]}${suffix}`,
    };
  });
}

/** How many bots wait on the user. Feeds the window title. */
export function needsYouCount(members: readonly CrowdMember[]): number {
  return members.filter((m) => m.status === "needs-you").length;
}

/** The window title while someone is waiting: "1 waiting on you · Character Engine". */
export function needsYouTitle(count: number, base: string): string {
  if (count <= 0) return base;
  const head = `${count} waiting on you`;
  return base ? `${head} · ${base}` : head;
}
