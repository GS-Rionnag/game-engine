import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as contracts from "../src/index";
import { WorldIdSlug as IpcWorldIdSlug } from "../src/ipc";
import { OrderId } from "../src/orchestrator";
import { FILE_LIMITS, globCovers, globsOverlap, PathGlob, READ_ONLY_FOR_BOTS } from "../src/paths";
import {
  ActionBinding,
  ActionMap,
  BuildResult,
  CheckRef,
  DesignMeta,
  Diagnostic,
  ENGINE_IDS,
  ENGINE_PINS,
  FileAuthor,
  FileEntry,
  GameId,
  GameJson,
  KeyCode,
  Lineage,
  MODULE_OWNERS,
  ModuleEntry,
  PHYSICS_IDS,
  PHYSICS_PINS,
  ProjectRef,
  ROLE_WRITE_ROOTS,
  RouteId,
  Sha256,
  STUDIO_ROLES,
  StringsReport,
  StudioRole,
  WorldIdSlug,
} from "../src/project";

function fixture(name: string): Record<string, unknown> {
  return JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), "utf8"));
}

const phaser = fixture("game.phaser.json");
const three = fixture("game.three.json");
const design = fixture("design-meta.json");
const build = fixture("build-result.json");

const clone = <T>(v: T): T => structuredClone(v);
const HASH = "a".repeat(64);

type Mod = { id: string; owner: string; paths: string[]; purpose: string; dependsOn: string[] };
function withModules(mods: Mod[], extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { ...clone(design), modules: mods, ...extra };
}
const coder = (id: string, paths: string[], dependsOn: string[] = []): Mod => ({
  id,
  owner: "coder",
  paths,
  purpose: "x",
  dependsOn,
});
const CORE = coder("game-core", ["src/game/**"]);

describe("fixtures", () => {
  it("parse", () => {
    expect(GameJson.safeParse(phaser).success).toBe(true);
    expect(GameJson.safeParse(three).success).toBe(true);
    expect(DesignMeta.safeParse(design).success).toBe(true);
    expect(BuildResult.safeParse(build).success).toBe(true);
  });
});

describe("ids", () => {
  it("WorldIdSlug moved here; ipc re-exports the same object", () => {
    expect(IpcWorldIdSlug).toBe(WorldIdSlug);
    expect(contracts.WorldIdSlug).toBe(WorldIdSlug);
    expect(WorldIdSlug.safeParse("sample-world").success).toBe(true);
    expect(WorldIdSlug.safeParse("Sample").success).toBe(false);
  });

  it("project.ts imports only zod and ./paths (no ipc ↔ project cycle)", () => {
    const src = readFileSync(new URL("../src/project.ts", import.meta.url), "utf8");
    const froms = [...src.matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]).sort();
    expect(froms).toEqual(["./paths", "zod"]);
  });

  it("GameId is lowercase only", () => {
    expect(GameId.safeParse("my_game-2").success).toBe(true);
    for (const bad of ["My-game", "GAME", "-game", "_game", "", "a".repeat(129), "a/b", "a.b"]) {
      expect(GameId.safeParse(bad).success, bad).toBe(false);
    }
    expect(GameId.safeParse("a".repeat(128)).success).toBe(true);
  });

  it("ProjectRef, RouteId, Sha256", () => {
    expect(ProjectRef.safeParse({ worldId: "w", gameId: "g" }).success).toBe(true);
    expect(ProjectRef.safeParse({ worldId: "w", gameId: "G" }).success).toBe(false);
    expect(ProjectRef.safeParse({ worldId: "w", gameId: "g", extra: 1 }).success).toBe(false);
    expect(RouteId.safeParse("r-1").success).toBe(true);
    expect(RouteId.safeParse("r-999999").success).toBe(true);
    expect(RouteId.safeParse("r-1234567").success).toBe(false);
    expect(RouteId.safeParse("R-1").success).toBe(false);
    expect(Sha256.safeParse(HASH).success).toBe(true);
    expect(Sha256.safeParse("A".repeat(64)).success).toBe(false);
    expect(Sha256.safeParse("a".repeat(63)).success).toBe(false);
  });

  it("Lineage", () => {
    expect(Lineage.safeParse({ parent: "a", root: "a", generation: 1 }).success).toBe(true);
    expect(Lineage.safeParse({ parent: "b", root: "a", generation: 2 }).success).toBe(true);
    expect(Lineage.safeParse({ parent: "b", root: "a", generation: 1 }).success).toBe(false);
    expect(Lineage.safeParse({ parent: "a", root: "a", generation: 0 }).success).toBe(false);
    expect(Lineage.safeParse({ parent: "a", root: "a", generation: 1000 }).success).toBe(false);
    expect(Lineage.safeParse({ parent: "A", root: "a", generation: 1 }).success).toBe(false);
  });

  it("FileAuthor and FileEntry", () => {
    for (const ok of ["engine", "customer", "o-12"]) {
      expect(FileAuthor.safeParse(ok).success, ok).toBe(true);
    }
    expect(FileAuthor.safeParse("Engine").success).toBe(false);
    const entry = { hash: HASH, bytes: 10, version: 3, by: "engine" };
    expect(FileEntry.safeParse(entry).success).toBe(true);
    expect(FileEntry.safeParse({ ...entry, deleted: true }).success).toBe(true);
    expect(FileEntry.safeParse({ ...entry, deleted: false }).success).toBe(false);
    expect(FileEntry.safeParse({ ...entry, bytes: -1 }).success).toBe(false);
    expect(FileEntry.safeParse({ ...entry, bytes: 1.5 }).success).toBe(false);
    expect(FileEntry.safeParse({ ...entry, bytes: 8 * 1024 * 1024 + 1 }).success).toBe(false);
    expect(FileEntry.safeParse({ ...entry, path: "src/a.ts" }).success).toBe(false);
  });
});

