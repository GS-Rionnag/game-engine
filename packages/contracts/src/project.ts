import { z } from "zod";
import {
  ENGINE_OWNED,
  FILE_LIMITS,
  foldKey,
  globCovers,
  globsOverlap,
  PathGlob,
  ProjectPath,
  READ_ONLY_FOR_BOTS,
} from "./paths";

/**
 * Game projects: ids, roles and their write roots, file records, engine pins, `game.json`, the Designer's design
 * metadata and build results. Imports only `./paths` (never ipc or orchestrator), so either may import this file.
 * Everything here may come from a bot or a game page: every string and array is bounded and objects are strict.
 */

/**
 * Cross-field refines run only on data that is otherwise valid: zod 4 still runs an object's refines after a field's
 * own (non-aborting) check failed, and the glob helpers throw on a malformed path.
 */
const ONLY_IF_VALID = {
  when: (payload: { issues: readonly unknown[] }) => payload.issues.length === 0,
};

// ── ids ────────────────────────────────────────────────────────────────────────

/** The studio's roles. `BotType` narrows to these; keyed maps use this list, not `BotType`. */
export const STUDIO_ROLES = [
  "director",
  "archivist",
  "designer",
  "coder",
  "artist",
  "sound",
  "scribe",
  "inspector",
  "builder",
  "tester",
  "critic",
] as const;
export const StudioRole = z.enum(STUDIO_ROLES);
export type StudioRole = z.infer<typeof StudioRole>;

/** World ids name a directory under the worlds dir, so they are a safe slug. (Re-exported by ipc.ts.) */
export const WorldIdSlug = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);

/** Lowercase only: a game id names a folder on case-insensitive disks. */
export const GameId = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,127}$/);
export type GameId = z.infer<typeof GameId>;

export const ProjectRef = z.strictObject({ worldId: WorldIdSlug, gameId: GameId });
export type ProjectRef = z.infer<typeof ProjectRef>;

/** Engine-assigned id of one recorded route. */
export const RouteId = z.string().regex(/^r-\d{1,6}$/);
export type RouteId = z.infer<typeof RouteId>;

export const Sha256 = z.string().regex(/^[0-9a-f]{64}$/);
export type Sha256 = z.infer<typeof Sha256>;

/** Lineage of a remix: its parent, the first game of the line, and how many remixes deep it is. */
export const Lineage = z
  .strictObject({ parent: GameId, root: GameId, generation: z.int().min(1).max(999) })
  .refine((l) => (l.generation === 1) === (l.parent === l.root), {
    message: "A first remix's parent is its root; a later one's parent is not",
    ...ONLY_IF_VALID,
  });
export type Lineage = z.infer<typeof Lineage>;

// ── roles and write roots ──────────────────────────────────────────────────────

/**
 * Where each role may write (§2.1), always minus READ_ONLY_FOR_BOTS. Keyed by STUDIO_ROLES (not BotType, which lives
 * in orchestrator.ts and would make a cycle). The archivist writes nothing itself: the engine renders `lore/`.
 */
export const ROLE_WRITE_ROOTS: Readonly<Record<StudioRole, readonly PathGlob[]>> = {
  director: [],
  archivist: [],
  designer: ["design.md"],
  coder: ["src/**"],
  artist: ["assets/**", "src/assets/**"],
  sound: ["sounds/**", "src/audio/**"],
  scribe: ["src/text/**"],
  inspector: [],
  builder: ["src/**"],
  tester: [],
  critic: [],
};

// ── files ──────────────────────────────────────────────────────────────────────

/**
 * Who wrote a file: an order id, the engine, or the customer (uploads). The order-id shape matches orchestrator.ts's
 * `OrderId`; it is not imported from there so this file stays free of a project ↔ orchestrator cycle.
 */
export const FileAuthor = z.union([
  z.literal("engine"),
  z.literal("customer"),
  z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
]);
export type FileAuthor = z.infer<typeof FileAuthor>;

export const FileEntry = z.strictObject({
  hash: Sha256,
  bytes: z.int().min(0).max(FILE_LIMITS.binaryBytes),
  /** `wb.version` at commit. */
  version: z.int().min(0),
  by: FileAuthor,
  deleted: z.literal(true).optional(),
});
export type FileEntry = z.infer<typeof FileEntry>;

