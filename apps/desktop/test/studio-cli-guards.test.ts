/**
 * R2 fix: the dev CLI reads worlds only from its synthetic folder (never the app's worlds dir), and host-env keeps the
 * dev CLI's switches out of a packaged host while always handing it the studio kit's folder.
 */
import path from "node:path";
import { describe, expect, it } from "vitest";
import { studioCliWorldsDir } from "../src/main/engine-host-core";
import { hostEnv } from "../src/main/host-env";

const APP = path.resolve("/repo/worlds");

describe("studioCliWorldsDir", () => {
  it("takes the synthetic folder", () => {
    const dir = path.resolve("/repo/packages/engine/test/fixtures");
    expect(studioCliWorldsDir({ CE_STUDIO_CLI_WORLDS: dir }, APP)).toBe(dir);
  });

  it("refuses a missing or relative folder, the app's worlds dir, inside it, or above it", () => {
    expect(() => studioCliWorldsDir({}, APP)).toThrow(/CE_STUDIO_CLI_WORLDS/);
    expect(() => studioCliWorldsDir({ CE_STUDIO_CLI_WORLDS: "fixtures" }, APP)).toThrow(/absolute/);

      expect(() => studioCliWorldsDir({ CE_STUDIO_CLI_WORLDS: dir }, APP), dir).toThrow(
        /never reads the app's worlds folder/,
      );
    }
  });
});

describe("hostEnv: the dev CLI and the studio kit", () => {
  it("strips the dev CLI's switches when packaged, keeps them in dev", () => {
    const source = { CE_STUDIO_CLI: "/s.json", ce_studio_cli_worlds: "/w2", PATH: "/bin" };
    expect(Object.keys(hostEnv(source, { packaged: true, worldsDir: "/w" })).sort()).toEqual([
      "CE_WORLDS_DIR",
      "PATH",
    ]);
    expect(hostEnv(source, { packaged: false, worldsDir: "/w" }).CE_STUDIO_CLI).toBe("/s.json");
  });

  it("sets the studio kit folder main resolved, over any inherited copy in another case", () => {
    const env = hostEnv(
      { ce_studio_kit_dir: "/evil", PATH: "/bin" },
      { packaged: true, worldsDir: "/w", studioKitDir: "/res/studio-kit" },
    );
    expect(env.CE_STUDIO_KIT_DIR).toBe("/res/studio-kit");
    expect(Object.keys(env).sort()).toEqual(["CE_STUDIO_KIT_DIR", "CE_WORLDS_DIR", "PATH"]);
  });
});
