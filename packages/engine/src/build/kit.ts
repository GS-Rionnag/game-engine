import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { join } from "node:path";
import type { EngineId, Sha256 } from "@ce/contracts";
import { CE_FILES, KIT_BRIDGE_FILE, type KitManifest, validateKitManifest } from "@ce/game-kit";
import { ESBUILD_VERSION, TYPESCRIPT_VERSION } from "./toolchain";

/**
 * The game kit at run time (Phase W+T §1.24, WO12.T7). The manifest is the one **baked** into main (the whole
 * `kit-pins.json`, `define`d by Vite inside the integrity-checked asar); the on-disk `manifest.json` is never read, so a
 * swapped kit file plus a matching manifest still fails. `loadKit` reads `ce-bridge.js`, every runtime kit file and every
 * `ce/` + `adapters/` source **once**, hashes the bytes it read, and keeps them in memory: dists and the build get those
 * exact bytes (no check-then-read gap). The d.ts closure and `ts-lib/` feed only diagnostics, so they are verified the
 * same way but lazily, on the first type-check.
 *
 * Manifest keys: `files[].name` and the bridge live at the kit root; `ce` keys are kit-relative paths under `ce/`,
 * `adapters/` (and `templates/`, which seeding reads); `types` keys are kit-relative under `types/<pkg>/…` (mounted at
 * `node_modules/<pkg>/…` by the type-check) and `ts-lib/lib.*.d.ts`.
 */

/** The baked manifest type, for the host side (only build/ imports @ce/game-kit). */
export type { KitManifest };

export const KIT_CORRUPT_MESSAGE =
  "The game kit is damaged or incomplete, so games can't be built. Reinstall the app; finished games still play.";

/** Any kit problem. `problems` names files and reasons only, never content. Builds fail with the fixed message. */
export class KitCorruptError extends Error {
  readonly code = "kit-corrupt";
  constructor(readonly problems: readonly string[]) {
    super(KIT_CORRUPT_MESSAGE);
    this.name = "KitCorruptError";
  }
}

/** Largest single kit file (Rapier 3D compat is ~4.2 MB). */
const MAX_KIT_FILE_BYTES = 16 * 1024 * 1024;

export interface KitSource {
  readonly manifest: KitManifest;
  /** `ce-bridge.js`, verified. */
  readonly bridge: Uint8Array;
  /** A runtime kit file (`phaser.js`, …) by manifest name, verified. Throws for a name the manifest lacks. */
  kitFile(name: string): Uint8Array;
  /** The engine-owned `src/ce/**` code for `engine`: runtime `ce/**` plus `adapters/<engine>.ts` as `src/ce/adapter.ts`. */
  ceFiles(engine: EngineId): Map<string, Uint8Array>;
  /**
   * The starter template for `engine`, by project path: `templates/shared/<p>` then `templates/<engine>/<p>` (the
   * engine's file wins), each as `<p>`. Verified like every `ce` source. Seeding (T24) writes them once.
   */
  templateFiles(engine: EngineId): Map<string, Uint8Array>;
  /** Type data (`types/**`, `ts-lib/**`) as text, keyed by manifest key; verified on first use, then cached. */
  types(): Promise<Map<string, string>>;
}

const sha256 = (b: Uint8Array): Sha256 => createHash("sha256").update(b).digest("hex");
const utf8 = new TextDecoder("utf-8", { fatal: true });

type ReadOutcome = { ok: true; bytes: Uint8Array } | { ok: false; problem: string };