// ── engines and media ──────────────────────────────────────────────────────────

export const ENGINE_IDS = ["phaser", "pixi", "three", "canvas"] as const;
export const EngineId = z.enum(ENGINE_IDS);
export type EngineId = z.infer<typeof EngineId>;

export const PHYSICS_IDS = ["none", "arcade", "matter", "planck", "rapier2d", "rapier3d"] as const;
export const PhysicsId = z.enum(PHYSICS_IDS);
export type PhysicsId = z.infer<typeof PhysicsId>;

export type EnginePin = {
  readonly version: string;
  readonly physics: readonly PhysicsId[];
  readonly dims: "2d" | "3d";
};

/** Pinned engine versions and the physics each supports (S1 §3). */
export const ENGINE_PINS = {
  phaser: { version: "4.2.1", physics: ["none", "arcade", "matter"], dims: "2d" },
  pixi: { version: "8.23.0", physics: ["none", "rapier2d"], dims: "2d" },
  three: { version: "0.187.0", physics: ["none", "rapier3d"], dims: "3d" },
  canvas: { version: "template-1", physics: ["none", "planck"], dims: "2d" },
} as const satisfies Record<EngineId, EnginePin>;

export const PHYSICS_PINS = {
  rapier2d: "0.21.0",
  rapier3d: "0.21.0",
  planck: "1.5.1",
} as const satisfies Partial<Record<PhysicsId, string>>;

export const ArtSource = z.enum(["code", "ai-image", "uploads"]);
export type ArtSource = z.infer<typeof ArtSource>;
/**
 * Where sound comes from. "internet": free CC0 / public-domain sounds the engine downloads (offered only when no AI-audio
 * key is set); every such file carries an `AssetProvenance` record and a line in `sounds/CREDITS.json`.
 */
export const SoundSource = z.enum(["procedural", "ai-audio", "internet", "uploads", "none"]);
export type SoundSource = z.infer<typeof SoundSource>;
export const AiAudioProvider = z.enum(["elevenlabs", "stability"]);
export type AiAudioProvider = z.infer<typeof AiAudioProvider>;

// ── controls ───────────────────────────────────────────────────────────────────

export const ActionId = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/);
export type ActionId = z.infer<typeof ActionId>;

/** A `KeyboardEvent.code`, e.g. `KeyA`, `ArrowLeft`, `Space`. */
export const KeyCode = z.string().regex(/^[A-Za-z0-9]{1,24}$/);
export type KeyCode = z.infer<typeof KeyCode>;

export const MouseInput = z.enum(["left", "right", "middle", "move"]);
export type MouseInput = z.infer<typeof MouseInput>;
export const GamepadInput = z.string().regex(/^(button[0-9]{1,2}|axis[0-3][+-])$/);
export type GamepadInput = z.infer<typeof GamepadInput>;

export const ActionBinding = z
  .strictObject({
    id: ActionId,
    label: z.string().min(1).max(40),
    keys: z.array(KeyCode).max(4),
    mouse: z.array(MouseInput).max(4).optional(),
    gamepad: z.array(GamepadInput).max(4).optional(),
  })
  .refine((b) => b.keys.length + (b.mouse?.length ?? 0) + (b.gamepad?.length ?? 0) >= 1, {
    message: "An action needs at least one key, mouse or gamepad binding",
    ...ONLY_IF_VALID,
  });
export type ActionBinding = z.infer<typeof ActionBinding>;

/** Each input a binding uses, as a comparable key (key codes folded). */
function inputKeys(b: ActionBinding): string[] {
  return [
    ...b.keys.map((k) => `key:${k.toLowerCase()}`),
    ...(b.mouse ?? []).map((m) => `mouse:${m}`),
    ...(b.gamepad ?? []).map((g) => `pad:${g}`),
  ];
}

export const ActionMap = z
  .strictObject({ actions: z.array(ActionBinding).min(1).max(24), pointer: z.boolean() })
  .superRefine((m, ctx) => {
    const ids = new Set<string>();
    const inputs = new Map<string, string>();
    for (const [i, a] of m.actions.entries()) {
      if (ids.has(a.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["actions", i, "id"],
          message: `Action "${a.id}" is listed twice`,
        });
      }
      ids.add(a.id);
      for (const input of inputKeys(a)) {
        const other = inputs.get(input);
        if (other !== undefined) {
          ctx.addIssue({
            code: "custom",
            path: ["actions", i],
            message: `${input} is bound to both "${other}" and "${a.id}"`,
          });
        }
        inputs.set(input, a.id);
      }
    }
  }, ONLY_IF_VALID);
