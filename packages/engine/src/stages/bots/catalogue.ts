/**
 * The bot catalogue (WO11.B4-2): one data entry per bot type in `catalogue.json` — model, prompt file, output
 * schema, limits, tools, studio-kit plugin, MCP servers and what the type writes. Adding a type means a
 * prompt, a schema and an entry (spec §3). The generic executor reads it; `promptPin`/`promptPins` feed the memo key so a
 * changed prompt, schema or model never replays a stale recorded run (split doc, gap 4).
 *
 * Studio (WO12.B5, Phase N §2.1, §2.6): the five new roles (designer, coder, sound, builder, tester) have a plain
 * entry whose `writes` are path globs from `ROLE_WRITE_ROOTS` and whose `schema` is a studio report
 * (`role-schemas.ts`). The four roles the mystery also has (archivist, scribe, artist, inspector) keep their entry and
 * gain a `studio` variant with the studio schema, MCP servers and globs; `studioRun` picks it. Every run is a Claude
 * run (owner direction): there is no provider field. Code-writing roles get their files through the `fs` MCP server,
 * which stages into the order's overlay (the built-in Read, Write and Edit would bypass it), so they run with
 * `tools: ""`. The prompts and plugins come with Phase R; D1a deletes the mystery entries.
 */
import { createHash } from "node:crypto";
import { BotType, globCovers, PathGlob, ROLE_WRITE_ROOTS, type StudioRole } from "@ce/contracts";
import { z } from "zod";
import { UnknownRoleError } from "../../burrow/slots";
import type { SlotKind } from "../../burrow/types";
import { toCliJsonSchema } from "../../providers/claude/schema";
import raw from "./catalogue.json";
import { REQUIRED_UNLESS_WAIVED, STUDIO_SCHEMAS } from "./role-schemas";
import { BOT_SCHEMAS, ZOD_ONLY_MINIMUMS } from "./schemas";

/** Every schema a catalogue entry may name: the mystery ones and the studio reports. */
export const CATALOGUE_SCHEMAS: Readonly<Record<string, z.ZodType>> = {
  ...BOT_SCHEMAS,
  ...STUDIO_SCHEMAS,
};

/** The MCP servers a run may start: `consult` (scribe), `play` (critics, tester), `fs` (the order's file overlay). */
export const MCP_SERVERS = ["consult", "play", "fs"] as const;
type McpServer = (typeof MCP_SERVERS)[number];

/** The variant of an entry that is its studio run (`studioRun`). */
const STUDIO_VARIANT = "studio";

const SLOT_KINDS = [
  "lore",
  "case",
  "board",
  "dialogue",
  "art",
  "blueprint",
  "report",
  "tuning",
] as const satisfies readonly SlotKind[];

const SchemaName = z
  .string()
  .refine((n) => Object.hasOwn(CATALOGUE_SCHEMAS, n), { message: "unknown output schema" });

/** The run fields an entry has and a variant may override (the plugin is per type, not per variant). */
const RUN_FIELDS = {
  model: z.enum(["sonnet", "haiku", "opus"]).describe("Claude model alias."),
  prompt: z
    .string()
    .regex(/^[a-z][a-z0-9-]*\.md$/)
    .describe("Prompt file under stages/bots/."),
  schema: SchemaName.describe("Name of the output schema in BOT_SCHEMAS."),
  maxTurns: z
    .number()
    .int()
    .min(3, "at least 3: the CLI's own structured-output retries count as turns")
    .max(60),
  maxBudgetUsd: z.number().positive().max(10),
  tools: z.enum(["", "Skill,Read"]).describe("Built-in tools; empty means none."),
  mcp: z.array(z.enum(MCP_SERVERS)).max(MCP_SERVERS.length).optional(),
  timeoutMs: z.number().int().min(5_000).max(1_800_000),
};

/** What a type writes: legacy slot kinds (mystery) or path globs (studio). Globs are vetted against the roots below. */
const Writes = z.union([
  z.array(z.enum(SLOT_KINDS)).max(SLOT_KINDS.length),
  z.array(PathGlob).max(8),
]);

const Variant = z.strictObject({ ...RUN_FIELDS, writes: z.array(PathGlob).max(8) }).partial();

const isSlotKind = (w: string): boolean => (SLOT_KINDS as readonly string[]).includes(w);

/**
 * Globs a type may list: each lies inside one of the type's `ROLE_WRITE_ROOTS` (a type without roots lists none).
 * The roots are listed as they are: the minus of `READ_ONLY_FOR_BOTS` is `checkWrites`' job at admission (B4).
 * Reads only globs `PathGlob` accepted, because `globCovers` throws on a malformed one.
 */
