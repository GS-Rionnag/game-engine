// `npm run kit:install` runs through install.mjs: the inherited `allow-scripts` npm config (from a user .npmrc, which
// `npm run` exports to its scripts) never reaches the project-scoped `npm ci`, which would refuse it.
import { describe, expect, it } from "vitest";
import { INSTALL_ARGS, scrubEnv } from "./install.mjs";

describe("kit:install env scrub", () => {
  it("drops the inherited allow-scripts config in any spelling and keeps everything else", () => {
    const env = {
      npm_config_allow_scripts: '["@anthropic-ai/claude-code"]',
      NPM_CONFIG_ALLOW_SCRIPTS: "x",
      "npm_config_allow-scripts": "y",
      npm_config_cache: "C:/cache",
      npm_config_save_exact: "true",
      PATH: "/bin",
    };
    expect(scrubEnv(env)).toEqual({
      npm_config_cache: "C:/cache",
      npm_config_save_exact: "true",
      PATH: "/bin",
    });
    expect(env.npm_config_allow_scripts).toBeDefined(); // the input is not changed
  });

  it("installs only into tools/game-kit, with scripts off", () => {
    expect(INSTALL_ARGS).toEqual([
      "ci",
      "--prefix",
      "tools/game-kit",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
    ]);
  });
});