export type ActionMap = z.infer<typeof ActionMap>;

// ── checks and game.json ───────────────────────────────────────────────────────

/**
 * A win or lose check: a PURE `(sim: DeepReadonly<Sim>) => boolean` export of a `.ts` module under `src/`, never under
 * ENGINE_OWNED. The bridge calls it on a frozen clone of the sim store after each frame; a throw or non-boolean counts
 * as false and files a finding.
 */
export const CheckRef = z
  .strictObject({
    module: ProjectPath,
    export: z.string().regex(/^[A-Za-z_$][\w$]{0,63}$/),
    summary: z.string().min(1).max(300),
  })
  .superRefine((c, ctx) => {
    const key = foldKey(c.module);
    if (!key.startsWith("src/") || !key.endsWith(".ts")) {
      ctx.addIssue({
        code: "custom",
        path: ["module"],
        message: "A check lives in a .ts file under src/",
      });
    } else if (ENGINE_OWNED.some((g) => globCovers(g, c.module))) {
      ctx.addIssue({
        code: "custom",
        path: ["module"],
        message: `${c.module} is engine-owned`,
      });
    }
  }, ONLY_IF_VALID);
export type CheckRef = z.infer<typeof CheckRef>;

const Semver = z.string().regex(/^(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,5})$/);

function unique<T>(xs: readonly T[]): boolean {
  return new Set(xs).size === xs.length;
}