describe("roles", () => {
  it("STUDIO_ROLES are the 11 roles", () => {
    expect(STUDIO_ROLES).toEqual([
      "director",
      "archivist",
      "designer",
      "coder",
      "artist",
      "sound",
      "scribe",
      "inspector",
      "builder",
      "tester",
      "critic",
    ]);
    expect(StudioRole.safeParse("planner").success).toBe(false);
  });

  it("ROLE_WRITE_ROOTS is keyed by exactly STUDIO_ROLES with §2.1 values", () => {
    expect(Object.keys(ROLE_WRITE_ROOTS).sort()).toEqual([...STUDIO_ROLES].sort());
    expect(Object.hasOwn(ROLE_WRITE_ROOTS, "planner")).toBe(false);
    expect(ROLE_WRITE_ROOTS).toEqual({
      director: [],
      archivist: [],
      designer: ["design.md"],
      coder: ["src/**"],
      artist: ["assets/**", "src/assets/**"],
      sound: ["sounds/**", "src/audio/**"],
      scribe: ["src/text/**"],
      inspector: [],
      builder: ["src/**"],
      tester: [],
      critic: [],
    });
    for (const globs of Object.values(ROLE_WRITE_ROOTS)) {
      for (const g of globs) expect(PathGlob.safeParse(g).success, g).toBe(true);
    }
  });

  it("module owners are maker roles with write roots", () => {
    expect(MODULE_OWNERS).toEqual(["coder", "artist", "sound", "scribe"]);
    for (const o of MODULE_OWNERS) expect(ROLE_WRITE_ROOTS[o].length).toBeGreaterThan(0);
  });
});

describe("pins", () => {
  it("every engine has a pin; physics lists only known ids and include none", () => {
    expect(Object.keys(ENGINE_PINS).sort()).toEqual([...ENGINE_IDS].sort());
    for (const id of ENGINE_IDS) {
      const pin = ENGINE_PINS[id];
      expect(pin.physics).toContain("none");
      for (const p of pin.physics) expect(PHYSICS_IDS).toContain(p);
    }
    expect(ENGINE_PINS.phaser).toEqual({
      version: "4.2.1",
      physics: ["none", "arcade", "matter"],
      dims: "2d",
    });
    expect(ENGINE_PINS.three.version).toBe("0.187.0");
    expect(PHYSICS_PINS).toEqual({ rapier2d: "0.21.0", rapier3d: "0.21.0", planck: "1.5.1" });
  });
});

