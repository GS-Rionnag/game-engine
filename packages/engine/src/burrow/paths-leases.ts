/**
 * Path leases and write checks for studio orders (WO12.B3a, Phase N §2.1, §2.2, §2.6). Pure: no `node:*`, no timers.
 *
 * - **Leases.** An order's write globs are leased at admission: `acquire` takes them iff none overlaps (folded, whole
 *   segments) a glob another order holds; `release` drops every glob an order holds. `slots.ts` keeps the mystery
 *   slot leases beside these until D1e.
 * - **Write checks.** `checkWrites(type, spec, wb)` resolves the globs an order may write, or says why not: every glob
 *   inside the role's `ROLE_WRITE_ROOTS`, none overlapping `READ_ONLY_FOR_BOTS` (`globsOverlap`, so `src/**` is
 *   refused for touching `src/ce/**`); coder, artist, sound and scribe orders need a design `module` they own (writes
 *   default to its paths and must lie inside them); the designer writes exactly `design.md`; the archivist (and every
 *   role without write roots) writes nothing; the Builder writes only exact paths named by an error diagnostic of the
 *   current failing test build (by default all of them). The Builder's exemption from `module` does not exempt it from
 *   READ_ONLY_FOR_BOTS.
 */
import {
  globCovers,
  globsOverlap,
  MODULE_OWNERS,
  type ModuleId,
  type OrderId,
  type PathGlob,
  PathGlob as PathGlobSchema,
  READ_ONLY_FOR_BOTS,
  ROLE_WRITE_ROOTS,
} from "@ce/contracts";
import type { OrderRecord, PathLease, PathLeases, Workbench } from "./types";

// ── leases ──────────────────────────────────────────────────────────────────────────────────────

/**
 * Whether two globs share a path (folded, whole segments). Fails closed: a glob that does not parse overlaps
 * everything, so a malformed lease can never let a writer through.
 */
export function overlaps(a: string, b: string): boolean {
  try {
    return globsOverlap(a, b);
  } catch {
    return true;
  }
}

export class PathLeaseHeld extends Error {
  constructor(
    readonly glob: string,
    readonly held: PathLease,
    readonly wanted: OrderId,
  ) {
    super(
      `${glob} overlaps ${held.glob}, leased by order ${held.order}; ${wanted} cannot write it`,
    );
    this.name = "PathLeaseHeld";
  }
}

/** The first held lease of another order that one of `globs` overlaps, with the glob; null when all are free. */
export function blocker(
  l: Partial<PathLeases>,
  order: OrderId,
  globs: readonly string[],
): { glob: string; held: PathLease } | null {
  for (const glob of globs) {
    for (const held of l.held ?? []) {
      if (held.order !== order && overlaps(glob, held.glob)) return { glob, held };
    }
  }
  return null;
}

/** Whether `order` may lease all of `globs` now. @public (the scheduler's check, B3b) */
export const canAcquire = (
  l: Partial<PathLeases>,
  order: OrderId,
  globs: readonly string[],
): boolean => blocker(l, order, globs) === null;

/**
 * The table with `order` holding `globs` as well, in the given order (a glob it already holds is not repeated);
 * throws `PathLeaseHeld` when one overlaps another order's lease. No globs: the table unchanged.
 */
export function acquire<L extends Partial<PathLeases>>(
  l: L,
  order: OrderId,
  globs: readonly PathGlob[],
): L {
  if (globs.length === 0) return l;
  const b = blocker(l, order, globs);
  if (b) throw new PathLeaseHeld(b.glob, b.held, order);
  const held = [...(l.held ?? [])];
  for (const glob of globs) {
    if (!held.some((h) => h.order === order && h.glob === glob)) held.push({ glob, order });
  }
  return { ...l, held };
}

/** The table without any glob `order` holds; unchanged (same object) when it has no `held` list. */
export function release<L extends Partial<PathLeases>>(l: L, order: OrderId): L {
  if (l.held === undefined) return l;
  return { ...l, held: l.held.filter((h) => h.order !== order) };
}

/** The globs `order` holds, in lease order. */
export const heldBy = (l: Partial<PathLeases>, order: OrderId): PathGlob[] =>
  (l.held ?? []).filter((h) => h.order === order).map((h) => h.glob);

// ── write checks ────────────────────────────────────────────────────────────────────────────────

export const WRITE_REFUSAL_CODES = [
  "unknown-role",
  "invalid-glob",
  "writes-nothing",
  "outside-role",
  "read-only",
  "module-required",
  "module-not-allowed",
  "no-design",
  "unknown-module",
  "module-owner",
  "outside-module",
  "design-only",
  "no-failing-build",
  "not-diagnosed",
] as const;
/** Why `checkWrites` refused. @public (B4's validate reports these) */
export type WriteRefusalCode = (typeof WRITE_REFUSAL_CODES)[number];

export type WriteCheck =
  | { ok: true; globs: PathGlob[]; module?: ModuleId }
  | { ok: false; code: WriteRefusalCode; message: string };

/** What `checkWrites` reads of an order's spec. */
export interface WriteSpec {
  writes?: readonly string[] | undefined;
  module?: string | undefined;
}

const DESIGN = "design.md";
const MODULE_ROLES: ReadonlySet<string> = new Set(MODULE_OWNERS);
const ROOTS: Readonly<Partial<Record<string, readonly PathGlob[]>>> = ROLE_WRITE_ROOTS;

const refuse = (code: WriteRefusalCode, message: string): WriteCheck => ({
  ok: false,
  code,
  message,
});