function checkGlobs(
  type: BotType,
  writes: readonly string[],
  path: (string | number)[],
  ctx: z.RefinementCtx,
): void {
  const roots: readonly string[] = Object.hasOwn(ROLE_WRITE_ROOTS, type)
    ? ROLE_WRITE_ROOTS[type as StudioRole]
    : [];
  for (const [i, g] of writes.entries()) {
    if (isSlotKind(g) || !PathGlob.safeParse(g).success) continue;
    if (!roots.some((r) => globCovers(r, g))) {
      ctx.addIssue({
        code: "custom",
        path: [...path, i],
        message: `${g} is outside ${type}'s write roots`,
      });
    }
  }
}

export const CatalogueEntry = z
  .strictObject({
    type: BotType,
    label: z.string().min(1).max(32),
    ...RUN_FIELDS,
    plugin: z
      .string()
      .regex(/^[a-z][a-z0-9-]{0,47}$/)
      .optional()
      .describe("Directory under studio-kit/plugins."),
    writes: Writes,
    variants: z
      .record(z.string().regex(/^[a-z][a-z0-9-]{0,31}$/), Variant)
      .optional()
      .describe("Named alternative runs of the same type: planner by slot kind, critic by phase."),
  })
  .superRefine((e, ctx) => {
    if (e.plugin !== undefined && e.tools === "") {
      ctx.addIssue({
        code: "custom",
        path: ["plugin"],
        message: "a plugin needs tools Skill,Read",
      });
    }
    if (new Set(e.writes).size !== e.writes.length) {
      ctx.addIssue({ code: "custom", path: ["writes"], message: "duplicate write" });
    }
    checkGlobs(e.type, e.writes, ["writes"], ctx);
    for (const [name, v] of Object.entries(e.variants ?? {})) {
      if (v.writes === undefined) continue;
      if (new Set(v.writes).size !== v.writes.length) {
        ctx.addIssue({
          code: "custom",
          path: ["variants", name, "writes"],
          message: "duplicate write",
        });
      }
      checkGlobs(e.type, v.writes, ["variants", name, "writes"], ctx);
    }
  });
export type BotEntry = z.infer<typeof CatalogueEntry>;

/** One entry per bot type that has one, keyed by type. A role with none is refused (`entryOf`). */
export type Catalogue = Partial<Record<BotType, BotEntry>>;

/** The roles `catalogue.json` must have an entry for; later waves add theirs (a role may have none yet). */
export const SHIPPED_ROLES = [
  "director",
  "archivist",
  "planner",
  "scribe",
  "artist",
  "tinker",
  "tuner",
  "inspector",
  "critic",
  "designer",
  "coder",
  "sound",
  "builder",
  "tester",
] as const satisfies readonly BotType[];
export type ShippedRole = (typeof SHIPPED_ROLES)[number];

/** The catalogue entry of `type`; throws `UnknownRoleError` ("role not available yet") when it has none. */
export function entryOf(catalogue: Catalogue, type: BotType): BotEntry {
  const entry = Object.hasOwn(catalogue, type) ? catalogue[type] : undefined;
  if (entry === undefined) throw new UnknownRoleError(type);
  return entry;
}

const CatalogueFile = z.array(CatalogueEntry).transform((entries, ctx): Catalogue => {
  const byType = new Map<BotType, BotEntry>();
  for (const e of entries) {
    if (byType.has(e.type)) {
      ctx.addIssue({ code: "custom", message: `duplicate catalogue entry for ${e.type}` });
    }
    byType.set(e.type, e);
  }
  for (const type of SHIPPED_ROLES) {
    if (!byType.has(type)) {
      ctx.addIssue({ code: "custom", message: `no catalogue entry for ${type}` });
    }
  }
  return Object.fromEntries(byType) as Catalogue;
});

/** Parses a catalogue (default: the shipped `catalogue.json`); throws a ZodError that names the bad entry. */
export function loadCatalogue(source: unknown = raw): Catalogue {
  return CatalogueFile.parse(source);
}

/** What one run of an entry needs, after applying a variant. */
export interface BotRun {
  model: BotEntry["model"];
  prompt: string;
  schema: string;
  maxTurns: number;
  maxBudgetUsd: number;
  tools: BotEntry["tools"];
  plugin?: string;
  mcp: McpServer[];
  /** Path globs the run may write (studio); empty for a mystery run, whose writes are slot kinds. */
  writes: PathGlob[];
  timeoutMs: number;
}

/** The entry's run, with `variant`'s overrides applied (no variant = the default run). */
export function resolveRun(entry: BotEntry, variant?: string): BotRun {
  const v = variant === undefined ? {} : entry.variants?.[variant];
  if (v === undefined) throw new Error(`${entry.type} has no variant ${variant}`);
  const tools = v.tools ?? entry.tools;
  const plugin = tools === "" ? undefined : entry.plugin;
  const globs = entry.writes.filter((w) => !isSlotKind(w));
  return {
    model: v.model ?? entry.model,
    prompt: v.prompt ?? entry.prompt,
    schema: v.schema ?? entry.schema,
    maxTurns: v.maxTurns ?? entry.maxTurns,
    maxBudgetUsd: v.maxBudgetUsd ?? entry.maxBudgetUsd,
    tools,
    ...(plugin === undefined ? {} : { plugin }),
    mcp: v.mcp ?? entry.mcp ?? [],
    writes: v.writes ?? globs,
    timeoutMs: v.timeoutMs ?? entry.timeoutMs,
  };
}