describe("controls", () => {
  it("KeyCode", () => {
    expect(KeyCode.safeParse("ArrowLeft").success).toBe(true);
    for (const bad of ["", "Arrow Left", "Key-A", "a".repeat(25)]) {
      expect(KeyCode.safeParse(bad).success, bad).toBe(false);
    }
  });

  it("ActionBinding needs at least one binding", () => {
    expect(ActionBinding.safeParse({ id: "jump", label: "Jump", keys: [] }).success).toBe(false);
    expect(
      ActionBinding.safeParse({ id: "aim", label: "Aim", keys: [], mouse: ["move"] }).success,
    ).toBe(true);
    expect(
      ActionBinding.safeParse({ id: "fire", label: "Fire", keys: [], gamepad: ["axis0+"] }).success,
    ).toBe(true);
    for (const gp of ["axis4+", "button123", "axis0", "button"]) {
      expect(
        ActionBinding.safeParse({ id: "x", label: "X", keys: [], gamepad: [gp] }).success,
        gp,
      ).toBe(false);
    }
    expect(ActionBinding.safeParse({ id: "Jump", label: "Jump", keys: ["Space"] }).success).toBe(
      false,
    );
    expect(ActionBinding.safeParse({ id: "jump", label: "", keys: ["Space"] }).success).toBe(false);
    expect(
      ActionBinding.safeParse({ id: "jump", label: "J", keys: ["A", "B", "C", "D", "E"] }).success,
    ).toBe(false);
  });

  const a = (id: string, keys: string[], extra: Record<string, unknown> = {}) => ({
    id,
    label: id,
    keys,
    ...extra,
  });

  it("ActionMap: unique ids, no key bound twice, 1..24 actions", () => {
    expect(ActionMap.safeParse({ actions: [a("a", ["KeyA"])], pointer: false }).success).toBe(true);
    expect(ActionMap.safeParse({ actions: [], pointer: false }).success).toBe(false);
    expect(
      ActionMap.safeParse({ actions: [a("a", ["KeyA"]), a("a", ["KeyB"])], pointer: false })
        .success,
    ).toBe(false);
    expect(
      ActionMap.safeParse({ actions: [a("a", ["KeyA"]), a("b", ["KeyA"])], pointer: false })
        .success,
    ).toBe(false);
    expect(
      ActionMap.safeParse({ actions: [a("a", ["KeyA", "KeyA"])], pointer: false }).success,
    ).toBe(false);
    expect(
      ActionMap.safeParse({ actions: [a("a", ["KeyA"]), a("b", ["keya"])], pointer: false })
        .success,
    ).toBe(false);
    expect(
      ActionMap.safeParse({
        actions: [a("a", [], { mouse: ["left"] }), a("b", [], { mouse: ["left"] })],
        pointer: true,
      }).success,
    ).toBe(false);
    expect(
      ActionMap.safeParse({
        actions: [a("a", [], { gamepad: ["button0"] }), a("b", [], { gamepad: ["button0"] })],
        pointer: false,
      }).success,
    ).toBe(false);
    const many = Array.from({ length: 25 }, (_, i) => a(`a${i}`, [`Key${i}`]));
    expect(ActionMap.safeParse({ actions: many, pointer: false }).success).toBe(false);
    expect(ActionMap.safeParse({ actions: many.slice(0, 24), pointer: false }).success).toBe(true);
  });
});

describe("CheckRef", () => {
  const ref = (module: string) => ({ module, export: "won", summary: "s" });
  it("accepts a .ts module under src/", () => {
    expect(CheckRef.safeParse(ref("src/game/checks.ts")).success).toBe(true);
    expect(CheckRef.safeParse(ref("src/cell/checks.ts")).success).toBe(true);
  });
  it("refuses modules outside src/, under ENGINE_OWNED, or not .ts", () => {
    for (const bad of [
      "src/ce/index.ts",
      "src/CE/checks.ts",
      "SRC/ce/x.ts",
      "lore/x.md",
      "assets/a.ts",
      "src",
      "game.json",
      "src/game/checks.js",
      "src/../x.ts",
    ]) {
      expect(CheckRef.safeParse(ref(bad)).success, bad).toBe(false);
    }
  });
  it("export must be an identifier", () => {
    expect(CheckRef.safeParse({ ...ref("src/a.ts"), export: "$won_1" }).success).toBe(true);
    for (const bad of ["1won", "won-x", "", "a".repeat(65)]) {
      expect(CheckRef.safeParse({ ...ref("src/a.ts"), export: bad }).success, bad).toBe(false);
    }
  });
});

