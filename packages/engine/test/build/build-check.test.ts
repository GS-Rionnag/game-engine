import { BuildResult, type Diagnostic } from "@ce/contracts";
import { beforeAll, describe, expect, it } from "vitest";
import {
  BUILD_INTERNAL_MESSAGE,
  type BuildCheckInput,
  type BuildTools,
  buildCheck,
  isEngineFailure,
  localBuildTools,
  MAX_DIAGNOSTICS,
  runBuild,
} from "../../src/build/build-check";
import { esbuildLoader, esbuildPin } from "../../src/build/esbuild-service";
import { KIT_CORRUPT_MESSAGE, KitCorruptError, type KitSource } from "../../src/build/kit";
import { createTypechecker } from "../../src/build/typecheck";
import {
  canvasKit,
  devEsbuildBinary,
  fixtureManifest,
  game,
  project,
  STARTER_CONTROLS,
  starterFiles,
} from "./helpers";

const STARTER_GAME = game({ controls: STARTER_CONTROLS });

let tools: BuildTools;
let kit: KitSource;
beforeAll(async () => {
  const svc = await esbuildLoader.start(esbuildPin(fixtureManifest(), devEsbuildBinary()));
  tools = localBuildTools(svc, createTypechecker());
  kit = await canvasKit();
});

async function check(
  extra: Record<string, string | Uint8Array> = {},
  o: Partial<Pick<BuildCheckInput, "mode" | "purpose" | "kit">> & { tools?: BuildTools } = {},
) {
  const p = project(await starterFiles(extra), { game: STARTER_GAME });
  const out = await buildCheck(
    {
      ...p,
      kit: o.kit ?? (async () => kit),
      mode: o.mode ?? "test",
      purpose: o.purpose ?? "gate",
    },
    o.tools ?? tools,
  );
  expect(BuildResult.safeParse(out.result).success).toBe(true);
  return out;
}

const brief = (ds: readonly Diagnostic[]) =>
  ds.map((d) => `${d.source}${d.rule ? `/${d.rule}` : ""} ${d.file ?? "-"}:${d.line ?? 0}`);

describe("build.check: the Canvas template", () => {
  it("builds clean in test and play mode, with a dist from the gate build", async () => {
    const t = await check({}, { mode: "test" });
    expect(t.result.diagnostics).toEqual([]);
    expect(t.result).toMatchObject({ mode: "test", ok: true, truncated: false });
    expect(t.dist?.scripts).toEqual(["ce-bridge.js", "game.js"]);
    expect(t.result.dist).toEqual({ key: t.dist?.key, bytes: t.dist?.bytes });
    const js = new TextDecoder().decode(t.dist?.files.get("game.js"));
    expect(js).toContain("Goal reached!");

    const play = await check({}, { mode: "play" });
    expect(play.result.diagnostics).toEqual([]);
    expect(play.dist?.scripts).toEqual(["game.js"]);
    expect(play.result.key).toBe(t.result.key); // the project key doesn't depend on the mode
  }, 60_000);

  it("advisory: a test build of the view, never a dist, whatever mode was asked", async () => {
    const a = await check({}, { mode: "play", purpose: "advisory" });
    expect(a.result.ok).toBe(true);
    expect(a.result.mode).toBe("test");
    expect(a.dist).toBeUndefined();
    expect(a.result.dist).toBeUndefined();
  }, 60_000);
});

