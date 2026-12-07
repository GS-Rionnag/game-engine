import { Diagnostic, FILE_LIMITS } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import { buildFileMap, VIRTUAL } from "../../src/build/file-map";
import { distKey, projectKey, stableJson } from "../../src/build/keys";
import { dec, enc, fixtureKit, fixtureManifest, game, mapOf, project } from "./helpers";

const messages = (ds: Diagnostic[]) => ds.map((d) => `${d.source}:${d.file ?? "-"}: ${d.message}`);

describe("buildFileMap", () => {
  it("takes src/assets/sounds from the store, src/ce/** from the kit, and adds the virtual modules", async () => {
    const r = await mapOf({
      "src/ce/index.ts": "export const hacked = true;\n",
      "src/ce/extra.ts": "export {};\n",
      "assets/hero.png": new Uint8Array([137, 80, 78, 71]),
      "design.md": "# notes\n",
      "lore/a.md": "lore\n",
      "brief.md": "brief\n",
    });
    expect(messages(r.diagnostics)).toEqual([]);
    expect(r.game?.engine).toBe("canvas");
    expect([...r.map.keys()].sort()).toEqual([
      "assets/hero.png",
      VIRTUAL.checks,
      VIRTUAL.entry,
      VIRTUAL.game,
      "src/ce/adapter.ts",
      "src/ce/index.ts",
      "src/ce/register.ts",
      "src/ce/world-data.ts",
      "src/game/rules.ts",
      "src/main.ts",
    ]);
    const kit = await fixtureKit();
    expect(r.map.get("src/ce/index.ts")).toEqual(kit.ceFiles("canvas").get("src/ce/index.ts"));
    expect(dec(r.map.get(VIRTUAL.entry) ?? enc(""))).toBe(
      'import "./src/ce/register.ts";\nimport "./src/main.ts";\nimport { GAME } from "ce:game";\n' +
        'import { loseCheck, winCheck } from "ce:checks";\nimport { start } from "./src/ce/adapter.ts";\n' +
        "void start(GAME, { winCheck, loseCheck });\n",
    );
    expect(dec(r.map.get(VIRTUAL.checks) ?? enc(""))).toBe(
      'import { won as ceWin } from "./src/game/rules.ts";\n' +
        "type Check = (sim: never) => boolean;\n" +
        "export const winCheck: Check = ceWin;\n" +
        "export const loseCheck: Check | undefined = undefined;\n",
    );
    const ceGame = dec(r.map.get(VIRTUAL.game) ?? enc(""));
    expect(ceGame).toContain('"viewport":{"width":640,"height":360}');
    expect(ceGame).toContain('"engine":"canvas"');
  });

  it("takes the world module only when the engine wrote it", async () => {
    const r = await mapOf({}, { by: { "src/ce/world-data.ts": "coder-1" } });
    expect(r.map.has("src/ce/world-data.ts")).toBe(false);
    expect(messages(r.diagnostics)).toEqual([
      "map:src/ce/world-data.ts: src/ce/world-data.ts is missing; the engine writes it when the brief is approved",
    ]);
  });

  it("runs refusePath on every key and re-checks the store limits", async () => {
    const r = await mapOf({
      "src/node_modules/phaser/index.ts": "export {};\n",
      "src/tsconfig.json": "{}",
      "src/bad.js": "x",
      "src/big.ts": "x".repeat(FILE_LIMITS.textBytes + 1),
      "src/bin.ts": new Uint8Array([0xff, 0xfe, 0x00]),
    });
    expect(messages(r.diagnostics)).toEqual([
      expect.stringMatching(/^map:src\/bad\.js: .*must end in \.ts/),
      expect.stringMatching(/^map:src\/big\.ts: src\/big\.ts is \d+ bytes; the limit is 524288$/),
      "map:src/bin.ts: src/bin.ts is not valid UTF-8 text",
      expect.stringMatching(/^map:src\/node_modules\/phaser\/index\.ts: .*node_modules folder/),
      expect.stringMatching(/^map:src\/tsconfig\.json: .*tool config file/),
    ]);
    for (const p of ["src/bad.js", "src/big.ts", "src/bin.ts", "src/tsconfig.json"]) {
      expect(r.map.has(p)).toBe(false);
    }
    for (const d of r.diagnostics) expect(Diagnostic.safeParse(d).success).toBe(true);
  });

  it("fails on a missing or invalid game.json, a kit version mismatch and missing modules", async () => {
    expect(messages((await mapOf({}, { game: null })).diagnostics)).toEqual([
      "map:-: game.json is missing; the engine writes it from the approved brief",
    ]);
    const bad = await mapOf({ "game.json": '{"schema":1}' }, { game: null });
    expect(bad.game).toBeNull();
    expect(messages(bad.diagnostics)[0]).toMatch(/^map:game\.json: game\.json is invalid/);

    const old = await mapOf({}, { game: game({ template: { id: "canvas", version: "0.0.9" } }) });
    expect(messages(old.diagnostics)).toContain(
      "map:game.json: This game was made with kit 0.0.9; this app ships kit 0.1.0. Remix it to rebuild.",
    );
  });

  it("reports a missing main module and a check module that does not exist", async () => {
    const p = project({});
    const files = p.files.filter((f) => f.path !== "src/main.ts" && f.path !== "src/game/rules.ts");
    const r = await buildFileMap({ files, read: p.read, kit: await fixtureKit() });
    expect(messages(r.diagnostics)).toEqual([
      "map:-: src/main.ts is missing; every game starts there",
      "map:game.json: game.json names the check src/game/rules.ts#won, but src/game/rules.ts does not exist",
    ]);
  });
});