describe("GameJson", () => {
  it("engineVersion must equal the pin", () => {
    expect(GameJson.safeParse({ ...clone(phaser), engineVersion: "4.2.0" }).success).toBe(false);
    expect(GameJson.safeParse({ ...clone(three), engineVersion: "4.2.1" }).success).toBe(false);
  });

  it("physics must be in the engine's list", () => {
    expect(GameJson.safeParse({ ...clone(phaser), physics: "rapier3d" }).success).toBe(false);
    expect(GameJson.safeParse({ ...clone(three), physics: "arcade" }).success).toBe(false);
    expect(GameJson.safeParse({ ...clone(phaser), physics: "none" }).success).toBe(true);
    expect(GameJson.safeParse({ ...clone(phaser), physics: "box2d" }).success).toBe(false);
  });

  it("template id must be the engine", () => {
    const g = clone(phaser);
    g.template = { id: "three", version: "1.0.0" };
    expect(GameJson.safeParse(g).success).toBe(false);
    g.template = { id: "phaser", version: "1.0" };
    expect(GameJson.safeParse(g).success).toBe(false);
  });

  it("rejects an uppercase gameId and unknown keys", () => {
    expect(GameJson.safeParse({ ...clone(phaser), gameId: "Sample-runner" }).success).toBe(false);
    expect(GameJson.safeParse({ ...clone(phaser), extra: true }).success).toBe(false);
  });

  it("viewport, testerApi, schema bounds", () => {
    expect(
      GameJson.safeParse({ ...clone(phaser), viewport: { width: 319, height: 540 } }).success,
    ).toBe(false);
    expect(
      GameJson.safeParse({ ...clone(phaser), viewport: { width: 960, height: 2161 } }).success,
    ).toBe(false);
    expect(GameJson.safeParse({ ...clone(phaser), testerApi: 2 }).success).toBe(false);
    expect(GameJson.safeParse({ ...clone(phaser), schema: 2 }).success).toBe(false);
    expect(GameJson.safeParse({ ...clone(phaser), briefVersion: 0 }).success).toBe(false);
  });

  it("sources: unique, bounded, sound none alone", () => {
    expect(GameJson.safeParse({ ...clone(phaser), art: { sources: [] } }).success).toBe(false);
    expect(
      GameJson.safeParse({ ...clone(phaser), art: { sources: ["code", "code"] } }).success,
    ).toBe(false);
    expect(
      GameJson.safeParse({ ...clone(phaser), sound: { sources: ["none", "procedural"] } }).success,
    ).toBe(false);
    expect(
      GameJson.safeParse({ ...clone(phaser), sound: { sources: ["procedural", "ai-audio"] } })
        .success,
    ).toBe(true);
  });

  it("lineage may not name the game itself; timestamps ordered", () => {
    expect(
      GameJson.safeParse({
        ...clone(three),
        lineage: { parent: "sample-orbit-2", root: "sample-orbit-2", generation: 1 },
      }).success,
    ).toBe(false);
    expect(
      GameJson.safeParse({ ...clone(phaser), updatedAt: "2026-12-06T09:00:00.000Z" }).success,
    ).toBe(false);
    expect(GameJson.safeParse({ ...clone(phaser), createdAt: "yesterday" }).success).toBe(false);
  });

  it("winCheck under ENGINE_OWNED is refused", () => {
    const g = clone(phaser);
    g.winCheck = { module: "src/ce/index.ts", export: "won", summary: "s" };
    expect(GameJson.safeParse(g).success).toBe(false);
  });
});

describe("ModuleEntry", () => {
  it("bounds", () => {
    expect(ModuleEntry.safeParse(CORE).success).toBe(true);
    expect(ModuleEntry.safeParse({ ...CORE, owner: "builder" }).success).toBe(false);
    expect(ModuleEntry.safeParse({ ...CORE, paths: [] }).success).toBe(false);
    expect(
      ModuleEntry.safeParse({
        ...CORE,
        paths: Array.from({ length: 9 }, (_, i) => `src/m${i}/**`),
      }).success,
    ).toBe(false);
    expect(ModuleEntry.safeParse({ ...CORE, paths: ["src/*.ts"] }).success).toBe(false);
    expect(ModuleEntry.safeParse({ ...CORE, id: "Core" }).success).toBe(false);
  });
});

