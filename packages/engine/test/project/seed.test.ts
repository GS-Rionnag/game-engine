import { fileURLToPath } from "node:url";
import { loadDataset } from "@ce/world";
import { beforeAll, describe, expect, it } from "vitest";
import { buildCheck, localBuildTools } from "../../src/build/build-check";
import { esbuildLoader, esbuildPin } from "../../src/build/esbuild-service";
import type { KitSource } from "../../src/build/kit";
import { type WorldModuleInput, worldModuleInput } from "../../src/build/world-module";
import { IllegalAction, reduce } from "../../src/burrow/state";
import type { BurrowAction, FileWrite, Workbench } from "../../src/burrow/types";
import { gameJsonBytes } from "../../src/project/engine-files";
import { SeedPathError, seedActions, seedPlan } from "../../src/project/seed";
import {
  canvasKit,
  devEsbuildBinary,
  enc,
  fixtureManifest,
  game,
  STARTER_CONTROLS,
  sha,
} from "../build/helpers";
import { makeConfig, makeWb } from "../burrow/helpers";
import { MemoryBlobs } from "../fixtures/memory-fs-port";

/** The synthetic mystery world (Lanternwick); never a real world's data. */
const FIXTURE = fileURLToPath(new URL("../fixtures/mystery-dataset", import.meta.url));

let kit: KitSource;
let world: WorldModuleInput;
beforeAll(async () => {
  kit = await canvasKit();
  const ds = (await loadDataset(FIXTURE)).world;
  world = worldModuleInput(ds, ["wren-ostle-character", "canal-district-location"]);
});

const GAME = game({ controls: STARTER_CONTROLS });
const newGame = (over: Partial<Workbench> = {}): Workbench =>
  makeWb({ config: makeConfig(), game: GAME, ...over });

const applyAll = (wb: Workbench, actions: readonly BurrowAction[]): Workbench =>
  actions.reduce((cur, a) => reduce(cur, a).wb, wb);

const paths = (a: BurrowAction): string[] =>
  a.t === "files.engine" ? a.files.map((f) => f.path) : [];

