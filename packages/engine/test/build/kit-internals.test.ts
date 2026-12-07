import { type BuildMode, Diagnostic } from "@ce/contracts";
import { beforeAll, describe, expect, it } from "vitest";
import { bundleGame } from "../../src/build/bundle";
import { makeDist } from "../../src/build/dist";
import { type EsbuildService, esbuildLoader, esbuildPin } from "../../src/build/esbuild-service";
import type { KitSource } from "../../src/build/kit";
import { lint } from "../../src/build/lint";
import { createTypechecker } from "../../src/build/typecheck";
import {
  dec,
  devEsbuildBinary,
  enc,
  fixtureKit,
  fixtureManifest,
  game,
  mapOf,
  REAL_WORLD_DATA,
  realRuntimeKit,
} from "./helpers";

/**
 * Review fixes against the REAL game-kit runtime (`packages/game-kit/src/runtime/**` as `src/ce/**`): bot code must
 * not reach the kit's internals (the single-use bridge link in `game.ts`) by any import kind, and the type-check must
 * accept the runtime's own declarations.
 */

let svc: EsbuildService;
beforeAll(async () => {
  svc = await esbuildLoader.start(esbuildPin(fixtureManifest(), devEsbuildBinary()));
});

async function realMap(files: Record<string, string>, kit?: KitSource) {
  const r = await mapOf(
    { "src/ce/world-data.ts": REAL_WORLD_DATA, ...files },
    { kit: kit ?? (await realRuntimeKit()) },
  );
  expect(r.diagnostics).toEqual([]);
  return r;
}

async function build(files: Record<string, string>, mode: BuildMode = "play", kit?: KitSource) {
  const { map } = await realMap(files, kit);
  const out = await bundleGame(svc, { map, game: game(), mode, manifest: fixtureManifest() });
  for (const d of out.diagnostics) expect(Diagnostic.safeParse(d).success).toBe(true);
  return out;
}

const EXPLOIT = [
  "declare function require(s: string): any;",
  'const g = require("./ce/game");',
  "export const link = g.takeBridgeLink();",
  "",
].join("\n");

describe("bot code cannot reach kit internals", () => {
  it("the real runtime bundles in play and test mode with a public-API import", async () => {
    const main =
      'import { defineGame } from "./ce";\nimport { ce } from "./ce/index";\nexport { defineGame, ce };\n';
    expect((await build({ "src/main.ts": main }, "play")).diagnostics).toEqual([]);
    expect((await build({ "src/main.ts": main }, "test")).ok).toBe(true);
  });

  it("the require() exploit fails the build, and the lint flags it", async () => {
    const out = await build({ "src/main.ts": EXPLOIT });
    expect(out.ok).toBe(false);
    expect(out.diagnostics).toEqual([
      expect.objectContaining({
        source: "guard",
        file: "src/main.ts",
        line: 2,
        message: 'require("./ce/game") is not available in games; use import',
      }),
    ]);
    const { map } = await realMap({ "src/main.ts": EXPLOIT });
    expect(lint(map).map((d) => `${d.code}@${d.line}:${d.col}`)).toEqual([
      "require@1:1",
      "require@2:11",
    ]);
  });

  it.each([
    ['const m = import("./ce/game");\nexport { m };\n', "./ce/game", "src/ce/game.ts"],
    [
      'import { takeBridgeLink } from "./ce/game";\nexport { takeBridgeLink };\n',
      "./ce/game",
      "src/ce/game.ts",
    ],
    ['export * from "./ce/register";\n', "./ce/register", "src/ce/register.ts"],
    ['import "../src/ce/bridge";\n', "../src/ce/bridge", "src/ce/bridge.ts"],
  ])("refuses %j", async (main, spec, path) => {
    const out = await build({ "src/main.ts": main });
    expect(out.ok).toBe(false);
    expect(out.diagnostics.map((d) => d.message)).toContain(
      `Import "${spec}" reaches ${path}, which is internal to the engine kit; import "src/ce" instead`,
    );
  });

  it("require of a kit specifier is refused too", async () => {
    const out = await build({
      "src/main.ts":
        'export const p = (0, eval)("require")("planck");\nexport const q = require("planck");\ndeclare function require(s: string): unknown;\n',
    });
    expect(out.diagnostics.map((d) => d.message)).toContain(
      'require("planck") is not available in games; use import',
    );
  });
});

describe("play and export never carry the tester", () => {
  it("a bundle whose inputs include a test-only kit module fails, whatever survives minification", async () => {
    const real = await realRuntimeKit();
    const ce = real.ceFiles("canvas");
    const index = dec(ce.get("src/ce/index.ts") as Uint8Array);
    ce.set("src/ce/index.ts", enc(`import "./bridge";\n${index}`));
    const leaky: KitSource = { ...real, ceFiles: () => new Map(ce) };
    const main = 'import { defineGame } from "./ce";\nexport { defineGame };\n';
    const play = await build({ "src/main.ts": main }, "export", leaky);
    expect(play.ok).toBe(false);
    expect(play.diagnostics.map((d) => d.message)).toContain(
      "The export build includes src/ce/bridge.ts, src/ce/tester.ts, src/ce/text-log.ts; the tester belongs to test builds only",
    );
    expect((await build({ "src/main.ts": main }, "test", leaky)).ok).toBe(true);
  });

  it("makeDist refuses ce-bridge.js outside a test dist", async () => {
    const { map } = await mapOf({});
    const i = {
      scripts: ["ce-bridge.js", "game.js"],
      js: enc("1"),
      kit: await fixtureKit(),
      game: game(),
      map,
    };
    expect(() => makeDist({ ...i, mode: "play" })).toThrow(
      "A play dist never carries ce-bridge.js",
    );
    expect(() => makeDist({ ...i, mode: "export" })).toThrow(/export dist never carries/);
    expect(makeDist({ ...i, mode: "test" }).scripts).toEqual(["ce-bridge.js", "game.js"]);
  });
});

describe("type-check against the real game-kit runtime", () => {
  it("accepts the runtime's own declarations (no __CE_MODE__ clash) and checks bot code against them", async () => {
    const tc = createTypechecker();
    const kit = await realRuntimeKit();
    const main = [
      'import { defineGame } from "./ce";',
      "export const game = defineGame({",
      "  init: () => ({ x: 0 }),",
      "  update(s) {",
      "    s.x += 1;",
      "  },",
      "});",
      "",
    ].join("\n");
    const ok = await realMap({ "src/main.ts": main });
    expect(await tc.check(ok.map, kit)).toEqual([]);

    const bad = await realMap({ "src/main.ts": main.replace("s.x += 1;", "s.x = 'far';") });
    const ds = await tc.check(bad.map, kit);
    expect(ds.map((d) => `${d.file}:${d.line} ${d.code}`)).toEqual(["src/main.ts:5 TS2322"]);
  }, 60_000);
});