/** `game.json`: written only by the engine, from the approved brief and the design. */
export const GameJson = z
  .strictObject({
    schema: z.literal(1),
    gameId: GameId,
    worldId: WorldIdSlug,
    title: z.string().min(1).max(80),
    pitch: z.string().min(1).max(400).optional(),
    engine: EngineId,
    engineVersion: z.string().min(1).max(32),
    physics: PhysicsId,
    template: z.strictObject({ id: EngineId, version: Semver }),
    viewport: z.strictObject({
      width: z.int().min(320).max(3840),
      height: z.int().min(240).max(2160),
    }),
    controls: ActionMap,
    testerApi: z.literal(1),
    winCheck: CheckRef,
    loseCheck: CheckRef.optional(),
    art: z.strictObject({ sources: z.array(ArtSource).min(1).max(3) }),
    sound: z.strictObject({ sources: z.array(SoundSource).min(1).max(3) }),
    briefVersion: z.int().min(1),
    lineage: Lineage.optional(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .superRefine((g, ctx) => {
    const pin: EnginePin = ENGINE_PINS[g.engine];
    if (g.engineVersion !== pin.version) {
      ctx.addIssue({
        code: "custom",
        path: ["engineVersion"],
        message: `${g.engine} is pinned to ${pin.version}`,
      });
    }
    if (!pin.physics.includes(g.physics)) {
      ctx.addIssue({
        code: "custom",
        path: ["physics"],
        message: `${g.engine} supports physics: ${pin.physics.join(", ")}`,
      });
    }
    if (g.template.id !== g.engine) {
      ctx.addIssue({
        code: "custom",
        path: ["template", "id"],
        message: "The template must be the engine's",
      });
    }
    if (!unique(g.art.sources)) {
      ctx.addIssue({ code: "custom", path: ["art", "sources"], message: "Sources repeat" });
    }
    if (!unique(g.sound.sources)) {
      ctx.addIssue({ code: "custom", path: ["sound", "sources"], message: "Sources repeat" });
    } else if (g.sound.sources.includes("none") && g.sound.sources.length > 1) {
      ctx.addIssue({
        code: "custom",
        path: ["sound", "sources"],
        message: '"none" stands alone',
      });
    }
    if (g.lineage && (g.lineage.parent === g.gameId || g.lineage.root === g.gameId)) {
      ctx.addIssue({
        code: "custom",
        path: ["lineage"],
        message: "A game cannot be its own parent or root",
      });
    }
    if (Date.parse(g.updatedAt) < Date.parse(g.createdAt)) {
      ctx.addIssue({
        code: "custom",
        path: ["updatedAt"],
        message: "updatedAt is before createdAt",
      });
    }
  }, ONLY_IF_VALID);
export type GameJson = z.infer<typeof GameJson>;

// ── design metadata ────────────────────────────────────────────────────────────

export const ModuleId = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/);
export type ModuleId = z.infer<typeof ModuleId>;

/** Roles that own design modules. */
export const MODULE_OWNERS = ["coder", "artist", "sound", "scribe"] as const;
export const ModuleOwner = z.enum(MODULE_OWNERS);
export type ModuleOwner = z.infer<typeof ModuleOwner>;

export const ModuleEntry = z.strictObject({
  id: ModuleId,
  owner: ModuleOwner,
  paths: z.array(PathGlob).min(1).max(8),
  purpose: z.string().min(1).max(300),
  dependsOn: z.array(ModuleId).max(8),
});
export type ModuleEntry = z.infer<typeof ModuleEntry>;

export const LevelId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/);

/** Ids of modules on a `dependsOn` cycle, or null. Unknown ids are reported elsewhere. */
function findCycle(modules: readonly ModuleEntry[]): string[] | null {
  const deps = new Map(modules.map((m) => [m.id, m.dependsOn]));
  const state = new Map<string, "open" | "done">();
  const stack: string[] = [];
  const visit = (id: string): string[] | null => {
    const s = state.get(id);
    if (s === "done") return null;
    if (s === "open") return [...stack.slice(stack.indexOf(id)), id];
    state.set(id, "open");
    stack.push(id);
    for (const d of deps.get(id) ?? []) {
      if (!deps.has(d)) continue;
      const cycle = visit(d);
      if (cycle) return cycle;
    }
    stack.pop();
    state.set(id, "done");
    return null;
  };
  for (const m of modules) {
    const cycle = visit(m.id);
    if (cycle) return cycle;
  }
  return null;
}

function checkCovered(
  check: CheckRef,
  field: "winCheck" | "loseCheck",
  modules: readonly ModuleEntry[],
  ctx: z.core.$RefinementCtx,
): void {
  const covered = modules.some(
    (m) => m.owner === "coder" && m.paths.some((g) => globCovers(g, check.module)),
  );
  if (!covered) {
    ctx.addIssue({
      code: "custom",
      path: [field, "module"],
      message: `${check.module} is not inside any coder module`,
    });
  }
}

/**
 * The Designer's metadata (`design.set`). Physics is chosen here; whether it fits the brief's engine is checked by B4
 * against the approved brief (DesignMeta has no engine field).
 */
export const DesignMeta = z
  .strictObject({
    schema: z.literal(1),
    coreLoop: z.string().min(1).max(400),
    controls: ActionMap,
    winCheck: CheckRef,
    loseCheck: CheckRef.optional(),
    physics: PhysicsId,
    physicsConstants: z
      .record(z.string().regex(/^[a-z][a-zA-Z0-9]{0,31}$/), z.number())
      .refine((r) => Object.keys(r).length <= 24, {
        message: "At most 24 physics constants",
        ...ONLY_IF_VALID,
      })
      .optional(),
    modules: z.array(ModuleEntry).min(1).max(40),
    levels: z
      .array(z.strictObject({ id: LevelId, summary: z.string().min(1).max(200) }))
      .max(30)
      .refine((ls) => unique(ls.map((l) => l.id)), {
        message: "Level ids repeat",
        ...ONLY_IF_VALID,
      })
      .optional(),
    testerNotes: z.string().min(1).max(600).optional(),
  })
  .superRefine((d, ctx) => {
    const ids = new Set<string>();
    for (const [i, m] of d.modules.entries()) {
      if (ids.has(m.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["modules", i, "id"],
          message: `Module "${m.id}" is listed twice`,
        });
      }
      ids.add(m.id);
    }

    const all = d.modules.flatMap((m, i) => m.paths.map((p, j) => ({ p, i, j })));
    for (const [k, a] of all.entries()) {
      const at = ["modules", a.i, "paths", a.j];
      const roots = ROLE_WRITE_ROOTS[d.modules[a.i]?.owner ?? "coder"];
      if (!roots.some((r) => globCovers(r, a.p))) {
        ctx.addIssue({
          code: "custom",
          path: at,
          message: `${a.p} is outside ${d.modules[a.i]?.owner}'s roots (${roots.join(", ")})`,
        });
      }
      const ro = READ_ONLY_FOR_BOTS.find((r) => globsOverlap(r, a.p));
      if (ro) {
        ctx.addIssue({ code: "custom", path: at, message: `${a.p} overlaps read-only ${ro}` });
      }
      for (const b of all.slice(k + 1)) {
        if (globsOverlap(a.p, b.p)) {
          ctx.addIssue({
            code: "custom",
            path: ["modules", b.i, "paths", b.j],
            message: `${b.p} overlaps ${a.p} (module "${d.modules[a.i]?.id}")`,
          });
        }
      }
    }

    for (const [i, m] of d.modules.entries()) {
      if (!unique(m.dependsOn)) {
        ctx.addIssue({
          code: "custom",
          path: ["modules", i, "dependsOn"],
          message: "dependsOn repeats",
        });
      }
      for (const dep of m.dependsOn) {
        if (!ids.has(dep)) {
          ctx.addIssue({
            code: "custom",
            path: ["modules", i, "dependsOn"],
            message: `Unknown module "${dep}"`,
          });
        }
      }
    }
    const cycle = findCycle(d.modules);
    if (cycle) {
      ctx.addIssue({
        code: "custom",
        path: ["modules"],
        message: `dependsOn cycle: ${cycle.join(" → ")}`,
      });
    }

    checkCovered(d.winCheck, "winCheck", d.modules, ctx);
    if (d.loseCheck) checkCovered(d.loseCheck, "loseCheck", d.modules, ctx);
  }, ONLY_IF_VALID);
