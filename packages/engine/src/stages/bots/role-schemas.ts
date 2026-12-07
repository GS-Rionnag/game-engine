/**
 * Role reports of the studio bots (WO12.B5, Phase N §2.1). One strict, bounded zod schema per role. The catalogue
 * names them (`STUDIO_SCHEMAS`), `to-records.ts` turns a validated report into Burrow actions. The lore card and the
 * critics' judge schema live here too; the Director's turn and the other critic schemas are the contracts' own.
 *
 * Rules: every array and string is bounded, every field has a `.describe()` the model reads, and
 * `noop` / `decline` come FIRST (models fill fields in schema order). A report then continues with `summary ≤ 400` and
 * `asks ≤ 3`, and the role's own fields. With `noop` or `decline` set the rest is ignored, so the fields that are
 * only meaningful for real work (the Designer's `meta`, an artist's assets, the Archivist's cards) are optional in the
 * JSON Schema the CLI sees and required by zod unless one of the two is set (`REQUIRED_UNLESS_WAIVED`).
 *
 * The Tester's report is not a maker output: no `noop`, no `decline`, and exactly `TesterReport` of `burrow/types.ts`
 * (the route is never taken from it: the engine reads the recorded one). The critic schemas stay the contracts' own.
 *
 * Nothing here checks what needs the workbench: whether an asset's `source` was approved by the brief, whether a
 * physics fits the engine, whether a path exists. That lives in `validate.ts` (B4) and the commit reducer.
 *
 * Refines never throw: each reads only values its own field checks already accepted, and does so through
 * `safeParse`, because zod 4 still runs an object's refine after a field failed.
 */

import type { JsonValue } from "@ce/contracts";
import {
  ArtSource,
  type AssetKind,
  CanonClaim,
  DatasetEntityType,
  DatasetSlug,
  DesignMeta,
  EvidenceRef,
  FILE_LIMITS,
  Finding,
  FindingId,
  foldKey,
  globCovers,
  MakerBotType,
  ProjectPath,
  ROLE_WRITE_ROOTS,
  SoundSource,
  TESTER_LIMITS,
  TesterVerdict,
} from "@ce/contracts";
import { z } from "zod";
import type { BotReport, TesterReport as BurrowTesterReport } from "../../burrow/types";

const Slug = DatasetSlug.max(80).describe("Dataset slug (lowercase letters, digits, dashes).");

/** One lore card (built by code from the dataset; not an LLM output). */
const LoreCard = z
  .strictObject({
    id: Slug.describe("The entry's slug."),
    type: DatasetEntityType.describe("What kind of entity this is."),
    name: z.string().max(80).describe("Display name."),
    oneLiner: z.string().max(200).describe("One sentence on who or what this is."),
    fields: z
      .record(z.string().max(40), z.string().max(400))
      .refine((r) => Object.keys(r).length <= 12, { message: "at most 12 fields" })
      .describe("Named facts from the entry (at most 12), e.g. occupation, signatureLook."),
    related: z
      .array(
        z.strictObject({
          relation: z
            .string()
            .regex(/^[a-z][a-z_]{0,63}$/)
            .max(64)
            .describe("Relationship type, snake_case."),
          slug: Slug.describe("The other entity."),
        }),
      )
      .max(12)
      .describe("Relationships to other entities (at most 12)."),
  })
  .describe("A lore card: the facts a maker may rely on for one dataset entry.");

/** Critic judge (Haiku): clusters duplicate findings. Not a maker output, so no noop/decline. */
export const CriticJudge = z
  .strictObject({
    clusters: z
      .array(
        z.strictObject({
          findingIds: z
            .array(FindingId.max(12))
            .min(1)
            .max(12)
            .describe("Findings that are the same problem."),
          summary: z.string().max(200).describe("One sentence naming the shared problem."),
        }),
      )
      .max(5)
      .describe("Up to 5 groups of duplicate findings, most serious first."),
  })
  .describe("Your grouping of the pooled findings.");

const noop = z
  .string()
  .max(200)
  .optional()
  .describe(
    "Set only when nothing needs to change: one sentence why. The rest of the output is then ignored.",
  );
const decline = z
  .string()
  .max(200)
  .optional()
  .describe(
    "Set only when you cannot or should not do this task: one sentence why. The rest of the output is then ignored.",
  );
