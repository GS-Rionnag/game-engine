import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { Diagnostic, type GameJson } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import type { KitSource } from "../../src/build/kit";
import { createTypechecker } from "../../src/build/typecheck";
import { fixtureKit, game, mapOf } from "./helpers";

async function check(
  files: Record<string, string | Uint8Array>,
  o: { g?: GameJson; kit?: KitSource; tc?: ReturnType<typeof createTypechecker> } = {},
) {
  const { map, diagnostics } = await mapOf(files, { game: o.g ?? game() });
  expect(diagnostics).toEqual([]);
  const tc = o.tc ?? createTypechecker();
  const ds = await tc.check(map, o.kit ?? (await fixtureKit()));
  for (const d of ds) expect(Diagnostic.safeParse(d).success).toBe(true);
  return ds;
}

/** The fixture kit with TypeScript's real lib files in place of the synthetic ones. */
async function withRealLibs(): Promise<KitSource> {
  const base = await fixtureKit();
  const libDir = dirname(createRequire(import.meta.url).resolve("typescript/lib/lib.d.ts"));
  const libs = new Map<string, string>();
  for (const f of readdirSync(libDir)) {
    if (/^lib\..*\.d\.ts$/.test(f)) libs.set(`ts-lib/${f}`, readFileSync(join(libDir, f), "utf8"));
  }
  return {
    ...base,
    kitFile: base.kitFile,
    ceFiles: base.ceFiles,
    async types() {
      const out = new Map([...(await base.types())].filter(([k]) => !k.startsWith("ts-lib/")));
      for (const [k, v] of libs) out.set(k, v);
      return out;
    },
  };
}

describe("type-check (builder program, virtual kit types)", () => {
  it("passes the starter project with the kit's types and libs", async () => {
    expect(await check({})).toEqual([]);
  });

  it("reports a type error with project file, line, column and TS code", async () => {
    const ds = await check({
      "src/game/speed.ts": "export const speed: number = 1;\nexport const bad: number = 'x';\n",
    });
    expect(ds).toEqual([
      {
        source: "tsc",
        severity: "error",
        code: "TS2322",
        file: "src/game/speed.ts",
        line: 2,
        col: 14,
        message: "Type 'string' is not assignable to type 'number'.",
      },
    ]);
  });

  it("resolves bare specifiers to the kit's types under the virtual node_modules", async () => {
    const g = game({ engine: "phaser", template: { id: "phaser", version: "0.1.0" } });
    const ok = 'import Phaser from "phaser";\nexport const v: string = Phaser.VERSION;\n';
    expect(await check({ "src/render/view.ts": ok }, { g })).toEqual([]);
    const bad = 'import { Game } from "phaser";\nnew Game({ width: 1 });\n';
    const ds = await check({ "src/render/view.ts": bad }, { g });
    expect(ds).toHaveLength(1);
    expect(ds[0]).toMatchObject({ file: "src/render/view.ts", line: 2, code: "TS2345" });
    const missing = await check({
      "src/render/view.ts": 'import x from "lodash";\nexport default x;\n',
    });
    expect(missing[0]).toMatchObject({ file: "src/render/view.ts", line: 1, code: "TS2307" });
  });

  it("types assets: binary as bytes, svg/glsl as text, json as data", async () => {
    const main = [
      'import hero from "../assets/hero.png";',
      'import icon from "../assets/icon.svg";',
      'import level from "../assets/level.json";',
      "export const n: number = hero.length + icon.length + level.w;",
      "export const wrong: string = hero;",
      "",
    ].join("\n");
    const ds = await check({
      "src/data.ts": main,
      "assets/hero.png": new Uint8Array([1, 2]),
      "assets/icon.svg": "<svg/>",
      "assets/level.json": '{"w":3}',
    });
    expect(ds.map((d) => `${d.file}:${d.line} ${d.code}`)).toEqual(["src/data.ts:5 TS2322"]);
  });

  it("checks game.json's win check export against (sim) => boolean, reported on game.json", async () => {
    const ds = await check({
      "src/game/rules.ts": "export const won = (sim: { x: number }) => 'yes';\n",
    });
    expect(ds).toHaveLength(1);
    expect(ds[0]).toMatchObject({ source: "tsc", file: "game.json", code: "TS2322" });
    expect(ds[0]?.line).toBeUndefined();
    expect(ds[0]?.message).toMatch(/^game\.json check: /);
  });

  it("re-checks incrementally with an LRU of builder programs", async () => {
    const tc = createTypechecker({ programs: 2 });
    expect(await check({}, { tc })).toEqual([]);
    const ds = await check({ "src/main.ts": "const x: number = 'a';\nexport {};\n" }, { tc });
    expect(ds.map((d) => d.code)).toEqual(["TS2322"]);
    expect(await check({}, { tc })).toEqual([]);
  });

  it("refuses a kit that pins another TypeScript", async () => {
    const kit = await fixtureKit();
    const other: KitSource = {
      ...kit,
      manifest: { ...kit.manifest, toolchain: { ...kit.manifest.toolchain, typescript: "6.0.4" } },
    };
    const { map } = await mapOf({});
    expect(await createTypechecker().check(map, other)).toEqual([
      expect.objectContaining({
        source: "tsc",
        message: expect.stringMatching(/kit pins 6\.0\.4/),
      }),
    ]);
  });

  it("with TypeScript's real libs: iterables, async, DOM; lib errors drop their location", async () => {
    const kit = await withRealLibs();
    const real = [
      "export async function draw(c: HTMLCanvasElement): Promise<number> {",
      "  const ctx = c.getContext('2d');",
      "  let n = 0;",
      "  for (const v of new Map([[1, 'a']]).values()) n += v.length;",
      "  ctx?.fillText('Hello', 0, 0);",
      "  return n + [1, 2].at(-1)!;",
      "}",
      "",
    ].join("\n");
    expect(await check({ "src/render/view.ts": real }, { kit })).toEqual([]);
    const bad = await check(
      { "src/render/view.ts": "document.body.appendChild(1);\nexport {};\n" },
      { kit },
    );
    expect(bad[0]).toMatchObject({ file: "src/render/view.ts", line: 1, code: "TS2345" });
  }, 60_000);
});