describe("build.check: one seeded error per source", () => {
  it.each([
    ["map", { "src/main.ts": undefined }, "map -:0"],
    ["guard", { "src/game/extra.ts": 'import "node:fs";\nexport const x = 1;\n' }, "guard"],
    ["esbuild", { "src/game/extra.ts": "export const x = (;\n" }, "esbuild src/game/extra.ts:1"],
    [
      "tsc",
      { "src/game/extra.ts": 'export const x: number = "one";\n' },
      "tsc src/game/extra.ts:1",
    ],
    [
      "lint",
      { "src/game/extra.ts": "export const x = Math.random();\n" },
      "lint/no-nondeterminism src/game/extra.ts:1",
    ],
  ] as const)(
    "%s",
    async (_source, files, expected) => {
      const extra: Record<string, string> = {};
      let drop: string | undefined;
      for (const [k, v] of Object.entries(files)) {
        if (v === undefined) drop = k;
        else extra[k] = v;
      }
      const all = await starterFiles(extra);
      if (extra["src/game/extra.ts"] !== undefined) {
        // Imported from main, so esbuild's module graph reaches it too.
        const main = new TextDecoder().decode(kit.templateFiles("canvas").get("src/main.ts"));
        all["src/main.ts"] = `import "./game/extra";\n${main}`;
      }
      if (drop) delete all[drop];
      const p = project(all, { game: STARTER_GAME });
      if (drop)
        p.files.splice(
          p.files.findIndex((f) => f.path === drop),
          1,
        );
      const out = await buildCheck(
        { ...p, kit: async () => kit, mode: "test", purpose: "gate" },
        tools,
      );
      expect(BuildResult.safeParse(out.result).success).toBe(true);
      expect(out.result.ok).toBe(false);
      expect(out.dist).toBeUndefined();
      expect(brief(out.result.diagnostics).some((b) => b.startsWith(expected))).toBe(true);
      expect(isEngineFailure(out.result)).toBe(false); // the game's own errors: these do bounce
      // Errors come first.
      const sev = out.result.diagnostics.map((d) => d.severity);
      expect(sev).toEqual([...sev].sort());
    },
    60_000,
  );

  it("caps the list at 200, keeps whole counts and says it truncated", async () => {
    const many = Array.from({ length: 250 }, (_, i) => `export const r${i} = Math.random();`).join(
      "\n",
    );
    const out = await check({ "src/game/noise.ts": `${many}\n` });
    expect(out.result.diagnostics).toHaveLength(MAX_DIAGNOSTICS);
    expect(out.result.truncated).toBe(true);
    expect(out.result.counts.errors).toBeGreaterThanOrEqual(250);
    expect(out.result.ok).toBe(false);
  }, 60_000);
});

describe("build.check never throws", () => {
  it("a damaged kit (at load or on the first type-check) is a failed build with the fixed message", async () => {
    const atLoad = await check(
      {},
      {
        kit: async () => {
          throw new KitCorruptError(["phaser.js: hash mismatch"]);
        },
      },
    );
    expect(atLoad.result.ok).toBe(false);
    expect(atLoad.result.diagnostics).toEqual([
      { source: "map", severity: "error", code: "kit-corrupt", message: KIT_CORRUPT_MESSAGE },
    ]);
    expect(isEngineFailure(atLoad.result)).toBe(true);
    const lazy: KitSource = {
      ...kit,
      types: () => Promise.reject(new KitCorruptError(["types/x.d.ts: hash mismatch"])),
    };
    const atTypes = await check({}, { kit: async () => lazy });
    expect(atTypes.result.diagnostics.map((d) => d.message)).toEqual([KIT_CORRUPT_MESSAGE]);
    expect(atTypes.dist).toBeUndefined();
  }, 60_000);

  it("an internal throw is a failed build with a fixed message that leaks nothing", async () => {
    const broken: BuildTools = {
      ...tools,
      bundle: () => Promise.reject(new Error("secret path C:/Users/someone/esbuild.exe")),
    };
    const out = await check({}, { tools: broken });
    expect(out.result.ok).toBe(false);
    expect(out.result.diagnostics).toEqual([
      {
        source: "map",
        severity: "error",
        code: "engine-internal",
        message: BUILD_INTERNAL_MESSAGE,
      },
    ]);
    expect(isEngineFailure(out.result)).toBe(true);
    // The throwing core is what the worker uses, so it can restart esbuild first.
    const p = project(await starterFiles(), { game: STARTER_GAME });
    await expect(
      runBuild({ ...p, kit: async () => kit, mode: "test", purpose: "gate" }, broken),
    ).rejects.toThrow(/secret path/);
  }, 60_000);

  it("a view with no game.json fails at the map, with a key from the files alone", async () => {
    const p = project(await starterFiles(), { game: null });
    const out = await buildCheck(
      { ...p, kit: async () => kit, mode: "test", purpose: "gate" },
      tools,
    );
    expect(out.result.ok).toBe(false);
    expect(out.result.key).toMatch(/^[0-9a-f]{64}$/);
    expect(out.result.diagnostics[0]?.message).toMatch(/game.json is missing/);
  });
});