const summary = z
  .string()
  .max(400)
  .describe("Two or three sentences for the Director: what you did and what matters next.");
const asks = z
  .array(z.string().min(1).max(200))
  .max(3)
  .optional()
  .describe("At most 3 questions for the Director that block good work. Leave out when none.");

/**
 * Fields only real work needs: zod demands them unless `noop` or `decline` is set. The JSON Schema the CLI gets
 * shows them optional (a refinement cannot appear in it), which is what lets a noop be a short report.
 * Schema name -> fields. `promptPin` hashes this table with the schema, as it does `ZOD_ONLY_MINIMUMS`.
 */
export const REQUIRED_UNLESS_WAIVED = {
  ArchivistReport: ["cards"],
  DesignerReport: ["meta"],
  ArtistReport: ["assets"],
  SoundReport: ["assets"],
  InspectorStudioReport: ["verdict", "claims", "rulings"],
} as const satisfies Record<string, readonly string[]>;

/** A maker report: `noop`/`decline`, then `summary`/`asks`, then `shape`; `required` waived when either is set. */
function report<S extends z.ZodRawShape>(
  name: keyof typeof REQUIRED_UNLESS_WAIVED | "CoderReport" | "ScribeReport" | "BuilderReport",
  description: string,
  shape: S,
) {
  const required: readonly string[] =
    (REQUIRED_UNLESS_WAIVED as Record<string, readonly string[]>)[name] ?? [];
  return z
    .strictObject({ noop, decline, summary, asks, ...shape })
    .superRefine((value, ctx) => {
      const v = value as Record<string, unknown>;
      if (v.noop !== undefined || v.decline !== undefined) return;
      for (const field of required) {
        if (v[field] === undefined) {
          ctx.addIssue({ code: "custom", path: [field], message: `${field} is required` });
        }
      }
    })
    .describe(description);
}

/** The roles' optional fields, made optional in the shape (see `REQUIRED_UNLESS_WAIVED`). */
const waived = <T extends z.ZodType>(t: T) => t.optional();

/** Unique values by their folded key (a project path compares case-insensitively). Never throws. */
function foldedUnique(paths: readonly unknown[]): boolean {
  const seen = new Set<string>();
  for (const p of paths) {
    if (typeof p !== "string") return true; // the field's own check already failed
    const k = foldKey(p);
    if (seen.has(k)) return false;
    seen.add(k);
  }
  return true;
}

/** Whether `path` lies inside one of `role`'s write roots. Never throws, whatever `path` is. */
function insideRoots(role: keyof typeof ROLE_WRITE_ROOTS, path: unknown): boolean {
  if (!ProjectPath.safeParse(path).success) return true; // the path check reports it
  return ROLE_WRITE_ROOTS[role].some((root) => globCovers(root, path as string));
}

// ── Archivist ─────────────────────────────────────────────────────────────────────────────────────

/** Archivist: the lore cards of the dataset entries the game needs; the engine renders them into `lore/`. */
const ArchivistReport = report("ArchivistReport", "The lore cards the makers may rely on.", {
  cards: waived(
    z
      .array(LoreCard)
      .max(24)
      .describe("Up to 24 lore cards, one per dataset entry the game needs, best first."),
  ),
});

// ── Designer ──────────────────────────────────────────────────────────────────────────────────────

/** Designer: the machine-readable design (`design.set`). The prose goes to `design.md` through the file tools. */
const DesignerReport = report(
  "DesignerReport",
  "The game design: core loop, controls, win and lose checks, physics, and the modules to build.",
  {
    meta: waived(
      DesignMeta.describe(
        "The design metadata: core loop, controls, win and lose checks, physics, modules (each with an owner, paths and dependencies), levels and tester notes.",
      ),
    ),
  },
);

// ── Coder, Scribe, Builder: files plus the head ──────────────────────────────────────────────────

/** Coder: writes its module's files; the report is the head only. */
const CoderReport = report("CoderReport", "What you built in your module.", {});

/** Scribe: writes `src/text/**`; the report is the head only. */
const ScribeReport = report("ScribeReport", "What text you wrote in your module.", {});

