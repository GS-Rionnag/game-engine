/**
 * R2 fix: the dev CLI reads worlds only from its synthetic folder (never the app's worlds dir), and host-env keeps the
 * dev CLI's switches out of a packaged host while always handing it the studio kit's folder.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openStudioCliOut, studioCliWorldsDir } from "../src/main/engine-host-core";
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
    for (const dir of [APP, path.join(APP, "quillbarrow"), path.resolve("/repo")]) {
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

describe("openStudioCliOut (Z-fix: an L script's events log never kills the host)", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  const temp = () => {
    const d = mkdtempSync(path.join(tmpdir(), "ce-cli-out-"));
    dirs.push(d);
    return d;
  };

  it("creates the missing out/ folder next to the script and appends to the log", async () => {
    const dir = temp();
    const script = path.join(dir, "l1.json");
    const errors: Error[] = [];
    const out = await openStudioCliOut(script, "out/l1.events.jsonl", (e) => errors.push(e));
    out.write("one\n");
    await new Promise<void>((r) => out.end(r));
    const again = await openStudioCliOut(script, "out/l1.events.jsonl", (e) => errors.push(e));
    again.write("two\n");
    await new Promise<void>((r) => again.end(r));
    expect(readFileSync(path.join(dir, "out", "l1.events.jsonl"), "utf8")).toBe("one\ntwo\n");
    expect(errors).toEqual([]);
  });

  it("rejects (never throws an unhandled stream error) when the log can't be opened", async () => {
    const dir = temp();
    // A file where the folder should be: mkdir fails, and so would the open.
    writeFileSync(path.join(dir, "out"), "");
    await expect(
      openStudioCliOut(path.join(dir, "l1.json"), "out/l1.events.jsonl", () => {}),
    ).rejects.toThrow();
  });

  it("hands a later stream error to onError instead of crashing", async () => {
    const dir = temp();
    const errors: Error[] = [];
    const out = await openStudioCliOut(path.join(dir, "l1.json"), "e.jsonl", (e) => errors.push(e));
    out.destroy(new Error("disk gone"));
    await new Promise((r) => setTimeout(r, 20));
    expect(errors.map((e) => e.message)).toEqual(["disk gone"]);
  });
});
