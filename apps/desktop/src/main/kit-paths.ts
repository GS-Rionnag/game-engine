import path from "node:path";

/**
 * Which game kit main was built with (`CE_KIT_FLAVOR` at build time; `vite.main.config.ts` bakes its pins). `canvas` is
 * the engine-free Canvas kit (`node tools/game-kit/build.mjs --flavor canvas`) that `npm run e2e` packages so a studio
 * spec can build a real game; like `fixture`, it never ships.
 */
type KitFlavor = "real" | "fixture" | "canvas";

/** Where the engine host finds the game kit and the esbuild binary, and where games live. */
export interface KitPaths {
  gamesDir: string;
  kitDir: string;
  esbuildBinary: string;
}

export interface KitPathsInput {
  packaged: boolean;
  /** `app.getAppPath()`: the desktop package directory in dev. */
  appPath: string;
  /** `process.resourcesPath`: where Forge's `extraResource` files land when packaged. */
  resourcesPath: string;
  userDataDir: string;
  flavor: KitFlavor;
  /** `CE_GAMES_DIR`, `CE_GAME_KIT_DIR`, `ESBUILD_BINARY_PATH`: honoured only in dev and tests, never when packaged. */
  env: Readonly<Record<string, string | undefined>>;
  platform?: string;
  arch?: string;
}

/** The esbuild binary's file name inside `@esbuild/<target>` (and inside `resources/esbuild-bin/`). */
export function esbuildBinaryName(platform: string = process.platform): string {
  return platform === "win32" ? "esbuild.exe" : "esbuild";
}

/**
 * Packaged: `resources/game-kit` and `resources/esbuild-bin/` (Forge `extraResource`, outside the asar: a binary
 * inside it cannot be spawned) and `<userData>/games`; the overrides are ignored (the pins baked into main still
 * verify whatever is there). Dev: the overrides, else the repo's kit for the flavour and the root install's esbuild.
 *
 * **null = builds disabled**: a packaged app whose main was built with the fixture or canvas kit's pins never builds
 * games (neither kit may ship; Forge's preMake refuses such a package too).
 */
export function resolveKitPaths(i: KitPathsInput): KitPaths | null {
  const platform = i.platform ?? process.platform;
  const arch = i.arch ?? process.arch;
  const games = path.join(i.userDataDir, "games");
  if (i.packaged) {
    if (i.flavor !== "real") return null;
    return {
      gamesDir: games,
      kitDir: path.join(i.resourcesPath, "game-kit"),
      esbuildBinary: path.join(i.resourcesPath, "esbuild-bin", esbuildBinaryName(platform)),
    };
  }
  const repo = path.resolve(i.appPath, "..", "..");
  const pick = (v: string | undefined, fallback: string) => (v ? path.resolve(v) : fallback);
  const pkg = path.join(repo, "node_modules", "@esbuild", `${platform}-${arch}`);
  return {
    gamesDir: pick(i.env.CE_GAMES_DIR, games),
    kitDir: pick(
      i.env.CE_GAME_KIT_DIR,
      i.flavor === "fixture"
        ? path.join(repo, "packages", "engine", "test", "fixtures", "game-kit")
        : i.flavor === "canvas"
          ? path.join(i.appPath, "build-assets", "canvas", "game-kit")
          : path.join(i.appPath, "build-assets", "game-kit"),
    ),
    esbuildBinary: pick(
      i.env.ESBUILD_BINARY_PATH,
      platform === "win32" ? path.join(pkg, "esbuild.exe") : path.join(pkg, "bin", "esbuild"),
    ),
  };
}