/** Builder: fixes the files an error diagnostic names; the report is the head only. */
const BuilderReport = report("BuilderReport", "What you changed to clear the build errors.", {});

// ── Artist and Sound ─────────────────────────────────────────────────────────────────────────────

const ART_KINDS = ["image", "sheet", "model", "font"] as const satisfies readonly AssetKind[];
const SOUND_KINDS = ["sfx", "music"] as const satisfies readonly AssetKind[];
const SoundAssetSource = SoundSource.exclude(["none"]);

/** A project path for the CLI too: `ProjectPath` is a refine, so its length bound is stated as JSON Schema. */
const vetted = (what: string) => ProjectPath.meta({ maxLength: 200 }).describe(what);

const ArtAsset = z
  .strictObject({
    path: vetted("Project path of the asset, e.g. assets/props/lamp.svg."),
    kind: z.enum(ART_KINDS).describe("What the asset is: image, sheet, model or font."),
    source: ArtSource.describe(
      "Where it came from: code (drawn in code), ai-image or uploads. Only a source the brief approved.",
    ),
    alt: z.string().min(1).max(160).describe("A short description of what it shows."),
  })
  .describe("One art asset you made or used.");

const SoundAsset = z
  .strictObject({
    path: vetted("Project path of the sound, e.g. sounds/jump.json."),
    kind: z.enum(SOUND_KINDS).describe("sfx for a sound effect, music for a track."),
    source: SoundAssetSource.describe(
      "Where it came from: procedural (written in code), ai-audio, internet or uploads. Only a source the brief approved.",
    ),
    loop: z.boolean().describe("Whether it plays on a loop."),
  })
  .describe("One sound asset you made or used.");

/** Artist: the assets it made. Art defaults to code-drawn; other sources only when the brief approved them. */
const ArtistReport = report("ArtistReport", "The art you made.", {
  assets: waived(
    z
      .array(ArtAsset)
      .max(FILE_LIMITS.assetFilesPerOrder)
      .describe(`Up to ${FILE_LIMITS.assetFilesPerOrder} assets, one entry per file.`),
  ),
}).superRefine((r, ctx) => {
  checkAssets("artist", r.assets, ctx);
});

/** Sound: the sounds it made. Sound defaults to procedural; other sources only when the brief approved them. */
const SoundReport = report("SoundReport", "The sounds you made.", {
  assets: waived(
    z
      .array(SoundAsset)
      .max(FILE_LIMITS.assetFilesPerOrder)
      .describe(`Up to ${FILE_LIMITS.assetFilesPerOrder} assets, one entry per file.`),
  ),
}).superRefine((r, ctx) => {
  checkAssets("sound", r.assets, ctx);
});

/** Paths are unique (folded) and inside the role's roots. Reads only what `safeParse` accepted. */
function checkAssets(
  role: "artist" | "sound",
  assets: readonly { path?: unknown }[] | undefined,
  ctx: z.RefinementCtx,
): void {
  if (!Array.isArray(assets)) return;
  if (!foldedUnique(assets.map((a) => a?.path))) {
    ctx.addIssue({ code: "custom", path: ["assets"], message: "an asset path is listed twice" });
  }
  for (const [i, a] of assets.entries()) {
    if (!insideRoots(role, a?.path)) {
      ctx.addIssue({
        code: "custom",
        path: ["assets", i, "path"],
        message: `outside ${role}'s roots (${ROLE_WRITE_ROOTS[role].join(", ")})`,
      });
    }
  }
}

// ── Inspector ────────────────────────────────────────────────────────────────────────────────────

/** The contract's claim with its strings bounded, and where in the game the line was found. */
const InspectedClaim = CanonClaim.extend({
  subject: CanonClaim.shape.subject.max(80).describe(CanonClaim.shape.subject.description ?? ""),
  relation: CanonClaim.shape.relation.max(64).describe(CanonClaim.shape.relation.description ?? ""),
  object: CanonClaim.shape.object.max(80).describe(CanonClaim.shape.object.description ?? ""),
  at: z
    .union([
      z.strictObject({
        path: vetted("The project file the line is in."),
        line: z.int().min(1).max(1_000_000).describe("The 1-based line in that file."),
      }),
      z.strictObject({
        frame: z
          .int()
          .min(0)
          .max(TESTER_LIMITS.frameMax)
          .describe("The replay frame where the text was on screen."),
      }),
    ])
    .describe("Where the line is: a file and line, or a frame of the proof replay."),
});