/** One read through one handle: the size check and the hash describe the bytes returned. */
async function readVerified(
  dir: string,
  rel: string,
  want: Sha256,
  wantBytes?: number,
): Promise<ReadOutcome> {
  let f: Awaited<ReturnType<typeof open>> | undefined;
  try {
    f = await open(join(dir, rel), "r");
    const st = await f.stat();
    if (!st.isFile()) return { ok: false, problem: `${rel}: not a file` };
    if (st.size > MAX_KIT_FILE_BYTES) return { ok: false, problem: `${rel}: too large` };
    if (wantBytes !== undefined && st.size !== wantBytes) {
      return { ok: false, problem: `${rel}: size ${st.size} != ${wantBytes}` };
    }
    const bytes = new Uint8Array(await f.readFile());
    if (sha256(bytes) !== want) return { ok: false, problem: `${rel}: hash mismatch` };
    return { ok: true, bytes };
  } catch (e) {
    const code = (e as { code?: string }).code ?? "error";
    return { ok: false, problem: `${rel}: ${code}` };
  } finally {
    await f?.close();
  }
}

/** Problems with the baked manifest itself: shape (kit-spec) and the toolchain this engine is written for. */
function manifestProblems(m: KitManifest): string[] {
  const out = validateKitManifest(m);
  if (out.length > 0) return out;
  if (m.toolchain.esbuild !== ESBUILD_VERSION) {
    out.push(`toolchain.esbuild ${m.toolchain.esbuild} != ${ESBUILD_VERSION}`);
  }
  if (m.toolchain.typescript !== TYPESCRIPT_VERSION) {
    out.push(`toolchain.typescript ${m.toolchain.typescript} != ${TYPESCRIPT_VERSION}`);
  }
  return out;
}

/** Read and verify the kit at `dir` against `baked`. Throws `KitCorruptError` listing every problem found. */
export async function loadKit(dir: string, baked: KitManifest): Promise<KitSource> {
  const bad = manifestProblems(baked);
  if (bad.length > 0) throw new KitCorruptError(bad.map((p) => `manifest: ${p}`));

  const problems: string[] = [];
  const take = async (rel: string, h: Sha256, n?: number): Promise<Uint8Array> => {
    const r = await readVerified(dir, rel, h, n);
    if (r.ok) return r.bytes;
    problems.push(r.problem);
    return new Uint8Array();
  };

  const bridge = await take(KIT_BRIDGE_FILE, baked.bridge.sha256);
  const files = new Map<string, Uint8Array>();
  for (const f of baked.files) files.set(f.name, await take(f.name, f.sha256, f.bytes));
  const sources = new Map<string, Uint8Array>();
  for (const [rel, h] of Object.entries(baked.ce)) sources.set(rel, await take(rel, h));
  if (problems.length > 0) throw new KitCorruptError(problems);

  let types: Promise<Map<string, string>> | undefined;
  const loadTypes = async (): Promise<Map<string, string>> => {
    const out = new Map<string, string>();
    const typeProblems: string[] = [];
    for (const [rel, h] of Object.entries(baked.types)) {
      const r = await readVerified(dir, rel, h);
      if (!r.ok) typeProblems.push(r.problem);
      else {
        try {
          out.set(rel, utf8.decode(r.bytes));
        } catch {
          typeProblems.push(`${rel}: not UTF-8`);
        }
      }
    }
    if (typeProblems.length > 0) throw new KitCorruptError(typeProblems);
    return out;
  };

  return {
    manifest: baked,
    bridge,
    kitFile(name) {
      const b = files.get(name);
      if (!b) throw new Error(`${name} is not a file of this kit`);
      return b;
    },
    ceFiles(engine) {
      const out = new Map<string, Uint8Array>();
      for (const [rel, b] of sources) {
        if (rel.startsWith("ce/")) {
          const path = `src/${rel}`;
          if (path !== CE_FILES.worldData && path !== CE_FILES.adapter) out.set(path, b);
        } else if (rel === `adapters/${engine}.ts`) out.set(CE_FILES.adapter, b);
      }
      return out;
    },
    templateFiles(engine) {
      const out = new Map<string, Uint8Array>();
      for (const dir of ["shared", engine]) {
        const prefix = `templates/${dir}/`;
        for (const [rel, b] of sources)
          if (rel.startsWith(prefix)) out.set(rel.slice(prefix.length), b);
      }
      return out;
    },
    types() {
      types ??= loadTypes();
      return types;
    },
  };
}
