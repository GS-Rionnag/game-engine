import { FuseV1Options, FuseVersion } from "@electron/fuses";
import { FusesPlugin } from "@electron-forge/plugin-fuses";
import { VitePlugin } from "@electron-forge/plugin-vite";
import type { ForgeConfig } from "@electron-forge/shared-types";

const config: ForgeConfig = {
  packagerConfig: {
    name: "Character Engine",
    executableName: "character-engine",
    asar: true,
    // World packs ship next to the app (resources/worlds); the engine host reads them from disk.
    extraResource: ["../../worlds"],
  },
  rebuildConfig: {},
  makers: [],
  plugins: [
    new VitePlugin({
      build: [
        { entry: { main: "src/main/index.ts" }, config: "vite.main.config.ts", target: "main" },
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