/** Inspector: canon verdict on the game's text, with the claims it saw and a ruling per warning. */
const InspectorStudioReport = report(
  "InspectorStudioReport",
  "Your canon verdict on the game's text.",
  {
    verdict: waived(z.enum(["pass", "fail"]).describe("pass only if every warning is dismissed.")),
    claims: waived(
      z
        .array(InspectedClaim)
        .max(200)
        .describe(
          "Every dataset relationship the game's text asserts, as slug triples with where it was found (at most 200).",
        ),
    ),
    rulings: waived(
      z
        .array(
          z.strictObject({
            issueId: z.string().min(1).max(64).describe("Id of the warning, exactly as given."),
            ruling: z.enum(["uphold", "dismiss"]).describe("uphold: it is a real problem."),
            reason: z.string().max(200).describe("One sentence why."),
            route: MakerBotType.optional().describe("Who should fix it when upheld."),
          }),
        )
        .max(50)
        .describe("Exactly one ruling per warning in the brief; none for errors."),
    ),
  },
);

// ── Tester ───────────────────────────────────────────────────────────────────────────────────────

/** Tester: its verdict on the build, from the play server's `game_report`. Not a maker output. */
export const TesterReport = z
  .strictObject({
    verdict: TesterVerdict.describe(
      "won: you won the game by playing it. unwinnable: it cannot be won. stuck: you ran out of moves or time without either.",
    ),
    reason: z.string().min(1).max(400).describe("Why, in one or two sentences."),
    evidence: z
      .array(EvidenceRef)
      .min(1)
      .max(6)
      .describe("1 to 6 pointers that let another reader verify the verdict."),
    findings: z
      .array(Finding)
      .max(8)
      .describe("Up to 8 problems you ran into while playing, most important first."),
  })
  .describe("Your verdict after playing the game.");

// ── Tables ───────────────────────────────────────────────────────────────────────────────────────

/** The studio report schemas by name: what a catalogue entry's `schema` may name besides the Director's and critics'. */
export const STUDIO_SCHEMAS = {
  ArchivistReport,
  DesignerReport,
  CoderReport,
  ArtistReport,
  SoundReport,
  ScribeReport,
  InspectorStudioReport,
  BuilderReport,
  TesterReport,
} as const satisfies Record<string, z.ZodType>;

/** The roles that have a studio report. The Director's turn and the critics' reports are the contracts' own. */
export const REPORT_ROLES = [
  "archivist",
  "designer",
  "coder",
  "artist",
  "sound",
  "scribe",
  "inspector",
  "builder",
  "tester",
] as const;
export type ReportRole = (typeof REPORT_ROLES)[number];

/** The report schema of each role that has one. */
export const ROLE_REPORT_SCHEMAS = {
  archivist: ArchivistReport,
  designer: DesignerReport,
  coder: CoderReport,
  artist: ArtistReport,
  sound: SoundReport,
  scribe: ScribeReport,
  inspector: InspectorStudioReport,
  builder: BuilderReport,
  tester: TesterReport,
} as const satisfies Record<ReportRole, z.ZodType>;

// ── Type-level ties to burrow/types.ts (B0 review) ───────────────────────────────────────────────

type Fits<A, B> = [A] extends [B] ? true : false;
type Report<R extends ReportRole> = z.output<(typeof ROLE_REPORT_SCHEMAS)[R]>;

/**
 * Every maker report is a `BotReport`; the Tester's is exactly `TesterReport` (both ways). `BotReport`'s `unknown`
 * index signature would also admit values that are not JSON, so each maker report is also tied to `JsonValue`: a
 * schema that grew a `z.date()` or a `z.custom<…>()` would stop compiling here.
 */
const _typeChecks: [
  Fits<Report<Exclude<ReportRole, "tester">>, BotReport>,
  Fits<Report<"tester">, BurrowTesterReport>,
  Fits<BurrowTesterReport, Report<"tester">>,
  Fits<Report<ReportRole>, JsonValue>,
] = [true, true, true, true];
void _typeChecks;