const isGlob = (g: string): boolean => PathGlobSchema.safeParse(g).success;
const isSubtree = (g: string): boolean => g.endsWith("/**");
const coversSafe = (outer: string, inner: string): boolean => {
  try {
    return globCovers(outer, inner);
  } catch {
    return false;
  }
};

/** Every glob parses, lies inside the role's roots and touches no read-only path. */
function checkGlobs(type: string, globs: readonly string[]): WriteCheck | null {
  const roots = ROOTS[type] ?? [];
  for (const g of globs) {
    if (!isGlob(g)) return refuse("invalid-glob", `"${g}" is not a project path or dir/** glob`);
    if (!roots.some((r) => coversSafe(r, g))) {
      return refuse("outside-role", `A ${type} may not write "${g}" (only ${roots.join(", ")})`);
    }
    const ro = READ_ONLY_FOR_BOTS.find((r) => overlaps(r, g));
    if (ro !== undefined)
      return refuse("read-only", `"${g}" touches ${ro}, which bots may not write`);
  }
  return null;
}

/** The current failing test build's error files (as spelled), first-seen order; null when the test build passes. */
function diagnosedFiles(wb: Pick<Workbench, "build">): string[] | null {
  const test = wb.build?.test;
  if (!test || test.ok) return null;
  const out: string[] = [];
  for (const d of test.diagnostics) {
    if (d.severity === "error" && d.file !== undefined && !out.includes(d.file)) out.push(d.file);
  }
  return out;
}

function builderWrites(spec: WriteSpec, wb: Pick<Workbench, "build">): WriteCheck {
  const named = diagnosedFiles(wb);
  if (named === null) {
    return refuse("no-failing-build", "The Builder works only while the test build fails");
  }
  const writable = named.filter((p) => checkGlobs("builder", [p]) === null);
  const globs = spec.writes ?? writable;
  if (globs.length === 0) {
    return refuse(
      "not-diagnosed",
      "No error in the failing test build names a file the Builder may write",
    );
  }
  for (const g of globs) {
    if (isSubtree(g) || !named.some((p) => isGlob(g) && coversSafe(g, p) && coversSafe(p, g))) {
      return refuse(
        "not-diagnosed",
        `"${g}" is not a file named by an error in the failing test build`,
      );
    }
  }
  return checkGlobs("builder", globs) ?? { ok: true, globs: [...globs] };
}

function moduleWrites(type: string, spec: WriteSpec, wb: Pick<Workbench, "design">): WriteCheck {
  if (spec.module === undefined)
    return refuse("module-required", `A ${type} order needs a design module`);
  if (!wb.design)
    return refuse("no-design", `There is no design yet, so no module "${spec.module}"`);
  const mod = wb.design.modules.find((m) => m.id === spec.module);
  if (!mod) return refuse("unknown-module", `The design has no module "${spec.module}"`);
  if (mod.owner !== type) {
    return refuse(
      "module-owner",
      `Module "${mod.id}" belongs to the ${mod.owner}, not the ${type}`,
    );
  }
  const globs = spec.writes ?? mod.paths;
  const bad = checkGlobs(type, globs);
  if (bad) return bad;
  for (const g of globs) {
    if (!mod.paths.some((p) => coversSafe(p, g))) {
      return refuse(
        "outside-module",
        `"${g}" is outside module "${mod.id}" (${mod.paths.join(", ")})`,
      );
    }
  }
  return { ok: true, globs: [...globs], module: mod.id };
}

/**
 * The shared resolver (B3a §8): the write check of one order as `order.admit` will run it — its record's `module` and
 * `writes`, else its spec's. The scheduler, the duplicate guard and the notices call it BEFORE journaling an admit, so a
 * refused order is failed instead of throwing at the reducer.
 */
export function resolveOrderWrites(
  o: Pick<OrderRecord, "botType" | "spec" | "module" | "writes">,
  wb: Pick<Workbench, "design" | "build">,
): WriteCheck {
  const module = o.module ?? o.spec.module;
  const writes = o.writes ?? o.spec.writes;
  return checkWrites(
    o.botType,
    { ...(writes !== undefined ? { writes } : {}), ...(module !== undefined ? { module } : {}) },
    wb,
  );
}

/**
 * The globs an order of `type` may write (§2.1), resolved from its spec and the workbench, or why it may not run:
 * module roles need their own module; the designer, the Builder and the archivist are exempt from `module` (and may
 * not name one); roles without write roots write nothing.
 */
export function checkWrites(
  type: string,
  spec: WriteSpec,
  wb: Pick<Workbench, "design" | "build">,
): WriteCheck {
  const roots = ROOTS[type];
  if (roots === undefined) return refuse("unknown-role", `The ${type} role is not available yet`);
  if (MODULE_ROLES.has(type)) return moduleWrites(type, spec, wb);
  if (spec.module !== undefined) {
    return refuse("module-not-allowed", `A ${type} order does not build a design module`);
  }
  if (type === "builder") return builderWrites(spec, wb);
  if (type === "designer") {
    const globs = spec.writes ?? [DESIGN];
    if (globs.length !== 1 || globs[0] !== DESIGN) {
      return refuse("design-only", `The designer writes exactly ${DESIGN}`);
    }
    return { ok: true, globs: [DESIGN] };
  }
  if (roots.length === 0) {
    return spec.writes?.length
      ? refuse("writes-nothing", `A ${type} writes no files itself`)
      : { ok: true, globs: [] };
  }
  // Every role with roots is handled above; a new one needs its own rule here.
  return refuse("unknown-role", `No write rule for the ${type} role`);
}