export type DesignMeta = z.infer<typeof DesignMeta>;

// ── diagnostics and builds ─────────────────────────────────────────────────────

export const DiagnosticSource = z.enum(["guard", "esbuild", "tsc", "reader", "map", "lint"]);
export type DiagnosticSource = z.infer<typeof DiagnosticSource>;

/** `no-nondeterminism`: Math.random, Date.now, performance.now, rAF time in the sim. */
export const LintRule = z.enum([
  "no-network",
  "no-cdn-url",
  "no-eval",
  "no-worker",
  "no-unknown-asset",
  "no-nondeterminism",
  "no-ce-test",
  "no-global-write",
  "no-prototype-write",
  "no-ce-internal-import",
]);
export type LintRule = z.infer<typeof LintRule>;

export const Diagnostic = z
  .strictObject({
    source: DiagnosticSource,
    severity: z.enum(["error", "warning"]),
    file: ProjectPath.optional(),
    line: z.int().min(1).max(1_000_000).optional(),
    col: z.int().min(1).max(FILE_LIMITS.textBytes).optional(),
    message: z.string().min(1).max(500),
    code: z.string().min(1).max(24).optional(),
    rule: LintRule.optional(),
  })
  .superRefine((d, ctx) => {
    if (d.line !== undefined && d.file === undefined) {
      ctx.addIssue({ code: "custom", path: ["line"], message: "A line needs a file" });
    }
    if (d.col !== undefined && d.line === undefined) {
      ctx.addIssue({ code: "custom", path: ["col"], message: "A column needs a line" });
    }
    if ((d.source === "lint") !== (d.rule !== undefined)) {
      ctx.addIssue({
        code: "custom",
        path: ["rule"],
        message: "Lint diagnostics, and only they, name a rule",
      });
    }
  }, ONLY_IF_VALID);
export type Diagnostic = z.infer<typeof Diagnostic>;

export const BuildMode = z.enum(["test", "play", "export"]);
export type BuildMode = z.infer<typeof BuildMode>;

