// The canvas flavour (F39): a fresh `build.mjs --flavor canvas` equals kit-pins.json's `canvasManifest` (the script
// itself fails on any difference), its output carries that exact manifest, and no staging folder is left behind.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = resolve(HERE, "..", "..", "apps", "desktop", "build-assets", "canvas");

it("a fresh canvas build matches canvasManifest and leaves no staging folder", () => {
  const log = execFileSync(process.execPath, [join(HERE, "build.mjs"), "--flavor", "canvas"], {
    encoding: "utf8",
  });
  expect(log).toContain("kit:build (canvas)");
  const pinned = JSON.parse(readFileSync(join(HERE, "kit-pins.json"), "utf8")).canvasManifest;
  const built = JSON.parse(readFileSync(join(OUT, "game-kit", "manifest.json"), "utf8"));
  expect(built).toEqual(pinned);
  expect(readdirSync(OUT)).toEqual(["game-kit"]);
}, 120_000);
