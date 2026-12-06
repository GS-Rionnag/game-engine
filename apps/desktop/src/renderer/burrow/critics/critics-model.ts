/**
 * Pure logic for the critics' corner (Burrow design 3.1 "Critics", 6 "In the Burrow"). No React, no DOM: where the
 * critics stand around the thumbnail, which bubbles each phase shows, how a vote or a stance reads as a reaction,
 * which Polaroids are on screen, the hand-drawn red circle, the hidden-until-done tallies and the grumbles meter.
 * `CriticsCorner.tsx` and `Polaroid.tsx` are thin shells around this.
 */
import {
  type EvidenceRef,
  type FindingCategory,
  type FindingRecord,
  type Persona,
  SEVERITY_RANK,
  type Severity,
  type ShotRegion,
} from "@ce/contracts";
import { rng } from "../bots/bot-look";

export type CriticsPhase = "playing" | "filing" | "voting" | "cross-exam" | "done";
export type Stance = "agree" | "disagree" | "unsure";
/** The glyphs a bubble can wear. "steam" is the puff on escalation. */
export type Reaction = "thumbs-up" | "frown" | "steam" | "unsure";

export interface CriticSpec {
  botId: string;
  persona: Persona;
  name: string;
  variant: number;
}
export interface Vote {
  findingId: string;
  persona: Persona;
  severity: Severity;
}
export interface Position {
  findingId: string;
  persona: Persona;
  stance: Stance;
}

export interface Slot {
  /** Percent of the stage width / height. */
  x: number;
  y: number;
}

const round1 = (n: number) => Math.round(n * 10) / 10;
const rank = (s: Severity) => SEVERITY_RANK[s];
const live = (f: FindingRecord) => f.status !== "dropped";

// ---------------------------------------------------------------------------------------------------------------
// Where everybody stands

/** The huddle: a horseshoe under the thumbnail, from the left flank round the bottom to the right flank. */
const HUDDLE = { cx: 50, cy: 50, rx: 42, ry: 40, from: 162, to: 18 } as const;

/** A critic's feet, in percent of the stage. Index order is left to right; one critic stands bottom centre. */
export function layoutCritics(count: number): Slot[] {
  if (count <= 0) return [];
  return Array.from({ length: count }, (_, i) => {
    const t = count === 1 ? 0.5 : i / (count - 1);
    const a = ((HUDDLE.from + (HUDDLE.to - HUDDLE.from) * t) * Math.PI) / 180;
    return {
      x: round1(HUDDLE.cx + HUDDLE.rx * Math.cos(a)),
      y: round1(HUDDLE.cy + HUDDLE.ry * Math.sin(a)),
    };
  });
}

/** "chaos-gremlin" → "Chaos Gremlin" (the Bot picks its badge from this label). */
export function personaLabel(persona: Persona): string {
  return persona
    .split("-")
    .filter(Boolean)
    .map((w) => w[0]?.toUpperCase() + w.slice(1))
    .join(" ");
}

// ---------------------------------------------------------------------------------------------------------------
// Severity votes and reactions

/** The median of a set of severities. Ties between two middles go to the more severe (it is then cross-examined). */
export function medianSeverity(severities: readonly Severity[]): Severity | null {
  if (severities.length === 0) return null;
  const sorted = [...severities].sort((a, b) => rank(a) - rank(b));
  return sorted[Math.floor(sorted.length / 2)] ?? null;
}

/** A vote against the severity the filer gave: higher = escalation (steam), lower = a frown, equal = thumbs-up. */
export function reactionForVote(filed: Severity, voted: Severity): Reaction {
  if (rank(voted) > rank(filed)) return "steam";
  if (rank(voted) < rank(filed)) return "frown";
  return "thumbs-up";
}

/** A stance in cross-examination. Disagreeing from above the others' median is an escalation (steam); any other
 *  disagreement frowns; agreeing thumbs-up; unsure is a question mark. */
export function reactionForPosition(
  stance: Stance,
  own?: Severity | null,
  othersMedian?: Severity | null,
): Reaction {
  if (stance === "agree") return "thumbs-up";
  if (stance === "unsure") return "unsure";
  return own && othersMedian && rank(own) > rank(othersMedian) ? "steam" : "frown";
}

// ---------------------------------------------------------------------------------------------------------------
// Bubbles per phase