describe("DesignMeta refines", () => {
  const ok = (v: unknown) => DesignMeta.safeParse(v).success;

  it("ids unique", () => {
    expect(ok(withModules([CORE, coder("game-core", ["src/hud/**"])]))).toBe(false);
  });

  it("module paths pairwise disjoint, including case variants and within one module", () => {
    expect(ok(withModules([CORE, coder("b", ["src/game/enemies/**"])]))).toBe(false);
    expect(ok(withModules([CORE, coder("b", ["src/Game/x.ts"])]))).toBe(false);
    expect(ok(withModules([CORE, coder("b", ["SRC/GAME/**"])]))).toBe(false);
    expect(ok(withModules([coder("a", ["src/game/**", "src/game/x.ts"])]))).toBe(false);
    expect(ok(withModules([CORE, coder("b", ["src/gamer/**"])]))).toBe(true);
  });

  it("each path inside ROLE_WRITE_ROOTS[owner]", () => {
    expect(ok(withModules([CORE, { ...coder("art", ["src/game2/**"]), owner: "scribe" }]))).toBe(
      false,
    );
    expect(ok(withModules([CORE, { ...coder("art", ["assets/x/**"]), owner: "artist" }]))).toBe(
      true,
    );
    expect(ok(withModules([CORE, { ...coder("t", ["sounds/a.wav"]), owner: "artist" }]))).toBe(
      false,
    );
    expect(ok(withModules([CORE, coder("d", ["design.md"])]))).toBe(false);
  });

  it("no module path overlaps READ_ONLY_FOR_BOTS (src/** and src/ce/** refused)", () => {
    expect(ok(withModules([coder("all", ["src/**"])]))).toBe(false);
    expect(ok(withModules([CORE, coder("b", ["src/ce/**"])]))).toBe(false);
    expect(ok(withModules([CORE, coder("b", ["src/CE/index.ts"])]))).toBe(false);
    expect(ok(withModules([CORE, { ...coder("u", ["assets/**"]), owner: "artist" }]))).toBe(false);
    expect(
      ok(withModules([CORE, { ...coder("u", ["assets/Uploads/a.png"]), owner: "artist" }])),
    ).toBe(false);
    expect(ok(withModules([CORE, { ...coder("u", ["sounds/**"]), owner: "sound" }]))).toBe(false);
  });

  it("dependsOn: known ids, acyclic, no self", () => {
    expect(ok(withModules([CORE, coder("b", ["src/b/**"], ["game-core"])]))).toBe(true);
    expect(ok(withModules([CORE, coder("b", ["src/b/**"], ["nope"])]))).toBe(false);
    expect(ok(withModules([coder("game-core", ["src/game/**"], ["game-core"])]))).toBe(false);
    expect(
      ok(
        withModules([
          coder("game-core", ["src/game/**"], ["c"]),
          coder("b", ["src/b/**"], ["game-core"]),
          coder("c", ["src/c/**"], ["b"]),
        ]),
      ),
    ).toBe(false);
    expect(ok(withModules([CORE, coder("b", ["src/b/**"], ["game-core", "game-core"])]))).toBe(
      false,
    );
  });

  it("winCheck (and loseCheck) covered by a coder module", () => {
    expect(ok(withModules([coder("game-core", ["src/game/checks.ts"])]))).toBe(true);
    expect(
      ok(
        withModules([
          coder("x", ["src/other/**"]),
          { ...coder("t", ["src/text/**"]), owner: "scribe" },
        ]),
      ),
    ).toBe(false);
    expect(
      ok(
        withModules(
          [coder("x", ["src/game/**"]), { ...coder("t", ["src/text/**"]), owner: "scribe" }],
          { winCheck: { module: "src/text/win.ts", export: "w", summary: "s" } },
        ),
      ),
    ).toBe(false);
    expect(
      ok(withModules([CORE], { loseCheck: { module: "src/lose.ts", export: "l", summary: "s" } })),
    ).toBe(false);
  });

  it("winCheck under ENGINE_OWNED is refused", () => {
    expect(
      ok(
        withModules([CORE], {
          winCheck: { module: "src/ce/win.ts", export: "w", summary: "s" },
        }),
      ),
    ).toBe(false);
  });

  it("40 modules ok, 41 refused", () => {
    const mods = (n: number) => [
      CORE,
      ...Array.from({ length: n - 1 }, (_, i) => coder(`m${i}`, [`src/m${i}/**`])),
    ];
    expect(ok(withModules(mods(40)))).toBe(true);
    expect(ok(withModules(mods(41)))).toBe(false);
  });

  it("physics, constants, levels, bounds", () => {
    expect(ok({ ...clone(design), physics: "box2d" })).toBe(false);
    // physics vs engine is NOT a DesignMeta refine (no engine field; B4 checks it)
    expect(ok({ ...clone(design), physics: "rapier3d" })).toBe(true);
    expect(ok({ ...clone(design), physicsConstants: { Gravity: 1 } })).toBe(false);
    expect(ok({ ...clone(design), physicsConstants: { gravity: "9" } })).toBe(false);
    expect(ok({ ...clone(design), physicsConstants: { gravity: Number.POSITIVE_INFINITY } })).toBe(
      false,
    );
    const consts = (n: number) =>
      Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, i]));
    expect(ok({ ...clone(design), physicsConstants: consts(24) })).toBe(true);
    expect(ok({ ...clone(design), physicsConstants: consts(25) })).toBe(false);
    expect(
      ok({
        ...clone(design),
        levels: [
          { id: "l1", summary: "a" },
          { id: "l1", summary: "b" },
        ],
      }),
    ).toBe(false);
    expect(
      ok({
        ...clone(design),
        levels: Array.from({ length: 31 }, (_, i) => ({ id: `l${i}`, summary: "a" })),
      }),
    ).toBe(false);
    expect(ok({ ...clone(design), testerNotes: "x".repeat(601) })).toBe(false);
    expect(ok({ ...clone(design), coreLoop: "" })).toBe(false);
    expect(ok({ ...clone(design), engine: "phaser" })).toBe(false);
  });
});