/** The studio run of `type`: its `studio` variant when it has one (the mystery's four), else its plain entry. */
export function studioRun(catalogue: Catalogue, type: BotType): BotRun {
  const entry = entryOf(catalogue, type);
  const variant = entry.variants?.[STUDIO_VARIANT] === undefined ? undefined : STUDIO_VARIANT;
  return resolveRun(entry, variant);
}

function runsOf(entry: BotEntry): BotRun[] {
  return [resolveRun(entry), ...Object.keys(entry.variants ?? {}).map((k) => resolveRun(entry, k))];
}

/** Every prompt file an entry's runs use, sorted. */
export function promptFiles(entry: BotEntry): string[] {
  return [...new Set(runsOf(entry).map((r) => r.prompt))].sort();
}

/** `JSON.stringify` with object keys sorted, so a pin doesn't depend on key order. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const o = value as Record<string, unknown>;
    const body = Object.keys(o)
      .sort()
      .filter((k) => o[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${stable(o[k])}`);
    return `{${body.join(",")}}`;
  }
  return JSON.stringify(value);
}

type Minimums = Readonly<Record<string, Readonly<Record<string, number>>>>;
type RequiredFields = Readonly<Record<string, readonly string[]>>;

/**
 * One bot type's sha256 over the prompt texts its runs use, the JSON Schema the CLI is given for each of its output
 * schemas, the zod-only minimums of those schemas (`ZOD_ONLY_MINIMUMS`, which the JSON Schema cannot show) and the
 * whole entry (model, limits, tools, plugin, variants). Any of them changing changes the pin; nothing else does
 * (other types' prompts included). `required` (`REQUIRED_UNLESS_WAIVED`) joins the zod-only part of a studio schema and
 * leaves a mystery schema's pin as it was. `promptTexts` is keyed by prompt file name; a text missing for any of the type's
 * prompt files throws an error naming that file, so a pin never silently ignores a prompt.
 */
export function promptPin(
  catalogue: Catalogue,
  type: BotType,
  promptTexts: Readonly<Record<string, string>>,
  schemas: Readonly<Record<string, z.ZodType>> = CATALOGUE_SCHEMAS,
  minimums: Minimums = ZOD_ONLY_MINIMUMS,
  required: RequiredFields = REQUIRED_UNLESS_WAIVED,
): string {
  const entry = entryOf(catalogue, type);
  const prompts: Record<string, string> = {};
  for (const file of promptFiles(entry)) {
    const text = promptTexts[file];
    if (text === undefined) throw new Error(`no prompt text for ${file} (${type})`);
    prompts[file] = text;
  }
  const jsonSchemas: Record<string, unknown> = {};
  const zodOnly: Record<string, unknown> = {};
  for (const run of runsOf(entry)) {
    const schema = schemas[run.schema];
    if (schema === undefined) throw new Error(`no schema ${run.schema} (${type})`);
    jsonSchemas[run.schema] = toCliJsonSchema(schema);
    const mins = minimums[run.schema] ?? {};
    const req = required[run.schema] ?? [];
    zodOnly[run.schema] = req.length === 0 ? mins : { minimums: mins, requiredUnlessWaived: req };
  }
  return createHash("sha256")
    .update(stable({ prompts, schemas: jsonSchemas, zodOnly, entry }))
    .digest("hex");
}

/**
 * The pins (see `promptPin`) of every type with an entry whose prompt texts, all variants included, are present in
 * `promptTexts`. Types with a missing text are omitted rather than throwing: some prompts arrive in later waves,
 * and the types that are ready must still be pinnable. Use `promptPin` for a type that must be complete.
 */
export function promptPins(
  catalogue: Catalogue,
  promptTexts: Readonly<Record<string, string>>,
  schemas: Readonly<Record<string, z.ZodType>> = CATALOGUE_SCHEMAS,
  minimums: Minimums = ZOD_ONLY_MINIMUMS,
  required: RequiredFields = REQUIRED_UNLESS_WAIVED,
): Partial<Record<BotType, string>> {
  const pins: Partial<Record<BotType, string>> = {};
  for (const type of BotType.options) {
    const entry = catalogue[type];
    if (entry === undefined) continue;
    if (promptFiles(entry).some((file) => promptTexts[file] === undefined)) continue;
    pins[type] = promptPin(catalogue, type, promptTexts, schemas, minimums, required);
  }
  return pins;
}
