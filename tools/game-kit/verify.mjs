#!/usr/bin/env node
// The packaging gate for the game kit (Phase W+T §1.24, WT): Forge's `prePackage` hook runs
//
//   node tools/game-kit/verify.mjs --flavor real|fixture|canvas [--target <platform>-<arch>] [--stage]
//
// and `preMake` runs `--packaged <resources dir>` (`verifyPackaged`): what will ship must be the REAL pinned kit.
//
// and packaging fails unless the kit the flavour ships matches the pins main will bake (`vite.main.config.ts`):
// - real:    apps/desktop/build-assets/game-kit (`npm run kit:build`) against tools/game-kit/kit-pins.json; its
//            manifest.json must equal the pinned manifest;
// - fixture: packages/engine/test/fixtures/game-kit against its own committed manifest (Forge's `preMake` refuses it);
// - canvas:  apps/desktop/build-assets/canvas/game-kit (`node tools/game-kit/build.mjs --flavor canvas`, no engine
//            packages) against kit-pins.json's `canvasManifest` (`npm run e2e` only; `preMake` refuses it too).
// Every kit file (engine files, the bridge, ce/adapters/templates sources, types, ts-lib) must exist and match its
// sha256. With `--stage`, the target's esbuild binary (from the repo's install) is hashed against the manifest's
// per-target pin and copied to apps/desktop/build-assets/esbuild-bin/, which Forge ships outside the asar.
// No network, no install, no engine dependency: plain Node only.
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const DESKTOP = join(REPO, "apps", "desktop");

export const FLAVORS = {
  real: {
    kitDir: join(DESKTOP, "build-assets", "game-kit"),
    manifest: () => JSON.parse(readFileSync(join(HERE, "kit-pins.json"), "utf8")).manifest,
  },
  canvas: {
    kitDir: join(DESKTOP, "build-assets", "canvas", "game-kit"),
    manifest: () => JSON.parse(readFileSync(join(HERE, "kit-pins.json"), "utf8")).canvasManifest,
  },
  fixture: {
    kitDir: join(REPO, "packages", "engine", "test", "fixtures", "game-kit"),
    manifest: () =>
      JSON.parse(
        readFileSync(
          join(REPO, "packages", "engine", "test", "fixtures", "game-kit", "manifest.json"),
          "utf8",
        ),
      ),
  },
};

const sha256 = (b) => createHash("sha256").update(b).digest("hex");

/** Keys sorted at every level, so two manifests compare by content. */
function stable(v) {
  if (Array.isArray(v)) return v.map(stable);
  if (v && typeof v === "object") {
    return Object.fromEntries(
      Object.keys(v)
        .sort()
        .map((k) => [k, stable(v[k])]),
    );
  }
  return v;
}

/** Problems with the kit at `kitDir` against `manifest` (names and reasons only). */
export function kitProblems(kitDir, manifest) {
  if (!existsSync(kitDir)) return [`the kit is missing: ${kitDir}`];
  const problems = [];
  const check = (rel, want, bytes) => {
    const p = join(kitDir, ...rel.split("/"));
    if (!existsSync(p)) return problems.push(`${rel}: missing`);
    const b = readFileSync(p);
    if (bytes !== undefined && b.length !== bytes)
      problems.push(`${rel}: size ${b.length} != ${bytes}`);
    else if (sha256(b) !== want) problems.push(`${rel}: hash mismatch`);
  };
  for (const f of manifest.files ?? []) check(f.name, f.sha256, f.bytes);
  check("ce-bridge.js", manifest.bridge?.sha256);
  for (const [rel, h] of Object.entries(manifest.ce ?? {})) check(rel, h);
  for (const [rel, h] of Object.entries(manifest.types ?? {})) check(rel, h);
  return problems;
}

/** The esbuild binary for `target` from an install, or null. */
function esbuildSource(target) {
  const name = target.startsWith("win32-") ? "esbuild.exe" : join("bin", "esbuild");
  for (const nm of [join(REPO, "node_modules"), join(HERE, "node_modules")]) {
    const p = join(nm, "@esbuild", target, name);
    if (existsSync(p)) return p;
  }
  return null;
}

/**
 * Verifies the flavour's kit and (with `stage`) stages the target's pinned esbuild binary. Throws with every problem.
 * Returns the kit dir and the staged binary.
 */
