import { createHash } from "node:crypto";
import { foldKey, type GameJson, type Sha256 } from "@ce/contracts";
import type { KitManifest } from "@ce/game-kit";
import type { FileRecord } from "../burrow/types";
import { LINT_VERSION } from "./toolchain";

/**
 * Gate keys (N §2.4, WO12.T7). A gate record passes only while its key equals the current one, so unrelated writes
 * (design.md, lore) never invalidate a build, and any change to what a build reads always does.
 *
 * - **project key** (build, strings): sorted (folded path, hash) of the live files under `src/`, `assets/`, `sounds/`
 *   and `game.json`; the template version and engine pin; every kit file's hash (bridge, runtime files, `ce` sources,
 *   types); and the toolchain (the esbuild sha256 of **every** target, so the key is the same on every host; the
 *   TypeScript version; the lint version).
 * - **dist key** (proof, fuzz, critics): every script the test page loads, in order, plus the `game.json` fields the
 *   proof reads (`controls`, `winCheck`, `loseCheck`, `testerApi`).
 */

/** JSON with object keys sorted at every level, so equal values hash equally. */
export function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(",")}]`;
  if (v !== null && typeof v === "object") {
    const o = v as Record<string, unknown>;
    const keys = Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}

const hashOf = (tag: string, v: unknown): Sha256 =>
  createHash("sha256").update(`${tag}\n`).update(stableJson(v)).digest("hex");

const KEYED_ROOTS: ReadonlySet<string> = new Set(["src", "assets", "sounds"]);

/** Does this file feed the project key? */
function keyed(path: string): boolean {
  const k = foldKey(path);
  return k === "game.json" || KEYED_ROOTS.has(k.split("/")[0] ?? "");
}

export function projectKey(
  files: readonly Pick<FileRecord, "path" | "hash" | "deleted">[],
  game: GameJson,
  kit: KitManifest,
): Sha256 {
  const project = files
    .filter((f) => !f.deleted && keyed(f.path))
    .map((f) => [foldKey(f.path), f.hash] as const)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return hashOf("ce-project-key-1", {
    project,
    template: game.template,
    engine: { id: game.engine, version: game.engineVersion, physics: game.physics },
    kit: {
      templateVersion: kit.templateVersion,
      bridge: kit.bridge.sha256,
      files: kit.files.map((f) => [f.name, f.sha256]),
      ce: kit.ce,
      types: kit.types,
    },
    toolchain: {
      esbuild: kit.toolchain.esbuild,
      esbuildSha256: kit.toolchain.esbuildSha256,
      typescript: kit.toolchain.typescript,
      kitLint: kit.toolchain.lint,
      lint: LINT_VERSION,
    },
  });
}

export function distKey(
  scripts: readonly { name: string; sha256: Sha256 }[],
  game: GameJson,
): Sha256 {
  return hashOf("ce-dist-key-1", {
    scripts: scripts.map((s) => [s.name, s.sha256]),
    controls: game.controls,
    winCheck: game.winCheck,
    loseCheck: game.loseCheck ?? null,
    testerApi: game.testerApi,
  });
}
