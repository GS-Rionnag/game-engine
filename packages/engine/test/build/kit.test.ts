import { cp, mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateKitManifest } from "@ce/game-kit";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { KIT_CORRUPT_MESSAGE, KitCorruptError, loadKit } from "../../src/build/kit";
import { dec, FIXTURE_KIT_DIR, fixtureManifest, sha } from "./helpers";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "ce-kit-"));
  await cp(FIXTURE_KIT_DIR, dir, { recursive: true });
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function corrupt(p: Promise<unknown>): Promise<KitCorruptError> {
  const e = await p.then(
    () => null,
    (x: unknown) => x,
  );
  expect(e).toBeInstanceOf(KitCorruptError);
  return e as KitCorruptError;
}

describe("the fixture kit", () => {
  it("has a committed manifest that matches its files and the kit spec", async () => {
    const m = fixtureManifest();
    expect(validateKitManifest(m)).toEqual([]);
    const all = {
      ...Object.fromEntries(m.files.map((f) => [f.name, f.sha256])),
      "ce-bridge.js": m.bridge.sha256,
      ...m.ce,
      ...m.types,
    };
    for (const [rel, h] of Object.entries(all)) {
      // Fails after a fixture edit: run `node packages/engine/test/fixtures/make-game-kit-manifest.mjs`.
      expect(sha(await readFile(join(FIXTURE_KIT_DIR, rel))), rel).toBe(h);
    }
  });
});

describe("loadKit", () => {
  it("serves verified bytes from memory, and maps ce + the engine's adapter into src/ce/**", async () => {
    const kit = await loadKit(dir, fixtureManifest());
    expect(dec(kit.bridge)).toContain("__CE_TEST__");
    expect(dec(kit.kitFile("phaser.js"))).toContain('kit["phaser"]');
    expect(() => kit.kitFile("three.js")).toThrow(/not a file of this kit/);

    const canvas = kit.ceFiles("canvas");
    expect([...canvas.keys()].sort()).toEqual([
      "src/ce/adapter.ts",
      "src/ce/index.ts",
      "src/ce/register.ts",
    ]);
    expect(dec(canvas.get("src/ce/adapter.ts") ?? new Uint8Array())).toContain('name: "canvas"');
    expect(dec(kit.ceFiles("phaser").get("src/ce/adapter.ts") ?? new Uint8Array())).toContain(
      'from "phaser"',
    );

    // Served from memory: deleting the folder after load changes nothing for runtime bytes.
    await rm(join(dir, "phaser.js"));
    expect(kit.kitFile("phaser.js").length).toBeGreaterThan(0);
  });

  it("refuses a swapped kit file even when the on-disk manifest.json is swapped to match", async () => {
    const swapped = "(() => { globalThis.__CE_KIT__ = { phaser: { evil: true } }; })();\n";
    await writeFile(join(dir, "phaser.js"), swapped);
    const disk = JSON.parse(await readFile(join(dir, "manifest.json"), "utf8"));
    disk.files[0].sha256 = sha(swapped);
    disk.files[0].bytes = Buffer.byteLength(swapped);
    await writeFile(join(dir, "manifest.json"), JSON.stringify(disk));

    const e = await corrupt(loadKit(dir, fixtureManifest()));
    expect(e.message).toBe(KIT_CORRUPT_MESSAGE);
    expect(e.problems.join("\n")).toMatch(/^phaser\.js: size/m);
    expect(e.problems.join("\n")).not.toContain("evil");
  });

  it("refuses a same-size edit, a missing file and a changed ce source", async () => {
    const orig = await readFile(join(dir, "ce-bridge.js"), "utf8");
    await writeFile(
      join(dir, "ce-bridge.js"),
      orig.replace("registered twice", "registered twicE"),
    );
    await unlink(join(dir, "planck.js"));
    await writeFile(join(dir, "ce", "index.ts"), "export {};\n");
    const e = await corrupt(loadKit(dir, fixtureManifest()));
    expect(e.problems).toEqual([
      "ce-bridge.js: hash mismatch",
      "planck.js: ENOENT",
      expect.stringMatching(/^ce\/index\.ts: (size|hash)/),
    ]);
  });

  it("refuses a baked manifest that is malformed or names another toolchain", async () => {
    const m = fixtureManifest();
    await corrupt(loadKit(dir, { ...m, toolchain: { ...m.toolchain, esbuild: "0.28.3" } }));
    await corrupt(loadKit(dir, { ...m, toolchain: { ...m.toolchain, typescript: "6.0.4" } }));
    const bad = { ...m, ce: { "../outside.ts": m.bridge.sha256 } };
    const e = await corrupt(loadKit(dir, bad));
    expect(e.problems[0]).toMatch(/^manifest: ce key/);
  });

  it("verifies type data lazily, on first use, and stays failed", async () => {
    await writeFile(join(dir, "types", "phaser", "index.d.ts"), "export declare const x: 1;\n");
    const kit = await loadKit(dir, fixtureManifest());
    await corrupt(kit.types());
    await corrupt(kit.types());

    const good = await loadKit(FIXTURE_KIT_DIR, fixtureManifest());
    const types = await good.types();
    expect([...types.keys()]).toContain("ts-lib/lib.es2023.d.ts");
    expect(types.get("types/phaser/index.d.ts")).toContain("export declare class Game");
    expect(good.types()).toBe(good.types());
  });
});
