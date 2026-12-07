import { execFileSync } from "node:child_process";
import path from "node:path";
import { FuseV1Options, FuseVersion } from "@electron/fuses";
import { FusesPlugin } from "@electron-forge/plugin-fuses";
import { VitePlugin } from "@electron-forge/plugin-vite";
import type { ForgeConfig } from "@electron-forge/shared-types";

/**
 * The game kit this package ships (Phase W+T §1.24): `CE_KIT_FLAVOR=canvas` (npm run e2e) ships the engine-free Canvas
 * kit (`node tools/game-kit/build.mjs --flavor canvas`, Phase R F39), `fixture` the synthetic fixture kit, anything
 * else the real one (`npm run kit:build`). vite.main.config.ts bakes the same flavour's pins. Forge runs from
 * apps/desktop, so paths are relative to it. Both test kits land at `resources/game-kit`; neither may be made (preMake).
 */
const kitFlavor =
  process.env.CE_KIT_FLAVOR === "fixture" || process.env.CE_KIT_FLAVOR === "canvas"
    ? process.env.CE_KIT_FLAVOR
    : "real";
const KIT_DIRS = {
  real: "build-assets/game-kit",
  canvas: "build-assets/canvas/game-kit",
  fixture: "../../packages/engine/test/fixtures/game-kit",
} as const;

const config: ForgeConfig = {
  packagerConfig: {
    name: "Character Engine",
    executableName: "character-engine",
    asar: true,
    // World packs ship next to the app (resources/worlds); the engine host reads them from disk.
    // The game kit (resources/game-kit) and the pinned esbuild binary (resources/esbuild-bin/) ship outside the
    // asar: the binary must be spawnable, and both are verified against the pins baked into main at run time.
    // The studio kit (resources/studio-kit: our skills) ships the same way; its lock is baked into the host bundle.
    extraResource: [
      "../../worlds",
      KIT_DIRS[kitFlavor],
      "build-assets/esbuild-bin",
      "../../studio-kit",
    ],
  },
  rebuildConfig: {},
  hooks: {
    // Packaging fails when the kit is missing or differs from its pins; this also stages the target's pinned
    // esbuild binary into build-assets/esbuild-bin/.
    prePackage: async (_config, platform, arch) => {
      execFileSync(
        process.execPath,
        [
          path.resolve("../../tools/game-kit/verify.mjs"),
          "--flavor",
          kitFlavor,
          "--target",
          `${platform}-${arch}`,
          "--stage",
        ],
        { stdio: "inherit" },
      );
    },
    // What ships must be the REAL pinned kit, checked on the package itself: `make --skip-package` (or
    // `--from-package`) never ran prePackage, and a package made with CE_KIT_FLAVOR=fixture or canvas would carry that kit.
    preMake: async (config) => {
      if (kitFlavor !== "real") {
        throw new Error(
          `make never ships the ${kitFlavor} kit: unset CE_KIT_FLAVOR and run npm run kit:build`,
        );
      }
      const name = config.packagerConfig.name ?? "Character Engine";
      const out = path.resolve(
        config.outDir ?? "out",
        `${name}-${process.platform}-${process.arch}`,
      );
      const resources =
        process.platform === "darwin"
          ? path.join(out, `${name}.app`, "Contents", "Resources")
          : path.join(out, "resources");
      execFileSync(
        process.execPath,
        [path.resolve("../../tools/game-kit/verify.mjs"), "--packaged", resources],
        { stdio: "inherit" },
      );
    },
  },
  makers: [],
  plugins: [
    new VitePlugin({
      build: [
        { entry: { main: "src/main/index.ts" }, config: "vite.main.config.ts", target: "main" },
        // The build worker (worker_threads inside the engine host): .vite/build/build-worker.cjs.
        {
          entry: { "build-worker": "../../packages/engine/src/build/worker.ts" },
          config: "vite.main.config.ts",
          target: "main",
        },
        {
          entry: { "engine-host": "src/main/engine-host.ts" },
          config: "vite.main.config.ts",
          target: "main",
        },
        {
          entry: { preload: "src/preload/index.ts" },
          config: "vite.preload.config.ts",
          target: "preload",
        },
      ],
      renderer: [
        { name: "main_window", config: "vite.renderer.config.ts" },
        // Sandboxed game frame, served by main via ce-player:// (built even in dev; see config).
        { name: "player_frame", config: "vite.player.config.ts" },
      ],
    }),
    new FusesPlugin({
      version: FuseVersion.V1,
      [FuseV1Options.RunAsNode]: false,
      [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
      [FuseV1Options.EnableNodeCliInspectArguments]: false,
      [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
      [FuseV1Options.OnlyLoadAppFromAsar]: true,
      [FuseV1Options.GrantFileProtocolExtraPrivileges]: false,
    }),
  ],
};

export default config;
