import path from "node:path";
import { describe, expect, it } from "vitest";
import { resolveWorldsDir } from "../src/main/worlds-dir";

const base = { appPath: path.resolve("repo/apps/desktop"), resourcesPath: path.resolve("res") };

describe("resolveWorldsDir", () => {
  it("uses the repo worlds/ next to apps/ in dev", () => {
    expect(resolveWorldsDir({ ...base, packaged: false })).toBe(path.resolve("repo/worlds"));
  });

  it("uses resources/worlds when packaged", () => {
    expect(resolveWorldsDir({ ...base, packaged: true })).toBe(path.resolve("res/worlds"));
  });

  it("honours the CE_WORLDS_DIR override in dev only", () => {
    const override = path.resolve("elsewhere");
    expect(resolveWorldsDir({ ...base, packaged: false, override })).toBe(override);
    expect(resolveWorldsDir({ ...base, packaged: true, override })).toBe(
      path.resolve("res/worlds"),
    );
  });
});