describe("Diagnostic", () => {
  const d = { source: "tsc", severity: "error", message: "m" };
  it("shape", () => {
    expect(Diagnostic.safeParse(d).success).toBe(true);
    expect(Diagnostic.safeParse({ ...d, file: "src/a.ts", line: 1, col: 1 }).success).toBe(true);
    expect(Diagnostic.safeParse({ ...d, file: "../a.ts" }).success).toBe(false);
    expect(Diagnostic.safeParse({ ...d, file: "src/a.ts", line: 0 }).success).toBe(false);
    expect(Diagnostic.safeParse({ ...d, line: 3 }).success).toBe(false);
    expect(Diagnostic.safeParse({ ...d, file: "src/a.ts", col: 3 }).success).toBe(false);
    expect(Diagnostic.safeParse({ ...d, message: "x".repeat(501) }).success).toBe(false);
    expect(Diagnostic.safeParse({ ...d, code: "x".repeat(25) }).success).toBe(false);
  });
  it("rule iff source lint", () => {
    expect(Diagnostic.safeParse({ ...d, rule: "no-eval" }).success).toBe(false);
    expect(Diagnostic.safeParse({ ...d, source: "lint" }).success).toBe(false);
    expect(Diagnostic.safeParse({ ...d, source: "lint", rule: "no-eval" }).success).toBe(true);
    expect(Diagnostic.safeParse({ ...d, source: "lint", rule: "no-fun" }).success).toBe(false);
  });
});

describe("BuildResult", () => {
  const ok = (v: unknown) => BuildResult.safeParse(v).success;
  const err = { source: "tsc", severity: "error", message: "boom" };
  it("ok iff zero errors", () => {
    expect(ok({ ...clone(build), counts: { errors: 1, warnings: 1 } })).toBe(false);
    expect(ok({ ...clone(build), ok: false })).toBe(false);
    const { dist: _d, ...failed } = clone(build);
    expect(
      ok({
        ...failed,
        ok: false,
        diagnostics: [...(build.diagnostics as unknown[]), err],
        counts: { errors: 1, warnings: 1 },
      }),
    ).toBe(true);
  });
  it("dist only on success", () => {
    expect(
      ok({
        ...clone(build),
        ok: false,
        diagnostics: [err],
        counts: { errors: 1, warnings: 0 },
      }),
    ).toBe(false);
  });
  it("counts agree with the list unless truncated", () => {
    expect(ok({ ...clone(build), counts: { errors: 0, warnings: 2 } })).toBe(false);
    expect(ok({ ...clone(build), counts: { errors: 0, warnings: 2 }, truncated: true })).toBe(true);
    expect(ok({ ...clone(build), counts: { errors: 0, warnings: 0 }, truncated: true })).toBe(
      false,
    );
  });
  it("bounds", () => {
    expect(ok({ ...clone(build), mode: "debug" })).toBe(false);
    expect(ok({ ...clone(build), key: "x" })).toBe(false);
    expect(ok({ ...clone(build), durationMs: -1 })).toBe(false);
    const many = Array.from({ length: 201 }, () => (build.diagnostics as unknown[])[0]);
    expect(ok({ ...clone(build), diagnostics: many, counts: { errors: 0, warnings: 201 } })).toBe(
      false,
    );
  });
});

describe("StringsReport", () => {
  const s = {
    id: "s-1",
    text: "Press space",
    path: "src/text/hints.ts",
    line: 3,
    col: 9,
    kind: "literal",
    context: "add.text",
  };
  const ok = (strings: unknown[], truncated = false) =>
    StringsReport.safeParse({ key: HASH, strings, truncated }).success;
  it("shape", () => {
    expect(ok([s])).toBe(true);
    expect(ok([])).toBe(true);
    expect(ok([{ ...s, id: "x-1" }])).toBe(false);
    expect(ok([{ ...s, kind: "template" }])).toBe(false);
    expect(ok([{ ...s, line: 0 }])).toBe(false);
    expect(ok([{ ...s, text: "" }])).toBe(false);
    expect(ok([{ ...s, context: "x".repeat(81) }])).toBe(false);
    expect(ok([{ ...s, path: "/abs.ts" }])).toBe(false);
    expect(ok([s, s])).toBe(false);
  });
});