describe("seedActions", () => {
  it("seeds a new game once: the starter + kit as a template write, then the world module", async () => {
    const blobs = new MemoryBlobs();
    const wb0 = newGame();
    expect(seedPlan(wb0)).toEqual({ starter: true, kit: true, world: true });
    const actions = await seedActions({ wb: wb0, game: GAME, kit, world, blobs });
    expect(actions.map((a) => (a.t === "files.engine" ? a.reason : a.t))).toEqual([
      "template",
      "world",
    ]);
    const template = paths(actions[0] as BurrowAction);
    for (const p of [
      "src/main.ts",
      "src/game/sim.ts",
      "src/game/rules.ts",
      "src/text/strings.ts",
      "src/assets/manifest.ts",
      "src/audio/sfx.ts",
      "src/render/view.ts",
      "src/ui/hud.ts",
      "src/ce/index.ts",
      "src/ce/boot.ts",
      "src/ce/adapter.ts",
    ]) {
      expect(template).toContain(p);
    }
    expect(template).not.toContain("src/ce/world-data.ts");
    expect(paths(actions[1] as BurrowAction)).toEqual(["src/ce/world-data.ts"]);
    // Every blob is on disk before the action is answered.
    for (const a of actions) {
      for (const f of a.t === "files.engine" ? a.files : []) {
        if ("hash" in f) expect(blobs.blobs.has(f.hash)).toBe(true);
      }
    }
    const worldText = new TextDecoder().decode(
      await blobs.get((actions[1] as { files: { hash: string }[] }).files[0]?.hash ?? ""),
    );
    expect(worldText).toContain('"Wren Ostle"');

    // B1b accepts both; afterwards the starter builds clean before any bot writes.
    const seeded = applyAll(wb0, [
      ...actions,
      { t: "files.engine", reason: "brief", files: [put(blobs, "game.json", gameJsonBytes(GAME))] },
    ]);
    expect(seeded.files?.["src/main.ts"]).toMatchObject({ by: "engine" });
    const svc = await esbuildLoader.start(esbuildPin(fixtureManifest(), devEsbuildBinary()));
    const out = await buildCheck(
      {
        files: Object.values(seeded.files ?? {}),
        read: (h) => blobs.get(h),
        kit: async () => kit,
        mode: "test",
        purpose: "gate",
      },
      localBuildTools(svc),
    );
    expect(out.result.diagnostics).toEqual([]);
    expect(out.result.ok).toBe(true);

    // A brief re-approval seeds nothing.
    expect(seedPlan(seeded)).toEqual({ starter: false, kit: false, world: false });
    expect(await seedActions({ wb: seeded, game: GAME, kit, world, blobs })).toEqual([]);
  }, 60_000);

  it("never seeds the starter after a project.import; a remix gets the kit and world module only", async () => {
    const blobs = new MemoryBlobs();
    const remix = newGame({
      importedFrom: { worldId: "synthetic", gameId: "parent-20261206-abc123" },
      files: {
        "src/main.ts": {
          path: "src/main.ts",
          ...blob(blobs, "// parent's main\n"),
          version: 1,
          by: "engine",
        },
      },
      version: 1,
    });
    expect(seedPlan(remix)).toEqual({ starter: false, kit: true, world: true });
    const actions = await seedActions({ wb: remix, game: GAME, kit, world, blobs });
    const template = actions.flatMap((a) =>
      a.t === "files.engine" && a.reason === "template" ? paths(a) : [],
    );
    expect(template.length).toBeGreaterThan(0);
    expect(template.every((p) => p.startsWith("src/ce/"))).toBe(true);
    const after = applyAll(remix, actions);
    expect(after.files?.["src/main.ts"]?.hash).toBe(remix.files?.["src/main.ts"]?.hash);
    expect(await seedActions({ wb: after, game: GAME, kit, world, blobs })).toEqual([]);
  });

  it("a template write over a live bot file is refused by the reducer", () => {
    const blobs = new MemoryBlobs();
    const live = newGame({
      files: {
        "src/main.ts": {
          path: "src/main.ts",
          ...blob(blobs, "// bot code\n"),
          version: 1,
          by: "coder-1",
        },
      },
      version: 1,
    });
    const over: BurrowAction = {
      t: "files.engine",
      reason: "template",
      files: [put(blobs, "src/main.ts", enc("// starter\n"))],
    };
    expect(() => reduce(live, over)).toThrow(IllegalAction);
    expect(() => reduce(live, over)).toThrow(/may not overwrite/);
    // And seeding a game whose src/** already has files writes no starter at all.
    expect(seedPlan(live).starter).toBe(false);
  });

  it("runs refusePath on every path and refuses rather than writing around it", async () => {
    const blobs = new MemoryBlobs();
    const hostile = (
      extra: Record<string, string>,
    ): Pick<KitSource, "ceFiles" | "templateFiles"> => ({
      ceFiles: kit.ceFiles,
      templateFiles: (e) => {
        const m = kit.templateFiles(e);
        for (const [p, t] of Object.entries(extra)) m.set(p, enc(t));
        return m;
      },
    });
    for (const [p, code] of [
      ["src/node_modules/x.ts", /reserved/],
      ["src/../escape.ts", /./],
      ["src/Main.ts", /duplicate/],
      ["src/ce/evil.ts", /template-in-src-ce/],
      ["src/game/a b.ts", /./],
    ] as const) {
      const err = await seedActions({
        wb: newGame(),
        game: GAME,
        kit: hostile({ [p]: "export {};\n" }),
        world,
        blobs,
      }).catch((e: unknown) => e);
      expect(err, p).toBeInstanceOf(SeedPathError);
      expect((err as SeedPathError).code, p).toMatch(code);
    }
    // Nothing was put for a refused seed.
    expect(blobs.puts).toBe(0);
  });
});

function blob(b: MemoryBlobs, text: string) {
  const r = b.putSync(enc(text));
  return { hash: r.hash, bytes: r.bytes };
}

function put(b: MemoryBlobs, path: string, bytes: Uint8Array): FileWrite & { hash: string } {
  const r = b.putSync(bytes);
  expect(r.hash).toBe(sha(bytes));
  return { path, hash: r.hash, bytes: r.bytes };
}
