import { z } from "zod";
import { DatasetSlug } from "./dataset";
import { MakerBotType } from "./orchestrator";
import { ProjectPath } from "./paths";
import { RouteId } from "./project";
import { TESTER_LIMITS } from "./tester-api";

export const Severity = z
  .enum(["blocker", "major", "minor", "nit"])
  .describe(
    "How badly the issue hurts play. blocker: cannot finish or crashes; major: seriously harms the experience; minor: noticeable but tolerable; nit: polish.",
  );
export type Severity = z.infer<typeof Severity>;

export const SEVERITY_RANK: Record<Severity, number> = { blocker: 3, major: 2, minor: 1, nit: 0 };

export const FindingCategory = z
  .enum([
    "dialogue",
    "difficulty",
    "clues",
    "layout",
    "structure",
    "lore",
    "visuals",
    "accessibility",
    "other",
    // Studio categories (A1a). D3 removes dialogue, clues, layout and structure.
    "feel",
    "controls",
    "readability",
    "sound",
    "bug",
    "performance",
  ])
  .describe("What part of the game the finding is about.");
export type FindingCategory = z.infer<typeof FindingCategory>;

export const Persona = z
  .string()
  .regex(/^[a-z][a-z0-9-]{0,31}$/)
  .describe("Critic persona id: lowercase kebab-case, at most 32 characters.");
export type Persona = z.infer<typeof Persona>;

export const KNOWN_PERSONAS = [
  "speedrunner",
  "completionist",
  "chaos-gremlin",
  "confused-newcomer",
  "lore-pedant",
  "grumpy-art-critic",
  "accessibility-advocate",
] as const;

const ShortId = z.string().min(1).max(64);

export const ShotRegion = z.strictObject({
  x: z.number().int().nonnegative(),
  y: z.number().int().nonnegative(),
  w: z.number().int().nonnegative(),
  h: z.number().int().nonnegative(),
});
export type ShotRegion = z.infer<typeof ShotRegion>;

/** A committed sim frame of the proof replay. */
const EvidenceFrame = z.int().min(0).max(TESTER_LIMITS.frameMax);

export const EvidenceRef = z
  .discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("step"), stepId: ShortId }),
    z.strictObject({
      kind: z.literal("shot"),
      shotId: ShortId,
      region: ShotRegion.optional().describe("Zoomed pixel region of the screenshot, if any."),
    }),
    z.strictObject({ kind: z.literal("line"), lineId: ShortId }),
    z.strictObject({ kind: z.literal("slug"), slug: DatasetSlug }),
    // Studio evidence (A1a). D3 removes step and line.
    z.strictObject({ kind: z.literal("frame"), frame: EvidenceFrame }),
    z.strictObject({
      kind: z.literal("region"),
      shotId: ShortId,
      frame: EvidenceFrame,
      region: ShotRegion,
    }),
    z.strictObject({
      kind: z.literal("state-diff"),
      fromFrame: EvidenceFrame,
      toFrame: EvidenceFrame,
      paths: z
        .array(z.string().min(1).max(120))
        .min(1)
        .max(10)
        .describe("Game-state paths that changed."),
    }),
    z.strictObject({
      kind: z.literal("route"),
      routeId: RouteId,
      toFrame: EvidenceFrame.optional(),
    }),
    z.strictObject({
      kind: z.literal("file"),
      path: ProjectPath,
      line: z.int().min(1).max(1_000_000).optional(),
    }),
    z.strictObject({ kind: z.literal("text"), frame: EvidenceFrame, text: z.string().max(200) }),
  ])
  .describe(
    "Pointer to proof: a playtest step, a screenshot (optionally a region), a dialogue line, a dataset slug, a replay frame, a region of a frame's shot, a state diff between frames, a route, a project file line, or text on screen at a frame.",
  );
export type EvidenceRef = z.infer<typeof EvidenceRef>;

