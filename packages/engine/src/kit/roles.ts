/**
 * The studio kit's role map and lock formats (R/Q plan §2, FROZEN before W1) and the resolution rules R1's loader
 * enforces:
 * - **Ids.** A skill id is its folder path under `studio-kit/skills/` (`ours/tester-api`, `phaser/tweens`, `pixijs`).
 * - **Tokens.** Only `{engine}` (an `EngineId`) and a trailing `/*` (the direct child skill folders).
 * - **Merging.** `core` and `onDemand` merge base → `byEngine[engine]` → `byPersona[persona]`, duplicates dropped; an id
 *   in both lists stays in `core` only.
 * - **Missing roles** get no skills (not an error).
 */
import { EngineId, StudioRole } from "@ce/contracts";
import { z } from "zod";

/** One folder name in a skill id or a lock file path. */
const SEGMENT = /^[a-z0-9][a-z0-9._-]{0,79}$/;
const FILE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

const isId = (s: string): boolean => s.split("/").every((seg) => SEGMENT.test(seg));

/** A role-map entry: an id, optionally with `{engine}` tokens and a trailing `/*`. */
const SkillRef = z
  .string()
  .max(160)
  .refine(
    (s) => {
      const body = s.endsWith("/*") ? s.slice(0, -2) : s;
      const plain = body.replaceAll("{engine}", "engine");
      return !plain.includes("{") && !plain.includes("}") && !plain.includes("*") && isId(plain);
    },
    { message: "a skill id: folder names, optional {engine} tokens and a trailing /*" },
  );
const SkillRefs = z.array(SkillRef).max(64);

const Layer = z.strictObject({ core: SkillRefs.optional(), onDemand: SkillRefs.optional() });

const RoleSkills = z.strictObject({
  core: SkillRefs.optional(),
  onDemand: SkillRefs.optional(),
  byEngine: z.partialRecord(EngineId, Layer).optional(),
  byPersona: z.record(z.string().regex(/^[a-z][a-z0-9-]{0,31}$/), Layer).optional(),
});

/** The roles the map may name: every studio role but the Director (whose prompt has no skills). */
export const KitRole = StudioRole.exclude(["director"]);
export type KitRole = z.infer<typeof KitRole>;

/** `studio-kit/roles.json`. */
export const RolesMap = z.strictObject({
  v: z.literal(1),
  roles: z.partialRecord(KitRole, RoleSkills),
});
export type RolesMap = z.infer<typeof RolesMap>;
export type RoleSkills = z.infer<typeof RoleSkills>;

/** A lock file path inside a skill folder: relative, `/`-separated, no `..`. */
const LockFilePath = z
  .string()
  .max(256)
  .refine((p) => p.split("/").every((seg) => FILE_SEGMENT.test(seg) && seg !== ".."), {
    message: "a relative file path inside the skill folder",
  });

const LockEntry = z.looseObject({
  files: z.record(LockFilePath, z.looseObject({ sha256: z.string().regex(/^[0-9a-f]{64}$/) })),
});

/** `studio-kit/skills-lock.json`: only what the loader reads (the `files` of each `skills/<id>` entry). */
export const SkillsLock = z.looseObject({
  skills: z.record(
    z.string().refine((k) => k.startsWith("skills/") && isId(k.slice("skills/".length)), {
      message: "a lock key is skills/<id>",
    }),
    LockEntry,
  ),
});
export type SkillsLock = z.infer<typeof SkillsLock>;

/** What a role's view resolves to, ids in order. */
export interface ResolvedSkills {
  core: string[];
  onDemand: string[];
}

/** The resolution context: an engine (coders, builders, artists) and a persona (critics). */
export interface ResolveOptions {
  engine?: EngineId;
  persona?: string;
}

/**
 * Resolves one role's skills. `children(prefix)` lists the direct child skill folders for a trailing `/*` (the
 * loader reads them from disk and requires each to be locked). An entry that needs `{engine}` is left out when no
 * engine is given (the brief has not chosen one yet).
 */
export function resolveSkills(
  role: RoleSkills | undefined,
  o: ResolveOptions,
  children: (prefix: string) => readonly string[],
): ResolvedSkills {
  if (role === undefined) return { core: [], onDemand: [] };
  const layers = [
    role,
    o.engine === undefined ? undefined : role.byEngine?.[o.engine],
    o.persona === undefined ? undefined : role.byPersona?.[o.persona],
  ];
  const expand = (refs: readonly string[] | undefined): string[] =>
    (refs ?? []).flatMap((ref) => {
      if (ref.includes("{engine}") && o.engine === undefined) return [];
      const id = ref.replaceAll("{engine}", o.engine ?? "");
      return id.endsWith("/*") ? children(id.slice(0, -2)) : [id];
    });
  const core = [...new Set(layers.flatMap((l) => expand(l?.core)))];
  const inCore = new Set(core);
  const onDemand = [...new Set(layers.flatMap((l) => expand(l?.onDemand)))].filter(
    (id) => !inCore.has(id),
  );
  return { core, onDemand };
}

/** Every (engine, persona) a role's map can resolve under, for the loader's up-front checks. */
export function resolveContexts(role: RoleSkills): ResolveOptions[] {
  const engines: (EngineId | undefined)[] = [undefined, ...EngineId.options];
  const personas: (string | undefined)[] = [undefined, ...Object.keys(role.byPersona ?? {})];
  return engines.flatMap((engine) =>
    personas.map((persona) => ({
      ...(engine !== undefined ? { engine } : {}),
      ...(persona !== undefined ? { persona } : {}),
    })),
  );
}