describe("glob helpers stay reused", () => {
  it("READ_ONLY_FOR_BOTS overlaps src/**", () => {
    expect(READ_ONLY_FOR_BOTS.some((r) => globsOverlap(r, "src/**"))).toBe(true);
    expect(globCovers("src/**", "src/game/checks.ts")).toBe(true);
  });
});

describe("malformed input fails cleanly, never throws", () => {
  const bad = (schema: { safeParse: (v: unknown) => { success: boolean } }, v: unknown) => {
    let result: boolean | undefined;
    expect(() => {
      result = schema.safeParse(v).success;
    }).not.toThrow();
    expect(result).toBe(false);
  };

  it("bad paths inside refined objects", () => {
    bad(CheckRef, { module: "src/../x.ts", export: "w", summary: "s" });
    bad(CheckRef, { module: String.raw`src\game\x.ts`, export: "w", summary: "s" });
    bad(DesignMeta, withModules([coder("a", ["src/../**"])]));
    bad(DesignMeta, withModules([coder("a", ["src/*"])]));
    bad(
      DesignMeta,
      withModules([CORE], { winCheck: { module: "/x.ts", export: "w", summary: "s" } }),
    );
    bad(DesignMeta, withModules([{ ...CORE, owner: "builder" }]));
    bad(DesignMeta, withModules([{ ...CORE, dependsOn: "x" } as unknown as Mod]));
  });

  it("bad enums and types inside refined objects", () => {
    bad(GameJson, { ...clone(phaser), engine: "box2d" });
    bad(GameJson, { ...clone(phaser), engine: "constructor" });
    bad(GameJson, { ...clone(phaser), controls: null });
    bad(GameJson, { ...clone(phaser), lineage: { parent: 1 } });
    bad(GameJson, { ...clone(phaser), sound: { sources: "none" } });
    bad(DesignMeta, { ...clone(design), modules: null });
    bad(ActionMap, { actions: [{ id: "a", label: "a", keys: "KeyA" }], pointer: false });
    bad(BuildResult, { ...clone(build), counts: null });
    bad(BuildResult, { ...clone(build), diagnostics: [null] });
    bad(Diagnostic, { source: "lint", severity: "error", message: "m", file: "../x" });
    bad(GameJson, null);
    bad(DesignMeta, "design");
  });
});

describe("review fixes", () => {
  it("columns allow a whole one-line text file", () => {
    const d = {
      source: "esbuild",
      severity: "error",
      message: "m",
      file: "src/levels.json",
      line: 1,
    };
    expect(Diagnostic.safeParse({ ...d, col: 300_000 }).success).toBe(true);
    expect(Diagnostic.safeParse({ ...d, col: FILE_LIMITS.textBytes }).success).toBe(true);
    expect(Diagnostic.safeParse({ ...d, col: FILE_LIMITS.textBytes + 1 }).success).toBe(false);
    const s = { id: "s-1", text: "t", path: "src/min.ts", line: 1, kind: "literal" };
    const report = (col: number) =>
      StringsReport.safeParse({ key: HASH, strings: [{ ...s, col }], truncated: false }).success;
    expect(report(300_000)).toBe(true);
    expect(report(FILE_LIMITS.textBytes + 1)).toBe(false);
  });

  it("FileAuthor's order-id branch matches OrderId exactly", () => {
    const samples = [
      "o-1",
      "a",
      "0",
      "order-12",
      "a".repeat(64),
      "a".repeat(65),
      "",
      "-a",
      "A",
      "o_1",
      "o.1",
      "o 1",
      "o-1\n",
      "é",
      "o/1",
    ];
    for (const id of samples) {
      expect(FileAuthor.safeParse(id).success, id).toBe(OrderId.safeParse(id).success);
    }
  });
});

// ── A4: the internet sound source, provenance and credits ────────────────────────

