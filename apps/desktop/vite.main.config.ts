import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

// Forge's plugin-vite supplies entry, output (.vite/build/[name].cjs), externals and defines.
// One config serves the main, engine-host and build-worker entries. The engine's stage
// instructions are `?raw` imports, which Vite bundles natively.
//
// The game kit's pins are baked here (Phase W+T §1.24): the selected flavour's WHOLE manifest becomes
// `__CE_KIT_PINS__`, so it lives inside the integrity-checked asar and the kit's own manifest.json on disk
// is never trusted. `CE_KIT_FLAVOR=fixture` (npm run e2e) bakes the synthetic fixture kit; `real` (or
// unset) bakes tools/game-kit/kit-pins.json (the real kit, `npm run kit:build`). `npm run dev` with no
// flavour and no built real kit falls back to the fixture, loudly; packaging never falls back (Forge's
// prePackage verify fails instead).
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const realKitBuilt = existsSync(
  path.join(repo, "apps", "desktop", "build-assets", "game-kit", "manifest.json"),
);

function kitFlavor(mode: string): "real" | "fixture" {
  const requested = process.env.CE_KIT_FLAVOR;
  if (requested === "fixture") return "fixture";
  if (requested === undefined && mode === "development" && !realKitBuilt) {
    console.warn(
      "\n[game kit] The real game kit is not built, so this dev build uses the synthetic FIXTURE kit " +
        "(stub engines; games build only as test fixtures).\n" +
        "[game kit] For the real kit: npm run kit:install && npm run kit:build, then restart npm run dev.\n",
    );
    return "fixture";
  }
  return "real";
}

function kitPins(flavor: "real" | "fixture"): unknown {
  if (flavor === "fixture") {
    const fixture = path.join(repo, "packages", "engine", "test", "fixtures", "game-kit");
    return JSON.parse(readFileSync(path.join(fixture, "manifest.json"), "utf8"));
  }
  const pins = path.join(repo, "tools", "game-kit", "kit-pins.json");
  return JSON.parse(readFileSync(pins, "utf8")).manifest;
}

export default defineConfig(({ mode }) => {
  const flavor = kitFlavor(mode);
  return {
    define: {
      __CE_KIT_FLAVOR__: JSON.stringify(flavor),
      __CE_KIT_PINS__: JSON.stringify(kitPins(flavor)),
    },
  };
});
