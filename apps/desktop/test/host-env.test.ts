import { describe, expect, it } from "vitest";
import { hostEnv } from "../src/main/host-env";

const overrides: NodeJS.ProcessEnv = {
  CE_CLAUDE_PATH: "/dev/claude",
  CE_CODEX_PATH: "/dev/codex",
  FAKE_CLAUDE_SCENARIO: "x",
  FAKE_CODEX_MODE: "y",
};

describe("hostEnv", () => {
  it("strips every CLI override when packaged", () => {
    const env = hostEnv({ ...overrides, PATH: "/bin" }, { packaged: true, worldsDir: "/w" });
    expect(Object.keys(env).sort()).toEqual(["CE_WORLDS_DIR", "PATH"]);
  });

  it("strips the fake CLI's studio-bot switches and the kit flavour when packaged", () => {
    const env = hostEnv(
      {
        FAKE_CLAUDE_BOT_DIR: "/bots",
        FAKE_CLAUDE_BOT_STATE: "/state",
        FAKE_CLAUDE_BOT_FAULTS: "[]",
        CE_KIT_FLAVOR: "canvas",
        PATH: "/bin",
      },
      { packaged: true, worldsDir: "/w" },
    );
    expect(Object.keys(env).sort()).toEqual(["CE_WORLDS_DIR", "PATH"]);
  });

  it("strips mixed-case names when packaged", () => {
    const env = hostEnv(
      {
        ce_claude_path: "a",
        Ce_Codex_Path: "b",
        Fake_Claude_Fixture_Dir: "c",
        fake_codex_x: "d",
        HOME: "/h",
      },
      { packaged: true, worldsDir: "/w" },
    );
    expect(Object.keys(env).sort()).toEqual(["CE_WORLDS_DIR", "HOME"]);
  });

  it("strips NODE_OPTIONS and ELECTRON_RUN_AS_NODE when packaged, keeps them otherwise", () => {
    const source = { NODE_OPTIONS: "--inspect", electron_run_as_node: "1", PATH: "/bin" };
    expect(Object.keys(hostEnv(source, { packaged: true, worldsDir: "/w" })).sort()).toEqual([
      "CE_WORLDS_DIR",
      "PATH",
    ]);
    expect(hostEnv(source, { packaged: false, worldsDir: "/w" })).toMatchObject(source);
  });

  it("keeps overrides when unpackaged", () => {
    const env = hostEnv(
      { ...overrides, ce_claude_path: "z" },
      { packaged: false, worldsDir: "/w" },
    );
    expect(env).toMatchObject({ ...overrides, ce_claude_path: "z" });
  });

  it.each([true, false])("always sets CE_WORLDS_DIR (packaged=%s)", (packaged) => {
    expect(hostEnv({ CE_WORLDS_DIR: "/old" }, { packaged, worldsDir: "/w" }).CE_WORLDS_DIR).toBe(
      "/w",
    );
  });

  it("does not mutate the input and keeps unrelated vars", () => {
    const source: NodeJS.ProcessEnv = { ...overrides, FAKE_CLAUDEISH: "keep", PATH: "/bin" };
    const snapshot = { ...source };
    const env = hostEnv(source, { packaged: true, worldsDir: "/w" });
    expect(source).toEqual(snapshot);
    expect(env.PATH).toBe("/bin");
    expect(env.FAKE_CLAUDEISH).toBe("keep");
  });

  const kit = { gamesDir: "/games", kitDir: "/kit", esbuildBinary: "/bin/esbuild" };

  it.each([true, false])(
    "sets the kit paths main resolved over any inherited copy (packaged=%s)",
    (packaged) => {
      const env = hostEnv(
        {
          ce_game_kit_dir: "/evil",
          ESBUILD_BINARY_PATH: "/evil.exe",
          Ce_Games_Dir: "/x",
          PATH: "/bin",
        },
        { packaged, worldsDir: "/w", kit },
      );
      expect(env).toEqual({
        PATH: "/bin",
        CE_WORLDS_DIR: "/w",
        CE_GAMES_DIR: "/games",
        CE_GAME_KIT_DIR: "/kit",
        ESBUILD_BINARY_PATH: "/bin/esbuild",
      });
    },
  );

  it("strips the kit flavour and self-test switches when packaged, keeps them otherwise", () => {
    const source = { CE_KIT_FLAVOR: "fixture", ce_kit_selftest: "1", PATH: "/bin" };
    expect(Object.keys(hostEnv(source, { packaged: true, worldsDir: "/w" })).sort()).toEqual([
      "CE_WORLDS_DIR",
      "PATH",
    ]);
    expect(hostEnv(source, { packaged: false, worldsDir: "/w" })).toMatchObject(source);
  });
});