describe("keys", () => {
  const m = fixtureManifest();
  const p = () => project({ "design.md": "# a\n", "assets/a.png": new Uint8Array([1]) });

  it("stableJson sorts keys at every level and drops undefined", () => {
    expect(stableJson({ b: 1, a: { d: [2, { y: 1, x: undefined }], c: null } })).toBe(
      '{"a":{"c":null,"d":[2,{"y":1}]},"b":1}',
    );
  });

  it("project key: moves with build inputs, the kit and the toolchain; ignores design, lore, order and case", () => {
    const g = game();
    const base = projectKey(p().files, g, m);
    expect(base).toMatch(/^[0-9a-f]{64}$/);
    const files = p().files;
    expect(projectKey([...files].reverse(), g, m)).toBe(base);
    const noDesign = files.filter((f) => f.path !== "design.md");
    expect(projectKey(noDesign, g, m)).toBe(base);
    const upper = files.map((f) => (f.path === "src/main.ts" ? { ...f, path: "src/MAIN.ts" } : f));
    expect(projectKey(upper, g, m)).toBe(base);
    const deleted = files.map((f) =>
      f.path === "assets/a.png" ? { ...f, deleted: true as const } : f,
    );
    expect(projectKey(deleted, g, m)).not.toBe(base);

    const edited = files.map((f) =>
      f.path === "src/main.ts" ? { ...f, hash: "0".repeat(64) } : f,
    );
    expect(projectKey(edited, g, m)).not.toBe(base);
    expect(projectKey(files, { ...g, physics: "planck" }, m)).not.toBe(base);
    expect(projectKey(files, g, { ...m, bridge: { sha256: "1".repeat(64) } })).not.toBe(base);
    const tc = {
      ...m.toolchain,
      esbuildSha256: { ...m.toolchain.esbuildSha256, "linux-x64": "2".repeat(64) },
    };
    expect(projectKey(files, g, { ...m, toolchain: tc })).not.toBe(base);
    expect(projectKey(files, g, { ...m, types: {} })).not.toBe(base);
  });

  it("dist key: every script in order plus the proof's game.json fields only", () => {
    const g = game();
    const s = [
      { name: "ce-bridge.js", sha256: "a".repeat(64) },
      { name: "game.js", sha256: "b".repeat(64) },
    ];
    const base = distKey(s, g);
    expect(distKey([...s].reverse(), g)).not.toBe(base);
    expect(distKey(s, { ...g, title: "Other", viewport: { width: 800, height: 600 } })).toBe(base);
    expect(distKey(s, { ...g, testerApi: 1 })).toBe(base);
    const lose = { module: "src/game/rules.ts", export: "lost", summary: "Out of time" };
    expect(distKey(s, { ...g, loseCheck: lose })).not.toBe(base);
    expect(distKey(s, { ...g, controls: { ...g.controls, pointer: true } })).not.toBe(base);
  });
});
