import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type BuildMode, Diagnostic, FILE_LIMITS, type GameJson } from "@ce/contracts";
import { beforeAll, describe, expect, it } from "vitest";
import { bundleGame } from "../../src/build/bundle";
import { EXPORT_CSP, makeDist, PAGE_FILE, renderPage } from "../../src/build/dist";
import { type EsbuildService, esbuildLoader, esbuildPin } from "../../src/build/esbuild-service";
import { distKey } from "../../src/build/keys";
import { loadKit } from "../../src/build/kit";
import {
  dec,
  devEsbuildBinary,
  FIXTURE_KIT_DIR,
  fixtureKit,
  fixtureManifest,
  game,
  mapOf,
  sha,
} from "./helpers";

let svc: EsbuildService;
beforeAll(async () => {
  svc = await esbuildLoader.start(esbuildPin(fixtureManifest(), devEsbuildBinary()));
});

async function bundle(
  files: Record<string, string | Uint8Array>,
  mode: BuildMode,
  g: GameJson = game(),
) {
  const { map, diagnostics } = await mapOf(files, { game: g });
  expect(diagnostics).toEqual([]);
  const out = await bundleGame(svc, { map, game: g, mode, manifest: fixtureManifest() });
  for (const d of out.diagnostics) expect(Diagnostic.safeParse(d).success).toBe(true);
  return { ...out, text: out.js ? dec(out.js) : "", map };
}

const phaser = game({ engine: "phaser", template: { id: "phaser", version: "0.1.0" } });

describe("bundle modes", () => {
  it("test: the bridge first, register before main, an inline sourcemap, import.meta.url defined", async () => {
    const r = await bundle({ "src/extra.ts": "export const base = import.meta.url;\n" }, "test");
    expect(r.ok).toBe(true);
    expect(r.scripts).toEqual(["ce-bridge.js", "game.js"]);
    expect(r.text).toContain("__CE_REGISTER__");
    expect(r.text).toContain("//# sourceMappingURL=data:application/json;base64,");
    expect(r.text).not.toContain("import.meta");
  });

  it("play and export: minified, no bridge script, no __CE_ hook left", async () => {
    for (const mode of ["play", "export"] as const) {
      const r = await bundle({}, mode, phaser);
      expect(r.ok, mode).toBe(true);
      expect(r.scripts).toEqual(["phaser.js", "game.js"]);
      expect(r.text).not.toMatch(/__CE_(TEST|REGISTER|MODE)__/);
      expect(r.text).toMatch(/__CE_KIT__(\.phaser|\["phaser"\])/);
      expect(r.text).not.toContain("sourceMappingURL");
      expect(r.text.split("\n").length).toBeLessThan(5);
    }
  });

  it("post-bundle check: bot code that names a test hook fails a play build, not a test build", async () => {
    const main =
      'console.log((globalThis as unknown as Record<string, unknown>)["__CE_TEST__"]);\n';
    const play = await bundle({ "src/main.ts": main }, "play");
    expect(play.ok).toBe(false);
    expect(play.js).toBeNull();
    expect(play.diagnostics).toEqual([
      {
        source: "guard",
        severity: "error",
        message:
          "The play build still contains __CE_TEST__; only test builds may reach the tester bridge",
      },
    ]);
    expect((await bundle({ "src/main.ts": main }, "test")).ok).toBe(true);
  });

  it("loads optional kit files only when imported, and fails when the kit lacks an engine's file", async () => {
    expect((await bundle({}, "play")).scripts).toEqual(["game.js"]);
    const planck = await bundle(
      { "src/main.ts": 'import { Vec2 } from "planck";\nconsole.log(Vec2(1, 2));\n' },
      "play",
      game({ physics: "planck" }),
    );
    expect(planck.scripts).toEqual(["planck.js", "game.js"]);
    const three = await bundle(
      {},
      "test",
      game({
        engine: "three",
        engineVersion: "0.187.0",
        template: { id: "three", version: "0.1.0" },
      }),
    );
    expect(three.ok).toBe(false);
    expect(three.diagnostics.map((d) => d.message)).toEqual(["The game kit has no three.js"]);
  });

  it("maps esbuild syntax errors to the project file, line and column", async () => {
    const r = await bundle({ "src/main.ts": "const a = 1;\nconst b = ;\n" }, "test");
    expect(r.ok).toBe(false);
    expect(r.diagnostics).toEqual([
      expect.objectContaining({ source: "esbuild", file: "src/main.ts", line: 2, col: 11 }),
    ]);
  });

  it("caps the bundled asset bytes", async () => {
    const big = new Uint8Array(6 * 1024 * 1024 + 1);
    const files: Record<string, Uint8Array | string> = {};
    const imports: string[] = [];
    for (let n = 0; n < 4; n++) {
      files[`assets/big${n}.png`] = big;
      imports.push(`import b${n} from "../assets/big${n}.png";`);
    }
    files["src/main.ts"] = `${imports.join("\n")}\nconsole.log(b0, b1, b2, b3);\n`;
    const r = await bundle(files, "play");
    expect(r.assetBytes).toBe(4 * big.length);
    expect(r.ok).toBe(false);
    expect(r.diagnostics.map((d) => d.message)).toEqual([
      `The game bundles ${4 * big.length} bytes of assets; the limit is ${FILE_LIMITS.bundledAssetBytes}`,
    ]);
  }, 60_000);
});

