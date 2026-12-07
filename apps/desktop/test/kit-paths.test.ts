import path from "node:path";
import { describe, expect, it } from "vitest";
import { esbuildBinaryName, resolveKitPaths } from "../src/main/kit-paths";

const base = {
  appPath: path.resolve("repo/apps/desktop"),
  resourcesPath: path.resolve("res"),
  userDataDir: path.resolve("ud"),
  platform: "win32",
  arch: "x64",
};
const overrides = {
  CE_GAMES_DIR: path.resolve("g"),
  CE_GAME_KIT_DIR: path.resolve("k"),
  ESBUILD_BINARY_PATH: path.resolve("e.exe"),
};

describe("resolveKitPaths", () => {
  it("packaged: resources and userData only, every override ignored", () => {
    expect(resolveKitPaths({ ...base, packaged: true, flavor: "real", env: overrides })).toEqual({
      gamesDir: path.resolve("ud/games"),
      kitDir: path.resolve("res/game-kit"),
      esbuildBinary: path.resolve("res/esbuild-bin/esbuild.exe"),
    });
  });

  it("packaged with the fixture kit's pins: builds are disabled (no kit paths at all)", () => {
    expect(resolveKitPaths({ ...base, packaged: true, flavor: "fixture", env: overrides })).toBe(
      null,
    );
    // Unpackaged (dev, e2e) the fixture kit stays usable.
    expect(resolveKitPaths({ ...base, packaged: false, flavor: "fixture", env: {} })).not.toBe(
      null,
    );
  });

  it("packaged with the canvas kit's pins: builds are disabled too (the canvas kit never ships)", () => {
    expect(resolveKitPaths({ ...base, packaged: true, flavor: "canvas", env: overrides })).toBe(
      null,
    );
  });

  it("dev, canvas flavour: the engine-free canvas kit under build-assets/canvas", () => {
    expect(resolveKitPaths({ ...base, packaged: false, flavor: "canvas", env: {} })).toEqual({
      gamesDir: path.resolve("ud/games"),
      kitDir: path.resolve("repo/apps/desktop/build-assets/canvas/game-kit"),
      esbuildBinary: path.resolve("repo/node_modules/@esbuild/win32-x64/esbuild.exe"),
    });
  });

  it("dev: the flavour's repo kit and the root install's esbuild", () => {
    expect(resolveKitPaths({ ...base, packaged: false, flavor: "real", env: {} })).toEqual({
      gamesDir: path.resolve("ud/games"),
      kitDir: path.resolve("repo/apps/desktop/build-assets/game-kit"),
      esbuildBinary: path.resolve("repo/node_modules/@esbuild/win32-x64/esbuild.exe"),
    });
    const fixture = resolveKitPaths({ ...base, packaged: false, flavor: "fixture", env: {} });
    expect(fixture?.kitDir).toBe(path.resolve("repo/packages/engine/test/fixtures/game-kit"));
    const linux = resolveKitPaths({
      ...base,
      platform: "linux",
      packaged: false,
      flavor: "real",
      env: {},
    });
    expect(linux?.esbuildBinary).toBe(
      path.resolve("repo/node_modules/@esbuild/linux-x64/bin/esbuild"),
    );
  });

  it("dev: the overrides win", () => {
    expect(resolveKitPaths({ ...base, packaged: false, flavor: "real", env: overrides })).toEqual({
      gamesDir: overrides.CE_GAMES_DIR,
      kitDir: overrides.CE_GAME_KIT_DIR,
      esbuildBinary: overrides.ESBUILD_BINARY_PATH,
    });
  });

  it("names the binary per platform", () => {
    expect(esbuildBinaryName("win32")).toBe("esbuild.exe");
    expect(esbuildBinaryName("darwin")).toBe("esbuild");
  });
});
