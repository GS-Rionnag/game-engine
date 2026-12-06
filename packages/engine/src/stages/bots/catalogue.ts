/**
 * The bot catalogue (WO11.B4-2): one data entry per bot type in `catalogue.json` — model, prompt file, output
 * schema, limits, tools, studio-kit plugin, MCP servers and the slot kinds the type writes. Adding a type means a
 * prompt, a schema and an entry (spec §3). The generic executor reads it; `promptPin`/`promptPins` feed the memo key so a
 * changed prompt, schema or model never replays a stale recorded run (split doc, gap 4).
 */
import { createHash } from "node:crypto";
import { BotType } from "@ce/contracts";
import { z } from "zod";
import { UnknownRoleError } from "../../burrow/slots";
import type { SlotKind } from "../../burrow/types";
import { toCliJsonSchema } from "../../providers/claude/schema";
import raw from "./catalogue.json";
import { BOT_SCHEMAS, ZOD_ONLY_MINIMUMS } from "./schemas";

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
  .refine((n) => Object.hasOwn(BOT_SCHEMAS, n), { message: "unknown output schema" });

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
  mcp: z
    .array(z.enum(["consult", "play"]))
    .max(2)
    .optional(),
  timeoutMs: z.number().int().min(5_000).max(1_800_000),
};

const Variant = z.strictObject(RUN_FIELDS).partial();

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
    writes: z.array(z.enum(SLOT_KINDS)).max(SLOT_KINDS.length),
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
      ctx.addIssue({ code: "custom", path: ["writes"], message: "duplicate slot kind" });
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
  mcp: ("consult" | "play")[];
  timeoutMs: number;
}

/** The entry's run, with `variant`'s overrides applied (no variant = the default run). */
export function resolveRun(entry: BotEntry, variant?: string): BotRun {
  const v = variant === undefined ? {} : entry.variants?.[variant];
  if (v === undefined) throw new Error(`${entry.type} has no variant ${variant}`);
  const tools = v.tools ?? entry.tools;
  const plugin = tools === "" ? undefined : entry.plugin;
  return {
    model: v.model ?? entry.model,
    prompt: v.prompt ?? entry.prompt,
    schema: v.schema ?? entry.schema,
    maxTurns: v.maxTurns ?? entry.maxTurns,
    maxBudgetUsd: v.maxBudgetUsd ?? entry.maxBudgetUsd,
    tools,
    ...(plugin === undefined ? {} : { plugin }),
    mcp: v.mcp ?? entry.mcp ?? [],
    timeoutMs: v.timeoutMs ?? entry.timeoutMs,
  };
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

/**
 * One bot type's sha256 over the prompt texts its runs use, the JSON Schema the CLI is given for each of its output
 * schemas, the zod-only minimums of those schemas (`ZOD_ONLY_MINIMUMS`, which the JSON Schema cannot show) and the
 * whole entry (model, limits, tools, plugin, variants). Any of them changing changes the pin; nothing else does
 * (other types' prompts included). `promptTexts` is keyed by prompt file name; a text missing for any of the type's
 * prompt files throws an error naming that file, so a pin never silently ignores a prompt.
 */
export function promptPin(
  catalogue: Catalogue,
  type: BotType,
  promptTexts: Readonly<Record<string, string>>,
  schemas: Readonly<Record<string, z.ZodType>> = BOT_SCHEMAS,
  minimums: Minimums = ZOD_ONLY_MINIMUMS,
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
    zodOnly[run.schema] = minimums[run.schema] ?? {};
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
  schemas: Readonly<Record<string, z.ZodType>> = BOT_SCHEMAS,
  minimums: Minimums = ZOD_ONLY_MINIMUMS,
): Partial<Record<BotType, string>> {
  const pins: Partial<Record<BotType, string>> = {};
  for (const type of BotType.options) {
    const entry = catalogue[type];
    if (entry === undefined) continue;
    if (promptFiles(entry).some((file) => promptTexts[file] === undefined)) continue;
    pins[type] = promptPin(catalogue, type, promptTexts, schemas, minimums);
  }
  return pins;
}
