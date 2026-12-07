import { createHash } from "node:crypto";
import {
  type BuildMode,
  BuildResult,
  type Diagnostic,
  foldKey,
  type GameJson,
  type Sha256,
} from "@ce/contracts";
import type { FileRecord } from "../burrow/types";
import { type BundleInput, type BundleOutput, bundleGame } from "./bundle";
import { diagnostic, sortDiagnostics } from "./diagnostics";
import { type DistOutput, makeDist } from "./dist";
import type { EsbuildService } from "./esbuild-service";
import { buildFileMap, type FileMap } from "./file-map";
import { projectKey, stableJson } from "./keys";
import { KIT_CORRUPT_MESSAGE, KitCorruptError, type KitSource } from "./kit";
import { lint } from "./lint";
import { createTypechecker, type Typechecker } from "./typecheck";

/**
 * `build.check` (Phase W+T §1.35, WO12.T13): one build of a project view, as the engine's gate build or as a bot's
 * advisory check.
 *
 * 1. the file map from the store (`buildFileMap`: `FILE_LIMITS`, `refusePath` on every key, kit runtime for
 *    `src/ce/**`); a map with errors stops here, since building a broken input only repeats its errors;
 * 2. esbuild ∥ tsc ∥ lint;
 * 3. merged diagnostics: errors first, then file and line; at most 200, `truncated` past that (counts stay whole);
 * 4. a `BuildResult` parsed by the contract;
 * 5. a dist only for a passing *gate* build.
 *
 * **Advisory** (a bot's `build_check` tool): always a test build of the session's view (committed + its own staged
 * overlay), never a dist, and the caller never journals it as `build.result` or feeds it to a gate.
 *
 * **Never throws** (B10 + C4 carry-forward: an exception inside `afterOrder` would crash the whole build): a damaged
 * kit becomes a failed result with the fixed kit message, and any other failure a failed result with a fixed internal
 * message (details never reach the bot or the journal). Both carry an `ENGINE_FAILURE_CODES` code (`isEngineFailure`). `runBuild` is the throwing core the build worker (T14) uses,
 * so it can restart on a dead esbuild service before giving up.
 */

export const MAX_DIAGNOSTICS = 200;

export const BUILD_INTERNAL_MESSAGE =
  "The build failed inside the engine, not because of the game's code. It runs again after the next change.";

/** The tools a build runs: esbuild, the type-check and the lint (in-process here; the worker wraps the same). */
export interface BuildTools {
  bundle(i: BundleInput): Promise<BundleOutput>;
  typecheck(map: FileMap, kit: KitSource): Promise<Diagnostic[]>;
  lint(map: FileMap): Diagnostic[];
}

/** The tools over one esbuild service and one type-checker (its LRU of builder programs persists across builds). */
export function localBuildTools(
  svc: EsbuildService,
  typechecker: Typechecker = createTypechecker(),
): BuildTools {
  return {
    bundle: (i) => bundleGame(svc, i),
    typecheck: (map, kit) => typechecker.check(map, kit),
    lint: (map) => lint(map),
  };
}

export type BuildPurpose = "gate" | "advisory";

export interface BuildCheckInput {
  /** The project view: committed files (gate) or committed + the session's overlay (advisory). Tombstones skipped. */
  files: readonly FileRecord[];
  /** A verified blob read. */
  read(h: Sha256): Promise<Uint8Array>;
  /** The verified kit; may reject with `KitCorruptError`. */
  kit(): Promise<KitSource>;
  mode: BuildMode;
  purpose: BuildPurpose;
  /** Clock for `durationMs` (ms). */
  now?(): number;
}

export interface BuildCheckOutput {
  result: BuildResult;
  /** Only for a passing gate build. */
  dist?: DistOutput;
}

const sha256 = (s: string): Sha256 => createHash("sha256").update(s).digest("hex");

/** The key of a view whose project key can't be computed (no valid game.json, or no kit): the files alone. */
export function viewKey(files: readonly FileRecord[]): Sha256 {
  const live = files
    .filter((f) => !f.deleted)
    .map((f) => [foldKey(f.path), f.hash] as const)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return sha256(`ce-view-key-1\n${stableJson(live)}`);
}

function modeOf(i: Pick<BuildCheckInput, "mode" | "purpose">): BuildMode {
  return i.purpose === "advisory" ? "test" : i.mode;
}