describe("dists and pages", () => {
  it("builds a dist from in-memory kit bytes, keyed by exactly the scripts it loads", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ce-kit-"));
    await cp(FIXTURE_KIT_DIR, dir, { recursive: true });
    const kit = await loadKit(dir, fixtureManifest());
    await rm(dir, { recursive: true, force: true }); // nothing is re-read from disk

    const r = await bundle({}, "test", phaser);
    const js = r.js as Uint8Array;
    const d = makeDist({ mode: "test", scripts: r.scripts, js, kit, game: phaser, map: r.map });
    expect([...d.files.keys()]).toEqual([PAGE_FILE, "ce-bridge.js", "phaser.js", "game.js"]);
    expect(sha(d.files.get("phaser.js") as Uint8Array)).toBe(fixtureManifest().files[0]?.sha256);
    expect(d.files.get("ce-bridge.js")).toBe(kit.bridge);
    expect(d.key).toBe(
      distKey(
        [
          { name: "ce-bridge.js", sha256: fixtureManifest().bridge.sha256 },
          { name: "phaser.js", sha256: fixtureManifest().files[0]?.sha256 ?? "" },
          { name: "game.js", sha256: sha(js) },
        ],
        phaser,
      ),
    );
    expect(d.bytes).toBe([...d.files.values()].reduce((n, b) => n + b.length, 0));

    const page = dec(d.files.get(PAGE_FILE) as Uint8Array);
    expect(page).toContain(
      '<script src="ce-bridge.js"></script>\n<script src="phaser.js"></script>\n<script src="game.js"></script>',
    );
    expect(page).not.toMatch(/<script>|<script(?![^>]*\bsrc=)|style/);
    expect(page).not.toContain("Content-Security-Policy");

    const other = makeDist({
      mode: "test",
      scripts: r.scripts,
      js: new Uint8Array([1]),
      kit,
      game: phaser,
      map: r.map,
    });
    expect(other.key).not.toBe(d.key);
  });

  it("export: the CSP meta, relative scripts, credits passed through, the title escaped", async () => {
    const credits = '{"files":[]}';
    const g = game({ title: 'Box <"Goal">' });
    const r = await bundle({ "assets/CREDITS.json": credits }, "export", g);
    const d = makeDist({
      mode: "export",
      scripts: r.scripts,
      js: r.js as Uint8Array,
      kit: await fixtureKit(),
      game: g,
      map: r.map,
    });
    expect([...d.files.keys()]).toEqual([PAGE_FILE, "game.js", "assets/CREDITS.json"]);
    const page = dec(d.files.get(PAGE_FILE) as Uint8Array);
    expect(page).toContain(
      `<meta http-equiv="Content-Security-Policy" content="${EXPORT_CSP.replaceAll("'", "&#39;")}">`,
    );
    expect(page).toContain("<title>Box &lt;&quot;Goal&quot;&gt;</title>");
    expect(page).toContain('<script src="game.js"></script>');
    expect(renderPage("t", ["game.js"], "play")).not.toContain("Content-Security-Policy");
  });
});