export const BuildResult = z
  .strictObject({
    mode: BuildMode,
    /** Project key (§2.4). */
    key: Sha256,
    ok: z.boolean(),
    diagnostics: z.array(Diagnostic).max(200),
    counts: z.strictObject({ errors: z.int().min(0), warnings: z.int().min(0) }),
    truncated: z.boolean(),
    durationMs: z.int().min(0),
    /** Dist key (§2.4) and size; only a successful build has one. */
    dist: z.strictObject({ key: Sha256, bytes: z.int().min(0) }).optional(),
  })
  .superRefine((b, ctx) => {
    if (b.ok !== (b.counts.errors === 0)) {
      ctx.addIssue({ code: "custom", path: ["ok"], message: "ok means zero errors" });
    }
    if (b.dist && !b.ok) {
      ctx.addIssue({ code: "custom", path: ["dist"], message: "A failed build has no dist" });
    }
    const errors = b.diagnostics.filter((d) => d.severity === "error").length;
    const warnings = b.diagnostics.length - errors;
    const fits = b.truncated
      ? b.counts.errors >= errors && b.counts.warnings >= warnings
      : b.counts.errors === errors && b.counts.warnings === warnings;
    if (!fits) {
      ctx.addIssue({
        code: "custom",
        path: ["counts"],
        message: "Counts disagree with the diagnostics",
      });
    }
  }, ONLY_IF_VALID);
export type BuildResult = z.infer<typeof BuildResult>;

// ── strings ────────────────────────────────────────────────────────────────────

export const ExtractedString = z.strictObject({
  id: z.string().regex(/^s-\d{1,6}$/),
  text: z.string().min(1).max(500),
  path: ProjectPath,
  line: z.int().min(1).max(1_000_000),
  col: z.int().min(1).max(FILE_LIMITS.textBytes),
  kind: z.enum(["literal", "template-static"]),
  /** Callee or property, e.g. "add.text". */
  context: z.string().min(1).max(80).optional(),
});
export type ExtractedString = z.infer<typeof ExtractedString>;

/** `strings.extract` (Phase T). */
export const StringsReport = z.strictObject({
  /** Project key. */
  key: Sha256,
  strings: z
    .array(ExtractedString)
    .max(5000)
    .refine((ss) => unique(ss.map((s) => s.id)), {
      message: "String ids repeat",
      ...ONLY_IF_VALID,
    }),
  truncated: z.boolean(),
});
export type StringsReport = z.infer<typeof StringsReport>;

// ── provenance and credits (A4) ────────────────────────────────────────────────

