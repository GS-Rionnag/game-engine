import { type BuildMode, type Diagnostic, FILE_LIMITS, type GameJson } from "@ce/contracts";
import {
  CE_DIR,
  KIT_BRIDGE_FILE,
  KIT_TEST_ONLY_RUNTIME,
  type KitManifest,
  kitFilesFor,
} from "@ce/game-kit";
import type { BuildFailure, Message } from "esbuild";
import { diagnostic } from "./diagnostics";
import type { EsbuildService } from "./esbuild-service";
import { type FileMap, VIRTUAL } from "./file-map";
import { esbuildDiagnostic, guardPlugin, newGuardState } from "./guard";
import { BROWSER_TARGET, GAME_BASE_URL } from "./toolchain";

/**
 * Bundle modes (Phase W+T §1.35, WO12.T9). One classic IIFE `game.js` per build, from the in-memory map only.
 *
 * - *test*: `__CE_MODE__ = "test"`, an inline sourcemap, and `ce-bridge.js` first in the page's scripts.
 * - *play*: minified, no bridge. *export*: play's bundle (the export page differs, see `dist.ts`).
 *
 * In play and export the runtime's test hooks sit behind `__CE_MODE__ === "test"` and fall to dead-code elimination; a
 * **post-bundle check** fails the build if any `__CE_*__` identifier other than `__CE_KIT__` survives (e.g. bot code
 * naming `__CE_TEST__`) or if esbuild's metafile shows a test-only kit module among the inputs, so a play page can
 * never expose the tester bridge.
 */

const BRIDGE_IDS = /__CE_(?!KIT__)[A-Z0-9_]*__/g;
/**
 * Kit runtime modules only the tester bridge (`ce-bridge.js`) uses (kit-spec). The kit never ships them in `ce/`; a play
 * or export bundle that still loads one fails, whatever names survive minification.
 */
const TEST_ONLY_CE: ReadonlySet<string> = new Set(
  KIT_TEST_ONLY_RUNTIME.map((f) => `${CE_DIR}/${f}`),
);
/** A metafile input key (`ce-proj:src/ce/x.ts`) as a project path. */
const inputPath = (k: string): string => k.replace(/^ce-proj:/, "");
const GAME_FILE = "game.js";

export interface BundleOutput {
  ok: boolean;
  /** `game.js`, when esbuild produced it and the post-bundle checks passed. */
  js: Uint8Array | null;
  /** What the page loads, in order: `ce-bridge.js` (test only), the engine's kit files, `game.js`. */
  scripts: string[];
  diagnostics: Diagnostic[];
  /** Bytes of `assets/` and `sounds/` files the bundle inlined. */
  assetBytes: number;
}

export interface BundleInput {
  map: FileMap;
  game: GameJson;
  mode: BuildMode;
  manifest: KitManifest;
}

const guardError = (message: string): Diagnostic => diagnostic({ source: "guard", message });

/** The kit files the page loads: the engine's base files, then optional ones whose specifiers the game imports. */
function kitScripts(
  manifest: KitManifest,
  game: GameJson,
  used: ReadonlySet<string>,
): { names: string[]; diagnostics: Diagnostic[] } {
  const names: string[] = [];
  const diagnostics: Diagnostic[] = [];
  for (const spec of kitFilesFor(game.engine)) {
    if (spec.optional && !spec.specifiers.some((s) => used.has(s))) continue;
    if (!manifest.files.some((f) => f.name === spec.name)) {
      diagnostics.push(diagnostic({ source: "map", message: `The game kit has no ${spec.name}` }));
    } else names.push(spec.name);
  }
  return { names, diagnostics };
}

export async function bundleGame(svc: EsbuildService, i: BundleInput): Promise<BundleOutput> {
  const state = newGuardState();
  const play = i.mode !== "test";
  let errors: Message[] = [];
  let warnings: Message[] = [];
  let js: Uint8Array | null = null;
  let inputs: string[] = [];
  try {
    const r = await svc.build({
      entryPoints: [VIRTUAL.entry],
      bundle: true,
      write: false,
      format: "iife",
      platform: "browser",
      target: BROWSER_TARGET,
      charset: "utf8",
      define: {
        "import.meta.url": JSON.stringify(GAME_BASE_URL),
        __CE_MODE__: JSON.stringify(i.mode),
      },
      tsconfigRaw: "{}",
      metafile: true,
      logLevel: "silent",
      minify: play,
      sourcemap: play ? false : "inline",
      plugins: [guardPlugin(i.map, i.game.engine, state)],
    });
    warnings = r.warnings;
    js = r.outputFiles?.[0]?.contents ?? null;
    inputs = Object.keys(r.metafile?.inputs ?? {});
  } catch (e) {
    const f = e as Partial<BuildFailure>;
    if (!Array.isArray(f.errors)) throw e; // poisoned service, crash: the caller's to handle
    errors = f.errors;
    warnings = f.warnings ?? [];
  }

  const diagnostics = [
    ...errors.map((m) => esbuildDiagnostic(m, "error")),
    ...warnings.map((m) => esbuildDiagnostic(m, "warning")),
  ];
  if (state.assetBytes > FILE_LIMITS.bundledAssetBytes) {
    diagnostics.push(
      guardError(
        `The game bundles ${state.assetBytes} bytes of assets; the limit is ${FILE_LIMITS.bundledAssetBytes}`,
      ),
    );
  }
  if (js && play) {
    const testOnly = inputs.map(inputPath).filter((p) => TEST_ONLY_CE.has(p));
    if (testOnly.length > 0) {
      diagnostics.push(
        guardError(
          `The ${i.mode} build includes ${testOnly.sort().join(", ")}; the tester belongs to test builds only`,
        ),
      );
    }
    const left = new Set(new TextDecoder().decode(js).match(BRIDGE_IDS) ?? []);
    if (left.size > 0) {
      diagnostics.push(
        guardError(
          `The ${i.mode} build still contains ${[...left].sort().join(", ")}; only test builds may reach the tester bridge`,
        ),
      );
    }
  }
  const kit = kitScripts(i.manifest, i.game, state.kitSpecifiers);
  diagnostics.push(...kit.diagnostics);
  const ok = js !== null && !diagnostics.some((d) => d.severity === "error");
  return {
    ok,
    js: ok ? js : null,
    scripts: [...(play ? [] : [KIT_BRIDGE_FILE]), ...kit.names, GAME_FILE],
    diagnostics,
    assetBytes: state.assetBytes,
  };
}