export function verifyKit({
  flavor = "real",
  target = `${process.platform}-${process.arch}`,
  stage = false,
} = {}) {
  const f = FLAVORS[flavor];
  if (!f) throw new Error(`unknown kit flavour ${flavor}`);
  const manifest = f.manifest();
  if (!manifest) throw new Error(`kit-pins.json holds no manifest for the ${flavor} kit`);
  const problems = kitProblems(f.kitDir, manifest);
  if (flavor !== "fixture" && problems.length === 0) {
    const onDisk = JSON.parse(readFileSync(join(f.kitDir, "manifest.json"), "utf8"));
    if (JSON.stringify(stable(onDisk)) !== JSON.stringify(stable(manifest))) {
      problems.push(
        `manifest.json differs from kit-pins.json: run ${flavor === "canvas" ? "node tools/game-kit/build.mjs --flavor canvas" : "npm run kit:build"}`,
      );
    }
  }
  const pin = manifest.toolchain?.esbuildSha256?.[target];
  if (!pin) problems.push(`the kit pins no esbuild binary for ${target}`);
  let staged = null;
  if (stage && pin) {
    const src = esbuildSource(target);
    if (!src) problems.push(`no installed @esbuild/${target} to stage`);
    else if (sha256(readFileSync(src)) !== pin)
      problems.push(`@esbuild/${target} does not match its pin`);
    else {
      const dir = join(DESKTOP, "build-assets", "esbuild-bin");
      rmSync(dir, { recursive: true, force: true });
      mkdirSync(dir, { recursive: true });
      staged = join(dir, target.startsWith("win32-") ? "esbuild.exe" : "esbuild");
      copyFileSync(src, staged);
      if (sha256(readFileSync(staged)) !== pin)
        problems.push("the staged esbuild binary does not match its pin");
    }
  }
  if (problems.length > 0) {
    const shown = problems.slice(0, 20).join("\n  ");
    throw new Error(
      `game kit (${flavor}) failed verification:\n  ${shown}${problems.length > 20 ? "\n  …" : ""}`,
    );
  }
  return { kitDir: f.kitDir, esbuildBinary: staged };
}

/**
 * Forge's `preMake` gate on what will actually ship: the packaged `resources/game-kit` and
 * `resources/esbuild-bin/` against the REAL kit's pins (kit-pins.json), whatever flavour produced them. A package
 * made with the fixture kit (or a stale or tampered one) is refused, even when `make --skip-package` skipped
 * `prePackage`. `manifest` is for tests.
 */
export function verifyPackaged({
  resourcesDir,
  target = `${process.platform}-${process.arch}`,
  manifest = FLAVORS.real.manifest(),
} = {}) {
  const kitDir = join(resourcesDir, "game-kit");
  const problems = kitProblems(kitDir, manifest);
  const onDiskPath = join(kitDir, "manifest.json");
  if (problems.length === 0) {
    const onDisk = existsSync(onDiskPath) ? JSON.parse(readFileSync(onDiskPath, "utf8")) : null;
    if (JSON.stringify(stable(onDisk)) !== JSON.stringify(stable(manifest))) {
      problems.push("the packaged kit's manifest.json is not the real kit's pinned manifest");
    }
  }
  const pin = manifest.toolchain?.esbuildSha256?.[target];
  const bin = join(
    resourcesDir,
    "esbuild-bin",
    target.startsWith("win32-") ? "esbuild.exe" : "esbuild",
  );
  if (!pin) problems.push(`the kit pins no esbuild binary for ${target}`);
  else if (!existsSync(bin)) problems.push("the packaged esbuild binary is missing");
  else if (sha256(readFileSync(bin)) !== pin)
    problems.push("the packaged esbuild binary does not match its pin");
  if (problems.length > 0) {
    const shown = problems.slice(0, 20).join("\n  ");
    throw new Error(
      `the packaged game kit is not the real pinned kit; make refuses it:\n  ${shown}${problems.length > 20 ? "\n  …" : ""}`,
    );
  }
  return { kitDir, esbuildBinary: bin };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = (name) => {
    const i = process.argv.indexOf(name);
    return i >= 0 ? process.argv[i + 1] : undefined;
  };
  try {
    const packaged = arg("--packaged");
    if (packaged !== undefined) {
      const r = verifyPackaged({
        resourcesDir: resolve(packaged),
        target: arg("--target") ?? `${process.platform}-${process.arch}`,
      });
      console.log(`packaged game kit ok: ${r.kitDir}`);
      process.exit(0);
    }
    const r = verifyKit({
      flavor: arg("--flavor") ?? "real",
      target: arg("--target") ?? `${process.platform}-${process.arch}`,
      stage: process.argv.includes("--stage"),
    });
    console.log(
      `game kit ok: ${r.kitDir}${r.esbuildBinary ? `; esbuild staged at ${r.esbuildBinary}` : ""}`,
    );
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  }
}
