import { Diagnostic, type EngineId } from "@ce/contracts";
import type { BuildFailure, Message } from "esbuild";
import { beforeAll, describe, expect, it } from "vitest";
import { type EsbuildService, esbuildLoader, esbuildPin } from "../../src/build/esbuild-service";
import { VIRTUAL } from "../../src/build/file-map";
import { esbuildDiagnostic, guardPlugin, newGuardState } from "../../src/build/guard";
import { devEsbuildBinary, fixtureManifest, game, mapOf } from "./helpers";

let svc: EsbuildService;
beforeAll(async () => {
  svc = await esbuildLoader.start(esbuildPin(fixtureManifest(), devEsbuildBinary()));
});

/** Bundle `files` (on top of the default project) through the guard; the diagnostics are contract-shaped. */
async function guarded(files: Record<string, string | Uint8Array>, engine: EngineId = "canvas") {
  const { map, diagnostics } = await mapOf(files, {
    game: game({ engine, template: { id: engine, version: "0.1.0" } }),
  });
  expect(diagnostics).toEqual([]);
  const state = newGuardState();
  let messages: Message[] = [];
  let js = "";
  try {
    const r = await svc.build({
      entryPoints: [VIRTUAL.entry],
      bundle: true,
      write: false,
      format: "iife",
      platform: "browser",
      logLevel: "silent",
      define: { __CE_MODE__: '"test"' },
      plugins: [guardPlugin(map, engine, state)],
    });
    js = r.outputFiles?.[0]?.text ?? "";
  } catch (e) {
    messages = (e as BuildFailure).errors;
  }
  const ds = messages.map((m) => esbuildDiagnostic(m, "error"));
  for (const d of ds) expect(Diagnostic.safeParse(d).success).toBe(true);
  return { ds, js, state };
}

const importing = (spec: string) => `import x from ${JSON.stringify(spec)};\nexport default x;\n`;