export interface CornerBubble {
  /** Stable across renders: a new id is a new bubble (it pops in, the old one leaves). */
  id: string;
  botId: string;
  kind: "quip" | "vote" | "position";
  findingId: string;
  text: string;
  reaction: Reaction | null;
  /** 0 = in front; 1 = the one behind it (vote / position bubbles overlap a little). */
  stack: number;
}

/** At most this many quips are open at once (round 1 runs ≤ 3 critics in parallel). */
export const MAX_QUIPS = 3;
/** Vote and position bubbles per critic: the newest two overlap. */
const MAX_STACK = 2;

export interface BubbleInput {
  phase: CriticsPhase;
  critics: readonly CriticSpec[];
  findings: readonly FindingRecord[];
  votes?: readonly Vote[];
  positions?: readonly Position[];
}

function positionText(stance: Stance, id: string): string {
  if (stance === "agree") return `Backs ${id}`;
  if (stance === "disagree") return `Disputes ${id}`;
  return `Unsure on ${id}`;
}

/** What the huddle says right now. Playing and done are silent: the verdicts then live in the tallies. Votes show
 *  that a ballot was cast and how the critic feels about it, never the severity itself (tallies stay hidden). */
export function bubblesFor({
  phase,
  critics,
  findings,
  votes = [],
  positions = [],
}: BubbleInput): CornerBubble[] {
  const byId = new Map(findings.map((f) => [f.id, f] as const));

  if (phase === "filing") {
    const newestPerCritic: { f: FindingRecord; at: number; botId: string }[] = [];
    for (const c of critics) {
      let at = -1;
      findings.forEach((f, i) => {
        if (f.persona === c.persona && live(f)) at = i;
      });
      const f = findings[at];
      if (f) newestPerCritic.push({ f, at, botId: c.botId });
    }
    return newestPerCritic
      .sort((a, b) => a.at - b.at)
      .slice(-MAX_QUIPS)
      .map(({ f, botId }) => ({
        id: `quip:${f.id}`,
        botId,
        kind: "quip",
        findingId: f.id,
        text: f.quip,
        reaction: null,
        stack: 0,
      }));
  }

  if (phase === "voting") {
    return critics.flatMap((c) =>
      votes
        .filter((v) => v.persona === c.persona && byId.has(v.findingId))
        .slice(-MAX_STACK)
        .reverse()
        .flatMap((v, stack) => {
          const f = byId.get(v.findingId);
          if (!f) return [];
          return [
            {
              id: `vote:${c.persona}:${v.findingId}`,
              botId: c.botId,
              kind: "vote" as const,
              findingId: v.findingId,
              text: `Voted on ${v.findingId}`,
              reaction: reactionForVote(f.severity, v.severity),
              stack,
            },
          ];
        }),
    );
  }

  if (phase === "cross-exam") {
    return critics.flatMap((c) =>
      positions
        .filter((p) => p.persona === c.persona && byId.has(p.findingId))
        .slice(-MAX_STACK)
        .reverse()
        .map((p, stack) => {
          const own = votes.find((v) => v.persona === c.persona && v.findingId === p.findingId);
          const others = votes
            .filter((v) => v.findingId === p.findingId && v.persona !== c.persona)
            .map((v) => v.severity);
          return {
            id: `position:${c.persona}:${p.findingId}`,
            botId: c.botId,
            kind: "position" as const,
            findingId: p.findingId,
            text: positionText(p.stance, p.findingId),
            reaction: reactionForPosition(p.stance, own?.severity, medianSeverity(others)),
            stack,
          };
        }),
    );
  }

  return [];
}

export type CriticMood = "working" | "idle";

