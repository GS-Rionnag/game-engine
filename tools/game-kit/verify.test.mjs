// The packaging gates of tools/game-kit/verify.mjs on synthetic "resources" folders: `make` must refuse a package
// whose shipped kit is not the real pinned one (the fixture kit, a tampered file, a wrong esbuild binary).
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { FLAVORS, verifyPackaged } from "./verify.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const FIXTURE_KIT = join(REPO, "packages", "engine", "test", "fixtures", "game-kit");
const TARGET = "win32-x64";
const sha256 = (b) => createHash("sha256").update(b).digest("hex");

const dirs = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A packaged resources/ folder with the fixture kit and a stand-in esbuild binary. */
function resources() {
  const dir = mkdtempSync(join(tmpdir(), "ce-verify-"));
  dirs.push(dir);
  cpSync(FIXTURE_KIT, join(dir, "game-kit"), { recursive: true });
  mkdirSync(join(dir, "esbuild-bin"));
  const bin = Buffer.from("not really esbuild");
  writeFileSync(join(dir, "esbuild-bin", "esbuild.exe"), bin);
  // The fixture's own manifest, re-pinned to the stand-in binary: what a correct package would look like.
  const manifest = JSON.parse(readFileSync(join(FIXTURE_KIT, "manifest.json"), "utf8"));
  manifest.toolchain.esbuildSha256[TARGET] = sha256(bin);
  writeFileSync(join(dir, "game-kit", "manifest.json"), JSON.stringify(manifest));
  return { dir, manifest };
}

describe("verifyPackaged (preMake)", () => {
  it("accepts a package whose kit and binary match the pins it is checked against", () => {
    const { dir, manifest } = resources();
    expect(verifyPackaged({ resourcesDir: dir, target: TARGET, manifest }).kitDir).toBe(
      join(dir, "game-kit"),
    );
  });

  it("refuses the fixture kit against the real kit-pins.json", () => {
    const { dir } = resources();
    const real = FLAVORS.real.manifest();
    expect(() => verifyPackaged({ resourcesDir: dir, target: TARGET, manifest: real })).toThrow(
      /not the real pinned kit; make refuses it/,
    );
  });

  it("refuses a tampered kit file, a missing kit and a wrong esbuild binary", () => {
    const a = resources();
    writeFileSync(join(a.dir, "game-kit", "ce", "index.ts"), "export {};\n");
    expect(() =>
      verifyPackaged({ resourcesDir: a.dir, target: TARGET, manifest: a.manifest }),
    ).toThrow(/ce\/index\.ts: hash mismatch/);
    const b = resources();
    rmSync(join(b.dir, "game-kit"), { recursive: true });
    expect(() =>
      verifyPackaged({ resourcesDir: b.dir, target: TARGET, manifest: b.manifest }),
    ).toThrow(/the kit is missing/);
    const c = resources();
    writeFileSync(join(c.dir, "esbuild-bin", "esbuild.exe"), "tampered");
    expect(() =>
      verifyPackaged({ resourcesDir: c.dir, target: TARGET, manifest: c.manifest }),
    ).toThrow(/esbuild binary does not match its pin/);
  });
});

describe("the canvas flavour (F39)", () => {
  it("pins an engine-free manifest that is not the real kit's", () => {
    const canvas = FLAVORS.canvas.manifest();
    const real = FLAVORS.real.manifest();
    expect(canvas.files).toEqual([]);
    const ce = Object.keys(canvas.ce);
    expect(ce.some((k) => k.startsWith("templates/canvas/"))).toBe(true);
    expect(ce.some((k) => k.startsWith("templates/shared/"))).toBe(true);
    expect(ce).toContain("adapters/canvas.ts");
    expect(ce.some((k) => /(phaser|pixi|three)/.test(k))).toBe(false);
    expect(Object.keys(canvas.types).some((k) => /(phaser|pixi|three|planck)/.test(k))).toBe(false);
    expect(canvas.toolchain).toEqual(real.toolchain);
    expect(canvas).not.toEqual(real);
  });
});