function result(
  mode: BuildMode,
  key: Sha256,
  all: readonly Diagnostic[],
  durationMs: number,
  dist?: DistOutput,
): BuildResult {
  const sorted = sortDiagnostics(all);
  const errors = sorted.filter((d) => d.severity === "error").length;
  const shown = sorted.slice(0, MAX_DIAGNOSTICS);
  return BuildResult.parse({
    mode,
    key,
    ok: errors === 0,
    diagnostics: shown,
    counts: { errors, warnings: sorted.length - errors },
    truncated: shown.length < sorted.length,
    durationMs: Math.max(0, Math.round(durationMs)),
    ...(dist && errors === 0 ? { dist: { key: dist.key, bytes: dist.bytes } } : {}),
  });
}

/**
 * Codes on the one diagnostic of a build that failed in the engine, not in the game: never the bots' to fix, so
 * Phase R must not bounce them to the Director or a builder as file diagnostics (`isEngineFailure`). @public
 */
export const ENGINE_FAILURE_CODES = { internal: "engine-internal", kit: "kit-corrupt" } as const;

/** A failed result with one fixed message — a damaged kit, or an internal error — marked by its code. */
export function failedBuild(
  i: Pick<BuildCheckInput, "files" | "mode" | "purpose">,
  message: string,
  durationMs = 0,
): BuildResult {
  const code =
    message === KIT_CORRUPT_MESSAGE ? ENGINE_FAILURE_CODES.kit : ENGINE_FAILURE_CODES.internal;
  return result(
    modeOf(i),
    viewKey(i.files),
    [diagnostic({ source: "map", code, message })],
    durationMs,
  );
}

const ENGINE_CODES: ReadonlySet<string> = new Set(Object.values(ENGINE_FAILURE_CODES));

/** True when the build failed in the engine (internal error or damaged kit): retry or stop, never bounce. */
export function isEngineFailure(r: BuildResult): boolean {
  return !r.ok && r.diagnostics.some((d) => d.file === undefined && ENGINE_CODES.has(d.code ?? ""));
}

/**
 * The build, throwing on internal failures (a dead esbuild service, a crashed tool, a result the contract refuses).
 * A damaged kit is not internal: it answers the fixed kit message.
 */
export async function runBuild(i: BuildCheckInput, tools: BuildTools): Promise<BuildCheckOutput> {
  const now = i.now ?? (() => performance.now());
  const t0 = now();
  const mode = modeOf(i);
  const took = () => now() - t0;

  let kit: KitSource;
  try {
    kit = await i.kit();
  } catch (e) {
    if (e instanceof KitCorruptError)
      return { result: failedBuild(i, KIT_CORRUPT_MESSAGE, took()) };
    throw e;
  }

  const fm = await buildFileMap({ files: i.files, read: (h) => i.read(h), kit });
  const game: GameJson | null = fm.game;
  const key = game ? projectKey(i.files, game, kit.manifest) : viewKey(i.files);
  if (!game || fm.diagnostics.some((d) => d.severity === "error")) {
    return { result: result(mode, key, fm.diagnostics, took()) };
  }

  let bundled: BundleOutput;
  let types: Diagnostic[];
  let linted: Diagnostic[];
  try {
    [bundled, types, linted] = await Promise.all([
      tools.bundle({ map: fm.map, game, mode, manifest: kit.manifest }),
      tools.typecheck(fm.map, kit),
      Promise.resolve().then(() => tools.lint(fm.map)),
    ]);
  } catch (e) {
    // The d.ts closure is verified lazily, on the first type-check.
    if (e instanceof KitCorruptError)
      return { result: failedBuild(i, KIT_CORRUPT_MESSAGE, took()) };
    throw e;
  }

  const all = [...fm.diagnostics, ...bundled.diagnostics, ...types, ...linted];
  const passing = bundled.ok && bundled.js !== null && !all.some((d) => d.severity === "error");
  const dist =
    passing && i.purpose === "gate" && bundled.js
      ? makeDist({ mode, scripts: bundled.scripts, js: bundled.js, kit, game, map: fm.map })
      : undefined;
  if (!bundled.ok && !all.some((d) => d.severity === "error")) {
    // esbuild produced nothing and said nothing: never report that as a pass.
    all.push(diagnostic({ source: "esbuild", message: "esbuild produced no game.js" }));
  }
  const out = result(mode, key, all, took(), dist);
  return out.dist && dist ? { result: out, dist } : { result: out };
}

/** `runBuild`, but never throws: any internal failure is a failed result with a fixed message. */
export async function buildCheck(i: BuildCheckInput, tools: BuildTools): Promise<BuildCheckOutput> {
  const now = i.now ?? (() => performance.now());
  const t0 = now();
  try {
    return await runBuild(i, tools);
  } catch {
    return { result: failedBuild(i, BUILD_INTERNAL_MESSAGE, now() - t0) };
  }
}