export const Finding = z.strictObject({
  severity: Severity,
  category: FindingCategory,
  claim: z
    .string()
    .min(1)
    .max(300)
    .describe(
      "One sober, factual sentence stating what is wrong. No insults; keep attitude in quip.",
    ),
  evidence: z
    .array(EvidenceRef)
    .min(1)
    .max(6)
    .describe("1 to 6 pointers that let another critic verify the claim."),
  repro: z
    .array(z.string().max(80))
    .max(40)
    .optional()
    .describe("Ordered step ids or play actions that reproduce the issue."),
  fixHint: z.string().max(200).describe("Short suggestion for how the maker could fix it."),
  quip: z
    .string()
    .max(140)
    .describe("One in-character snarky line. The only place for harsh voice."),
});
export type Finding = z.infer<typeof Finding>;

export const CriticReport = z.strictObject({
  findings: z.array(Finding).max(8).describe("Up to 8 findings, most important first."),
});
export type CriticReport = z.infer<typeof CriticReport>;

export const FindingId = z
  .string()
  .regex(/^f-\d{1,6}$/)
  .describe("Engine-assigned finding id such as f-12.");
export type FindingId = z.infer<typeof FindingId>;

export const FindingStatus = z.enum(["candidate", "verified", "unconfirmed", "dropped"]);
export type FindingStatus = z.infer<typeof FindingStatus>;

export const FindingRecord = Finding.extend({
  id: FindingId,
  persona: Persona,
  status: FindingStatus,
  confirmations: z.number().int().nonnegative(),
  droppedReason: z.string().max(200).optional(),
});
export type FindingRecord = z.infer<typeof FindingRecord>;

export const VoteBallot = z
  .strictObject({
    votes: z
      .array(
        z.strictObject({
          findingId: FindingId,
          severity: Severity.describe("The severity you assign to this finding."),
          reason: z.string().max(160),
        }),
      )
      .max(20)
      .describe("One vote per finding you judge."),
  })
  .describe("Your severity votes on the pooled findings.");
export type VoteBallot = z.infer<typeof VoteBallot>;

export const CrossExamination = z
  .strictObject({
    positions: z
      .array(
        z.strictObject({
          findingId: FindingId,
          stance: z.enum(["agree", "disagree", "unsure"]),
          newEvidence: z
            .array(EvidenceRef)
            .max(3)
            .optional()
            .describe("New proof for a changed position. Bare agreement is ignored."),
          note: z.string().max(200),
        }),
      )
      .max(10),
  })
  .describe("Your stance on other critics findings after seeing their evidence.");
export type CrossExamination = z.infer<typeof CrossExamination>;

export const CritiqueItem = z.strictObject({
  findingId: FindingId,
  priority: z.number().min(0),
  severity: Severity,
  summary: z.string().min(1).max(200),
  route: MakerBotType.describe("Maker bot that should handle the fix."),
  personas: z.array(Persona).min(1).max(7),
});
export type CritiqueItem = z.infer<typeof CritiqueItem>;

export const Critique = z.strictObject({
  items: z.array(CritiqueItem).max(5),
  dissent: z.array(z.string().max(200)).max(5).optional(),
});
export type Critique = z.infer<typeof Critique>;

export const PlaytestFailure = z.strictObject({
  kind: z.enum([
    "throw",
    "softlock",
    "unreachable",
    "dead-end",
    "overflow",
    "overlap",
    "keyboard",
    "contrast",
    "other",
  ]),
  detail: z.string().max(300),
  repro: z.array(z.string().max(80)).max(40).optional(),
  shotId: ShortId.optional(),
});
export type PlaytestFailure = z.infer<typeof PlaytestFailure>;

export const PlaytestResult = z.strictObject({
  passed: z.boolean(),
  failures: z.array(PlaytestFailure).max(50),
  stats: z
    .strictObject({
      states: z.number().int().nonnegative().optional(),
      sequences: z.number().int().nonnegative().optional(),
      shortestWin: z.number().int().nonnegative().optional(),
    })
    .optional(),
});
export type PlaytestResult = z.infer<typeof PlaytestResult>;