describe("provenance and credits (A4)", () => {
  const credits = fixture("provenance.json") as { files: Record<string, unknown>[] };
  const [cc0, ccby] = credits.files as [Record<string, unknown>, Record<string, unknown>];
  const ok = (p: unknown) => contracts.AssetProvenance.safeParse(p).success;

  it("adds the internet sound source", () => {
    expect(contracts.SoundSource.options).toContain("internet");
    expect(contracts.ArtSource.options).not.toContain("internet");
  });

  it("the credits fixture parses: CC0, and a consented CC BY file with the Openverse notice", () => {
    expect(contracts.CreditsFile.parse(credits)).toEqual(credits);
    expect(ok(cc0)).toBe(true);
    expect(ok(ccby)).toBe(true);
  });

  it("refuses a CC BY file without the user's agreement to attribution terms", () => {
    const { attribution: _a, ...approval } = ccby.approval as Record<string, unknown>;
    expect(ok({ ...ccby, approval })).toBe(false);
    expect(ok({ ...cc0, licence: "CC-BY-3.0" })).toBe(false);
    expect(ok({ ...cc0, licence: "CC-BY-SA-4.0" })).toBe(false);
    expect(ok({ ...cc0, licence: "PDM-1.0" })).toBe(true);
  });

  it("refuses an online download without the catalogue+online permission", () => {
    const approval = { ...(ccby.approval as object), scope: "catalogue" };
    expect(ok({ ...ccby, approval })).toBe(false);
  });

  it("refuses http, credentials, scripts and over-long URLs", () => {
    for (const url of [
      "http://kenney.nl/x",
      "https://user:pw@kenney.nl/x",
      "javascript:alert(1)",
      "file:///C:/x.ogg",
      `https://kenney.nl/${"a".repeat(2000)}`,
      "",
    ]) {
      expect(ok({ ...cc0, sourceUrl: url }), url).toBe(false);
      expect(ok({ ...cc0, downloadUrl: url }), url).toBe(false);
    }
  });

  it("ties the file type to its root and extension, and refuses read-only paths", () => {
    expect(ok({ ...cc0, path: "assets/coin.ogg" })).toBe(false);
    expect(ok({ ...cc0, path: "sounds/coin.mp3" })).toBe(false);
    expect(ok({ ...cc0, path: "sounds/COIN.OGG" })).toBe(true);
    expect(ok({ ...cc0, path: "sounds/uploads/coin.ogg" })).toBe(false);
    expect(ok({ ...cc0, path: "src/audio/coin.ogg" })).toBe(false);
    expect(ok({ ...cc0, path: "assets/props/lamp.png", mime: "image/png" })).toBe(true);
    expect(ok({ ...cc0, path: "../coin.ogg" })).toBe(false);
  });

  it("is strict and bounded", () => {
    expect(ok({ ...cc0, extra: 1 })).toBe(false);
    expect(ok({ ...cc0, author: "" })).toBe(false);
    expect(ok({ ...cc0, sha256: "nope" })).toBe(false);
    expect(ok({ ...cc0, bytes: FILE_LIMITS.binaryBytes + 1 })).toBe(false);
    expect(ok({ ...cc0, retrievedAt: "yesterday" })).toBe(false);
    expect(ok({ ...cc0, approval: { ...(cc0.approval as object), by: "director" } })).toBe(false);
    expect(ok({ ...cc0, origin: { kind: "freesound", id: "1" } })).toBe(false);
  });

  it("keeps one record per file, folded", () => {
    const twice = { files: [cc0, { ...cc0, path: "sounds/Coin-Pickup.ogg" }] };
    expect(contracts.CreditsFile.safeParse(twice).success).toBe(false);
  });

  it("needs the Openverse notice when a file came through Openverse", () => {
    expect(contracts.CreditsFile.safeParse({ files: [ccby] }).success).toBe(false);
    expect(contracts.CreditsFile.safeParse({ files: [cc0] }).success).toBe(true);
    expect(contracts.CreditsFile.safeParse({ files: [] }).success).toBe(true);
  });

  it("never throws on hostile input", () => {
    for (const bad of [null, 1, "x", [], { files: null }, { files: [null, 1, {}] }]) {
      expect(() => contracts.CreditsFile.safeParse(bad)).not.toThrow();
      expect(() => contracts.AssetProvenance.safeParse(bad)).not.toThrow();
    }
  });

  it("makes the credits files read-only for bots, so no module can claim them", () => {
    for (const p of ["assets/CREDITS.json", "sounds/credits.json", "Sounds/CREDITS.JSON"]) {
      expect(
        READ_ONLY_FOR_BOTS.some((g) => globCovers(g, p)),
        p,
      ).toBe(true);
    }
    const sound = (paths: string[]) =>
      withModules([CORE, { id: "sfx", owner: "sound", paths, purpose: "x", dependsOn: [] }]);
    expect(DesignMeta.safeParse(sound(["sounds/sfx/**"])).success).toBe(true);
    expect(DesignMeta.safeParse(sound(["sounds/CREDITS.json"])).success).toBe(false);
  });
});