/** An https URL without credentials: where a downloaded file, its page or its licence lives. */
const HttpsUrl = z
  .url({ protocol: /^https$/ })
  .max(2000)
  .refine((u) => !/^https:\/\/[^/?#]*@/.test(u), { message: "A URL may not carry credentials" });

/**
 * Licences a downloaded file may have. CC0 and the Public Domain Mark need no credit; CC BY needs the author credited,
 * so a CC BY file is accepted only when the user agreed to attribution terms (`approval.attribution`).
 */
export const ProvenanceLicence = z.enum(["CC0-1.0", "PDM-1.0", "CC-BY-4.0", "CC-BY-3.0"]);
export type ProvenanceLicence = z.infer<typeof ProvenanceLicence>;

const ATTRIBUTION_LICENCES: ReadonlySet<ProvenanceLicence> = new Set(["CC-BY-4.0", "CC-BY-3.0"]);

/** File types a downloaded file may have, with their extensions and project root. */
const PROVENANCE_MIME = {
  "audio/ogg": { root: "sounds", exts: [".ogg"] },
  "audio/mpeg": { root: "sounds", exts: [".mp3"] },
  "audio/wav": { root: "sounds", exts: [".wav"] },
  "image/png": { root: "assets", exts: [".png"] },
  "image/webp": { root: "assets", exts: [".webp"] },
  "image/jpeg": { root: "assets", exts: [".jpg", ".jpeg"] },
} as const;
type ProvenanceMime = keyof typeof PROVENANCE_MIME;
const ProvenanceMime = z.enum(
  Object.keys(PROVENANCE_MIME) as [ProvenanceMime, ...ProvenanceMime[]],
);

const Iso = z.iso.datetime();
const Label = z.string().trim().min(1).max(200);

/**
 * Where one downloaded file came from (S6 §5): kept per file in the game's credits and carried by a remix's
 * `project.import`. The engine downloads (never a bot or the game), checks the file like an upload, and records this.
 * `sha256` is the stored file's hash; `sourceUrl` the page a person can read, `downloadUrl` the exact URL fetched.
 */
export const AssetProvenance = z
  .strictObject({
    path: ProjectPath,
    sha256: Sha256,
    bytes: z.int().min(1).max(FILE_LIMITS.binaryBytes),
    mime: ProvenanceMime,
    durationMs: z.int().min(0).max(3_600_000).optional(),
    title: Label,
    /** The creator as the source states it. */
    author: Label,
    authorUrl: HttpsUrl.optional(),
    sourceUrl: HttpsUrl,
    downloadUrl: HttpsUrl,
    licence: ProvenanceLicence,
    licenceUrl: HttpsUrl,
    /** How the engine established the licence. */
    licenceEvidence: z.strictObject({
      kind: z.enum(["pack-licence-file", "api-field", "upstream-page"]),
      url: HttpsUrl,
      value: z.string().min(1).max(200),
      checkedAt: Iso,
    }),
    origin: z.discriminatedUnion("kind", [
      z.strictObject({
        kind: z.literal("catalogue"),
        catalogue: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
        packId: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/),
        packSha256: Sha256,
        /** The file's path inside the pack. */
        entryPath: z.string().min(1).max(300),
      }),
      z.strictObject({
        kind: z.literal("openverse"),
        itemId: z.string().regex(/^[A-Za-z0-9-]{1,64}$/),
        upstream: z.enum(["freesound", "wikimedia_audio", "jamendo"]),
      }),
    ]),
    retrievedAt: Iso,
    /**
     * The user's per-game permission: the curated catalogue, or the catalogue plus the online fallback.
     * `attribution`: the user agreed to credit authors, which a CC BY file needs.
     */
    approval: z.strictObject({
      by: z.literal("user"),
      at: Iso,
      scope: z.enum(["catalogue", "catalogue+online"]),
      attribution: z.literal(true).optional(),
    }),
    engineVersion: z.string().min(1).max(32),
  })
  .superRefine((p, ctx) => {
    const key = foldKey(p.path);
    const rule = PROVENANCE_MIME[p.mime];
    if (!key.startsWith(`${rule.root}/`) || !rule.exts.some((e) => key.endsWith(e))) {
      ctx.addIssue({
        code: "custom",
        path: ["path"],
        message: `A ${p.mime} file lives under ${rule.root}/ as ${rule.exts.join(" or ")}`,
      });
    }
    if (READ_ONLY_FOR_BOTS.some((g) => globCovers(g, p.path))) {
      ctx.addIssue({ code: "custom", path: ["path"], message: "Not a downloaded file's path" });
    }
    if (ATTRIBUTION_LICENCES.has(p.licence) && p.approval.attribution !== true) {
      ctx.addIssue({
        code: "custom",
        path: ["licence"],
        message: `${p.licence} needs credit; the user did not agree to attribution terms`,
      });
    }
    if (p.origin.kind === "openverse" && p.approval.scope !== "catalogue+online") {
      ctx.addIssue({
        code: "custom",
        path: ["approval", "scope"],
        message: "An online download needs the user's catalogue+online permission",
      });
    }
  }, ONLY_IF_VALID);
export type AssetProvenance = z.infer<typeof AssetProvenance>;

/** Provenance records, one per file (folded path). */
export const ProvenanceList = z
  .array(AssetProvenance)
  .max(FILE_LIMITS.files)
  .refine((ps) => unique(ps.map((p) => foldKey(p.path))), {
    message: "A file has two provenance records",
    ...ONLY_IF_VALID,
  });

/** The line a game's credits must carry when any file came through Openverse (its terms). */
export const OPENVERSE_NOTICE =
  "Some sounds were found using Openverse, which does not endorse or certify them.";

/**
 * `assets/CREDITS.json` and `sounds/CREDITS.json` (ENGINE_OWNED): the engine renders each from the provenance of the
 * files under its root, and the export keeps them.
 */
export const CreditsFile = z
  .strictObject({
    files: ProvenanceList,
    notices: z.array(z.string().min(1).max(200)).max(4).optional(),
  })
  .superRefine((c, ctx) => {
    if (
      c.files.some((p) => p.origin.kind === "openverse") &&
      !c.notices?.includes(OPENVERSE_NOTICE)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["notices"],
        message: "Openverse files need its notice",
      });
    }
  }, ONLY_IF_VALID);
export type CreditsFile = z.infer<typeof CreditsFile>;