describe("the guard (S2 §3)", () => {
  it("bundles a clean project from memory: entry → register → main, kit imports via __CE_KIT__", async () => {
    const { ds, js, state } = await guarded({}, "phaser");
    expect(ds).toEqual([]);
    expect(js).toContain('globalThis.__CE_KIT__["phaser"]');
    expect(js.indexOf("__CE_REGISTER__")).toBeLessThan(js.indexOf("defineGame({"));
    expect([...state.kitSpecifiers]).toEqual(["phaser"]);
  });

  it.each([
    ["../../outside/secret", 'Import "../../outside/secret" escapes the project folder'],
    ["./../../../x", 'Import "./../../../x" escapes the project folder'],
    ["C:/Windows/win.ini", 'Import "C:/Windows/win.ini" is an absolute path'],
    ["C:\\Windows\\win.ini", 'uses "\\"; use "/" between folders'],
    ["\\\\server\\share\\x", 'uses "\\"; use "/" between folders'],
    ["//server/share/x", "is a network path"],
    ["/etc/passwd", 'Import "/etc/passwd" is an absolute path'],
    ["file:///C:/x.ts", "is a URL"],
    ["https://cdn.example.com/x.js", "is a URL"],
    ["data:text/javascript,1", "is a URL"],
    ["node:fs", "Node modules are not available in games"],
    ["fs", '"fs" is not in the canvas engine kit. Available: planck'],
    ["lodash", '"lodash" is not in the canvas engine kit. Available: planck'],
    ["ce:game", 'Import "ce:game" is internal to the engine kit'],
    ["ce:checks", 'Import "ce:checks" is internal to the engine kit'],
    ["./Missing", 'Cannot find "./Missing"'],
    ["./game/RULES", 'Import "./game/RULES" matches "src/game/rules.ts" only in letter case'],
    ["../assets/none.png", 'Import "../assets/none.png": the asset assets/none.png does not exist'],
    ["../game.json", 'Cannot find "../game.json"'],
  ])("refuses %s with file, line and column", async (spec, msg) => {
    const { ds } = await guarded({ "src/main.ts": `// a game\n${importing(spec)}` });
    expect(ds).toHaveLength(1);
    expect(ds[0]).toMatchObject({
      source: "guard",
      severity: "error",
      file: "src/main.ts",
      line: 2,
    });
    expect(ds[0]?.col).toBe(15);
    expect(ds[0]?.message).toContain(msg);
  });

  it("allows only the engine's kit specifiers, with the three/examples/jsm alias", async () => {
    const phaserOnly = await guarded(
      { "src/main.ts": importing("phaser/src/core/Game") },
      "phaser",
    );
    expect(phaserOnly.ds[0]?.message).toBe(
      '"phaser/src/core/Game" is not in the phaser engine kit. Available: phaser',
    );
    const ktx = await guarded(
      { "src/main.ts": importing("three/addons/loaders/KTX2Loader.js") },
      "three",
    );
    expect(ktx.ds[0]?.message).toMatch(
      /^"three\/addons\/loaders\/KTX2Loader\.js" is not in the three engine kit\. Available: three, three\/addons\/controls\/OrbitControls\.js/,
    );
    const alias = await guarded(
      { "src/main.ts": importing("three/examples/jsm/controls/OrbitControls.js") },
      "three",
    );
    expect(alias.ds).toEqual([]);
    expect([...alias.state.kitSpecifiers]).toContain("three/addons/controls/OrbitControls.js");
    expect(alias.js).toContain('__CE_KIT__["three/addons/controls/OrbitControls.js"]');
    const otherEngine = await guarded({ "src/main.ts": importing("phaser") }, "canvas");
    expect(otherEngine.ds[0]?.message).toContain('"phaser" is not in the canvas engine kit');
  });

  it("loads assets from memory by type and counts their bytes", async () => {
    const png = new Uint8Array([137, 80, 78, 71, 1, 2, 3]);
    const main = [
      'import hero from "../assets/hero.png";',
      'import icon from "../assets/icon.svg";',
      'import shader from "./fx/glow.glsl";',
      'import level from "../assets/level.json";',
      "console.log(hero.length, icon.length, shader.length, level.w);",
      "",
    ].join("\n");
    const { ds, js, state } = await guarded({
      "src/main.ts": main,
      "assets/hero.png": png,
      "assets/icon.svg": "<svg></svg>",
      "assets/level.json": '{"w":3}',
      "src/fx/glow.glsl": "void main() {}",
    });
    expect(ds).toEqual([]);
    expect(js).toContain("<svg></svg>");
    expect(js).toContain("void main() {}");
    expect(js).toMatch(/Uint8Array|__toBinary/);
    expect(state.assetBytes).toBe(png.length + "<svg></svg>".length + '{"w":3}'.length);
  });

  it("keeps project locations and drops virtual and kit ones, keeping the message (N §8 N2)", () => {
    const at = (file: string): Message => ({
      id: "",
      pluginName: "",
      text: "boom",
      location: {
        file,
        namespace: "",
        line: 3,
        column: 4,
        length: 1,
        lineText: "",
        suggestion: "",
      },
      notes: [],
      detail: undefined,
    });
    expect(esbuildDiagnostic(at("ce-proj:src/a.ts"), "warning")).toEqual({
      source: "esbuild",
      severity: "warning",
      file: "src/a.ts",
      line: 3,
      col: 5,
      message: "boom",
    });
    for (const f of ["ce-virtual:ce:checks", "ce-kit:phaser", "C:/x/y.ts", "ce-proj:../x.ts"]) {
      expect(esbuildDiagnostic(at(f), "error")).toEqual({
        source: "esbuild",
        severity: "error",
        message: "boom",
      });
    }
  });
});

describe("map keys (S2 §3, via buildFileMap's refusePath)", () => {
  it.each([
    "../escape.ts",
    "src/../../escape.ts",
    "src/./y.ts",
    "/etc/escape.ts",
    "//server/share/x.ts",
    "C:/Windows/escape.ts",
    "src\\win.ts",
    "src/x.ts:hidden.ts",
    "src/y.ts.",
    "src/node_modules/x.ts",
  ])("refuses %s", async (key) => {
    const r = await mapOf({ [key]: "export {};\n" });
    expect(r.diagnostics.length).toBeGreaterThanOrEqual(1);
    expect(r.diagnostics[0]?.source).toBe("map");
    expect(r.map.has(key)).toBe(false);
  });
});