/** Attention follows speech: everyone plays together, then only the critic who is talking works; done = all calm. */
export function criticMoods(
  phase: CriticsPhase,
  critics: readonly CriticSpec[],
  bubbles: readonly CornerBubble[],
): Record<string, CriticMood> {
  const speaking = new Set(bubbles.map((b) => b.botId));
  return Object.fromEntries(
    critics.map((c) => [
      c.botId,
      phase === "playing" || (phase !== "done" && speaking.has(c.botId)) ? "working" : "idle",
    ]),
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Tallies: hidden until the phase reaches "done"

export interface Tally {
  findingId: string;
  /** The median of the votes (the filed severity when nobody voted). */
  severity: Severity;
  filed: Severity;
  votes: number;
  /** Votes that differ from the median: dissent is listed, never buried. */
  dissent: number;
  counts: Record<Severity, number>;
}

/** The engine hands the Director the top 5. */
export const MAX_TALLIES = 5;

export function tallies(
  phase: CriticsPhase,
  findings: readonly FindingRecord[],
  votes: readonly Vote[] = [],
): Tally[] | null {
  if (phase !== "done") return null;
  return findings
    .filter(live)
    .map((f): Tally => {
      const mine = votes.filter((v) => v.findingId === f.id);
      const severity = medianSeverity(mine.map((v) => v.severity)) ?? f.severity;
      const counts: Record<Severity, number> = { blocker: 0, major: 0, minor: 0, nit: 0 };
      for (const v of mine) counts[v.severity] += 1;
      return {
        findingId: f.id,
        severity,
        filed: f.severity,
        votes: mine.length,
        dissent: mine.filter((v) => v.severity !== severity).length,
        counts,
      };
    })
    .sort(
      (a, b) =>
        rank(b.severity) - rank(a.severity) ||
        b.votes - a.votes ||
        a.findingId.localeCompare(b.findingId, undefined, { numeric: true }),
    )
    .slice(0, MAX_TALLIES);
}

// ---------------------------------------------------------------------------------------------------------------
// Grumbles

export interface Grumbles {
  /** 0–1: the share of the original grievance still open. */
  value: number;
  open: number;
  total: number;
}

const GRUMBLE_WEIGHT: Record<Severity, number> = { blocker: 2, major: 1, minor: 0, nit: 0 };

/** Grumbles come from *verified* blockers and majors only (a blocker weighs double). Fixed findings drain the meter.
 *  `severities` overrides the filed severity (the voted median). */
export function grumblesOf(
  findings: readonly FindingRecord[],
  fixed: Iterable<string> = [],
  severities: Readonly<Record<string, Severity>> = {},
): Grumbles {
  const done = new Set(fixed);
  let total = 0;
  let open = 0;
  for (const f of findings) {
    if (f.status !== "verified") continue;
    const w = GRUMBLE_WEIGHT[severities[f.id] ?? f.severity];
    total += w;
    if (!done.has(f.id)) open += w;
  }
  return { value: total === 0 ? 0 : Math.min(1, open / total), open, total };
}

// ---------------------------------------------------------------------------------------------------------------
// Polaroids

/** ≤ 3 Polaroids at once. */
export const MAX_POLAROIDS = 3;

/** Where the three Polaroids land, in percent of the stage: beside the thumbnail, never covering it. */
const POLAROID_SLOTS: readonly Slot[] = [
  { x: 17, y: 25 },
  { x: 83, y: 24 },
  { x: 23, y: 47 },
];

export interface PolaroidPlan {
  findingId: string;
  /** The screenshot to show, or null while the finding has only a caption ("Frame 412") and no picture yet. */
  shotId: string | null;
  region: ShotRegion | undefined;
  /** The finding's chosen evidence in plain words. The Polaroid shows it in place of the picture when there is none. */
  note: EvidenceNote;
  slot: Slot;
  /** 0 = the newest (full size, in front); 1, 2 = older ones that have settled back. */
  age: number;
  /** Resting rotation in degrees, deterministic per finding, never within 2° of straight. */
  tilt: number;
  /** Paint order: newer on top. */
  order: number;
}

/** Studio evidence kinds that can stand in for a picture, best first: what the player saw before where it lives. */
const CAPTION_RANK: Partial<Record<EvidenceRef["kind"], number>> = {
  frame: 0,
  region: 0,
  text: 1,
  "state-diff": 2,
  route: 3,
  file: 4,
};

interface Plate {
  shotId: string | null;
  region: ShotRegion | undefined;
  note: EvidenceNote;
}

/** What a finding pins to the table. A screenshot that exists wins (a `shot`, or a `region` of one, with its ring);
 *  else the studio evidence that reads best as a caption; else nothing (older kinds without a picture get no card). */
function plateOf(f: FindingRecord, shots: Readonly<Record<string, string>>): Plate | null {
  for (const e of f.evidence) {
    if ((e.kind === "shot" || e.kind === "region") && shots[e.shotId]) {
      return { shotId: e.shotId, region: e.region, note: describeEvidence(e) };
    }
  }
  let best: EvidenceRef | null = null;
  let bestRank = Number.POSITIVE_INFINITY;
  for (const e of f.evidence) {
    const r = CAPTION_RANK[e.kind];
    if (r !== undefined && r < bestRank) {
      best = e;
      bestRank = r;
    }
  }
  return best ? { shotId: null, region: undefined, note: describeEvidence(best) } : null;
}

export function tiltOf(findingId: string): number {
  const r = rng(`tilt:${findingId}`)();
  const mag = 2 + r * 4.5;
  return round1(r > 0.5 ? mag : -mag);
}

/** The Polaroids on the table: the newest three findings that have a screenshot or studio evidence to caption. A
 *  finding's slot is its ordinal modulo 3, so three consecutive findings never share a slot and an older one never
 *  jumps when a new one lands. */
export function visiblePolaroids(
  findings: readonly FindingRecord[],
  shots: Readonly<Record<string, string>>,
): PolaroidPlan[] {
  const withShot = findings.filter(live).flatMap((f) => {
    const s = plateOf(f, shots);
    return s ? [{ f, ...s }] : [];
  });
  const last = withShot.length - 1;
  return withShot.slice(-MAX_POLAROIDS).map(({ f, shotId, region, note }, i, shown) => {
    const ordinal = last - (shown.length - 1 - i);
    return {
      findingId: f.id,
      shotId,
      region,
      note,
      slot: POLAROID_SLOTS[ordinal % MAX_POLAROIDS] ?? { x: 50, y: 30 },
      age: shown.length - 1 - i,
      tilt: tiltOf(f.id),
      order: ordinal,
    };
  });
}

/** Resting pose by age: the newest at full size, older ones settle (smaller, a little lower, slightly dimmer). */
export function settledPose(age: number): { scale: number; y: number; opacity: number } {
  if (age <= 0) return { scale: 1, y: 0, opacity: 1 };
  if (age === 1) return { scale: 0.94, y: 3, opacity: 0.96 };
  return { scale: 0.88, y: 6, opacity: 0.9 };
}

// ---------------------------------------------------------------------------------------------------------------
// The red circle

export interface Ellipse {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
}

/** The ellipse that rings a region, in the screenshot's own pixels (the SVG scales it with the picture). It is
 *  loose around the region and never tighter than ~9 % of the picture's width, so a 1-pixel region still reads. */
export function regionEllipse(region: ShotRegion, size: { w: number; h: number }): Ellipse {
  const min = size.w * 0.09;
  return {
    cx: region.x + region.w / 2,
    cy: region.y + region.h / 2,
    rx: Math.max(region.w * 0.62, min),
    ry: Math.max(region.h * 0.62, min * 0.8),
  };
}

/** A felt-tip circle: more than one full turn so the ends overshoot, a slow spiral, a little wobble, smoothed with
 *  quadratic segments. Deterministic per seed. */
export function scribbleCircle(e: Ellipse, seed: string): string {
  const r = rng(`circle:${seed}`);
  const start = r() * Math.PI * 2;
  const turns = 1.1;
  const steps = 30;
  const pts: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const a = start + t * turns * Math.PI * 2;
    const grow = 1 - 0.05 + t * 0.1;
    const wob = 1 + (r() - 0.5) * 0.07;
    pts.push([e.cx + Math.cos(a) * e.rx * grow * wob, e.cy + Math.sin(a) * e.ry * grow * wob]);
  }
  const f = (n: number) => round1(n);
  const first = pts[0];
  if (!first) return "";
  let d = `M${f(first[0])} ${f(first[1])}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i];
    const n = pts[i + 1];
    if (!p || !n) continue;
    d += `Q${f(p[0])} ${f(p[1])} ${f((p[0] + n[0]) / 2)} ${f((p[1] + n[1]) / 2)}`;
  }
  const end = pts[pts.length - 1];
  if (end) d += `T${f(end[0])} ${f(end[1])}`;
  return d;
}

// ---------------------------------------------------------------------------------------------------------------
// Evidence in plain words

/** Where a click on a piece of evidence should take you (the finding's detail view does the navigating). */
type EvidenceJump =
  | { kind: "frame"; frame: number }
  | { kind: "file"; path: string; line?: number }
  | { kind: "route"; routeId: string; frame?: number };

export interface EvidenceNote {
  /** One short plain line: "Frame 412", "src/main.ts, line 42". */
  caption: string;
  /** Text that was on screen, safe to show as plain text (at most QUOTE_MAX characters). Only text evidence has it. */
  quote?: string;
  jump?: EvidenceJump;
}

/** A quote never runs past this many characters. */
const QUOTE_MAX = 200;

// Control characters, line and paragraph separators, and the invisible "format" characters (zero-width marks, the
// bidirectional overrides that can make text read backwards or hide it, the byte-order mark).
const UNSAFE_CHARS = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu;

/** Text from the game, made safe to show: invisible and direction-changing characters go, runs of whitespace become a
 *  single space, and it is cut to `max` characters (counted as people see them, so an emoji is one) with an ellipsis.
 *  It stays plain text: the caller renders it as text, never as markup. */
export function quoteSafely(text: string, max = QUOTE_MAX): string {
  const clean = text.replace(/\s+/gu, " ").replace(UNSAFE_CHARS, "").replace(/ {2,}/g, " ").trim();
  const chars = Array.from(clean);
  if (chars.length <= max) return clean;
  return `${chars
    .slice(0, Math.max(0, max - 1))
    .join("")
    .trimEnd()}…`;
}

/** Plain words for one piece of evidence, with where to jump to if it has a place. */
export function describeEvidence(e: EvidenceRef): EvidenceNote {
  switch (e.kind) {
    case "frame":
      return { caption: `Frame ${e.frame}`, jump: { kind: "frame", frame: e.frame } };
    case "region":
      return {
        caption: `Frame ${e.frame} · marked spot`,
        jump: { kind: "frame", frame: e.frame },
      };
    case "state-diff": {
      const [first = "", ...rest] = e.paths;
      const n = rest.length + 1;
      const count = `${n} ${n === 1 ? "change" : "changes"}`;
      return {
        caption: `Frames ${e.fromFrame} to ${e.toFrame} · ${count}: ${quoteSafely(first, 40)}`,
        jump: { kind: "frame", frame: e.toFrame },
      };
    }
    case "route":
      return e.toFrame === undefined
        ? { caption: `Route ${e.routeId}`, jump: { kind: "route", routeId: e.routeId } }
        : {
            caption: `Route ${e.routeId} · up to frame ${e.toFrame}`,
            jump: { kind: "route", routeId: e.routeId, frame: e.toFrame },
          };
    case "file": {
      const path = quoteSafely(e.path, 120);
      return e.line === undefined
        ? { caption: path, jump: { kind: "file", path: e.path } }
        : {
            caption: `${path}, line ${e.line}`,
            jump: { kind: "file", path: e.path, line: e.line },
          };
    }
    case "text":
      return {
        caption: `Text at frame ${e.frame}`,
        quote: quoteSafely(e.text),
        jump: { kind: "frame", frame: e.frame },
      };
    case "shot":
      return { caption: "Screenshot" };
    case "step":
      return { caption: `Step ${quoteSafely(e.stepId, 40)}` };
    case "line":
      return { caption: `Line ${quoteSafely(e.lineId, 40)}` };
    case "slug":
      return { caption: e.slug };
  }
}

/** The handwritten word for a finding's category. The studio's own words are plain English; the older ones keep
 *  their name. */
const CATEGORY_LABEL: Record<FindingCategory, string> = {
  dialogue: "dialogue",
  difficulty: "difficulty",
  clues: "clues",
  layout: "layout",
  structure: "structure",
  lore: "lore",
  visuals: "visuals",
  accessibility: "accessibility",
  other: "other",
  feel: "game feel",
  controls: "controls",
  readability: "readability",
  sound: "sound",
  bug: "bug",
  performance: "speed",
};

export function categoryLabel(category: FindingCategory): string {
  return CATEGORY_LABEL[category];
}

/** The margin of a Polaroid: "game feel · major". */
export function polaroidCaption(f: Pick<FindingRecord, "category" | "severity">): string {
  return `${categoryLabel(f.category)} · ${f.severity}`;
}

// ---------------------------------------------------------------------------------------------------------------
// Captions

export function phaseCaption(phase: CriticsPhase): string {
  switch (phase) {
    case "playing":
      return "Playing the build";
    case "filing":
      return "Filing findings";
    case "voting":
      return "Sealed ballots";
    case "cross-exam":
      return "Cross-examination";
    case "done":
      return "Verdicts are in";
  }
}

/** The meter's word, so the level never rests on the bar's length or colour alone. */
export function grumbleWord(value: number): "quiet" | "muttering" | "grumbling" | "fuming" {
  if (value <= 0.005) return "quiet";
  if (value < 0.4) return "muttering";
  if (value < 0.75) return "grumbling";
  return "fuming";
}
