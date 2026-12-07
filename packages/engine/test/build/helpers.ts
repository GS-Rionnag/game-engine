import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { GameJson, Sha256 } from "@ce/contracts";
import type { KitManifest } from "@ce/game-kit";
import { buildFileMap, type FileMapResult } from "../../src/build/file-map";
import { type KitSource, loadKit } from "../../src/build/kit";
import type { FileRecord } from "../../src/burrow/types";

/** The synthetic fixture kit (Phase W+T §1.23): a fake phaser IIFE, a fake planck, a bridge, tiny types and libs. */
export const FIXTURE_KIT_DIR = join(import.meta.dirname, "..", "fixtures", "game-kit");

export function fixtureManifest(): KitManifest {
  return JSON.parse(readFileSync(join(FIXTURE_KIT_DIR, "manifest.json"), "utf8")) as KitManifest;
}

let kit: Promise<KitSource> | undefined;
export function fixtureKit(): Promise<KitSource> {
  kit ??= loadKit(FIXTURE_KIT_DIR, fixtureManifest());
  return kit;
}

export const sha = (b: Uint8Array | string): Sha256 => createHash("sha256").update(b).digest("hex");
export const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
export const dec = (b: Uint8Array): string => new TextDecoder().decode(b);

export function game(over: Partial<GameJson> = {}): GameJson {
  const engine = over.engine ?? "canvas";
  const version = { phaser: "4.2.1", pixi: "8.23.0", three: "0.187.0", canvas: "template-1" };
  return {
    schema: 1,
    gameId: "box-goal-20261206-abc123",
    worldId: "synthetic",
    title: "Box Goal",
    engine,
    engineVersion: version[engine],
    physics: "none",
    template: { id: engine, version: "0.1.0" },
    viewport: { width: 640, height: 360 },
    controls: {
      actions: [{ id: "move-right", label: "Move right", keys: ["ArrowRight"] }],
      pointer: false,
    },
    testerApi: 1,
    winCheck: { module: "src/game/rules.ts", export: "won", summary: "The box reaches the goal" },
    art: { sources: ["code"] },
    sound: { sources: ["procedural"] },
    briefVersion: 1,
    createdAt: "2026-12-06T00:00:00.000Z",
    updatedAt: "2026-12-06T00:00:00.000Z",
    ...over,
  };
}

const WORLD_DATA = "export const WORLD = { entities: {}, relations: [] } as const;\n";
const RULES = "export function won(sim: { x: number }): boolean {\n  return sim.x >= 10;\n}\n";
const MAIN = [
  'import { defineGame } from "./ce/index";',
  "",
  "defineGame({",
  "  init: () => ({ x: 0 }),",
  "  update(s: { x: number }) {",
  "    s.x += 1;",
  "  },",
  "});",
  "",
].join("\n");

/** An in-memory project: records plus a blob reader. Text values are UTF-8 encoded. */
export function project(
  files: Record<string, string | Uint8Array>,
  opts: { game?: GameJson | null; by?: Record<string, string> } = {},
): { files: FileRecord[]; read(h: Sha256): Promise<Uint8Array> } {
  const blobs = new Map<string, Uint8Array>();
  const all: Record<string, string | Uint8Array> = {
    "src/ce/world-data.ts": WORLD_DATA,
    "src/game/rules.ts": RULES,
    "src/main.ts": MAIN,
    ...files,
  };
  const g = opts.game === undefined ? game() : opts.game;
  if (g) all["game.json"] = JSON.stringify(g);
  const records: FileRecord[] = Object.entries(all).map(([path, v]) => {
    const b = typeof v === "string" ? enc(v) : v;
    const hash = sha(b);
    blobs.set(hash, b);
    const by =
      opts.by?.[path] ??
      (path === "game.json" || path.startsWith("src/ce/") ? "engine" : "coder-1");
    return { path, hash, bytes: b.length, version: 1, by };
  });
  return {
    files: records,
    read: async (h) => {
      const b = blobs.get(h);
      if (!b) throw new Error(`no blob ${h}`);
      return b;
    },
  };
}

/** `buildFileMap` over `project(files)` with the fixture kit. */
export async function mapOf(
  files: Record<string, string | Uint8Array>,
  opts: Parameters<typeof project>[1] & { kit?: KitSource } = {},
): Promise<FileMapResult> {
  const p = project(files, opts);
  return buildFileMap({ ...p, kit: opts.kit ?? (await fixtureKit()) });
}

const REPO = join(import.meta.dirname, "..", "..", "..", "..");

/** Every file under `dir` (recursively) whose name matches `keep`, as paths relative to `dir`. */
function filesUnder(dir: string, keep: RegExp): string[] {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((e) => e.isFile() && keep.test(e.name))
    .map((e) =>
      join(e.parentPath, e.name)
        .slice(dir.length + 1)
        .replaceAll("\\", "/"),
    );
}

/** The runtime's default world module: the shape the engine generates (`renderWorldModule`, T6c). */
export const REAL_WORLD_DATA = readFileSync(
  join(REPO, "packages", "game-kit", "src", "runtime", "world-data.ts"),
  "utf8",
);

let real: Promise<KitSource> | undefined;
/**
 * The fixture kit with the REAL game-kit runtime as `src/ce/**` (a stub adapter: no engine adapters on master yet)
 * and real type data: TypeScript's libs, `@ce/contracts` sources and zod's d.ts (what the runtime's type imports need).
 */
export function realRuntimeKit(): Promise<KitSource> {
  real ??= (async () => {
    const base = await fixtureKit();
    const runtimeDir = join(REPO, "packages", "game-kit", "src", "runtime");
    const ce = new Map<string, Uint8Array>();
    for (const f of filesUnder(runtimeDir, /\.ts$/))
      ce.set(`src/ce/${f}`, readFileSync(join(runtimeDir, f)));
    ce.delete("src/ce/world-data.ts");
    ce.set(
      "src/ce/adapter.ts",
      enc("export const adapter = {};\nexport function start(_g: unknown, _c: unknown): void {}\n"),
    );
    const types = new Map<string, string>();
    const libDir = dirname(createRequire(import.meta.url).resolve("typescript/lib/lib.d.ts"));
    for (const f of filesUnder(libDir, /^lib\..*\.d\.ts$/)) {
      if (!f.includes("/")) types.set(`ts-lib/${f}`, readFileSync(join(libDir, f), "utf8"));
    }
    const mount = (pkg: string, dir: string, keep: RegExp) => {
      for (const f of filesUnder(dir, keep))
        types.set(`types/${pkg}/${f}`, readFileSync(join(dir, f), "utf8"));
    };
    mount("@ce/contracts", join(REPO, "packages", "contracts"), /^(package\.json|.*\.ts)$/);
    mount("zod", join(REPO, "node_modules", "zod"), /^(package\.json|.*\.d\.c?ts)$/);
    for (const k of [...types.keys()])
      if (k.includes("/test/") || k.includes("/node_modules/")) types.delete(k);
    return { ...base, ceFiles: () => new Map(ce), types: async () => types };
  })();
  return real;
}

/** The root install's esbuild binary for this host (byte-identical to the shipped one, S2 §8). */
export function devEsbuildBinary(): string {
  const req = createRequire(import.meta.url);
  const pkg = dirname(req.resolve(`@esbuild/${process.platform}-${process.arch}/package.json`));
  return process.platform === "win32" ? join(pkg, "esbuild.exe") : join(pkg, "bin", "esbuild");
}

const KIT_PKG = join(REPO, "packages", "game-kit");

let canvas: Promise<KitSource> | undefined;
/**
 * The real Canvas kit sources (what `kit:build` copies): the runtime as `src/ce/**`, `adapters/canvas.ts` as
 * `src/ce/adapter.ts` and `templates/{shared,canvas}/**` as the starter, over `realRuntimeKit`'s type data.
 */
export function canvasKit(): Promise<KitSource> {
  canvas ??= (async () => {
    const base = await realRuntimeKit();
    const ce = base.ceFiles("canvas");
    ce.set("src/ce/adapter.ts", readFileSync(join(KIT_PKG, "adapters", "canvas.ts")));
    const templates = new Map<string, Uint8Array>();
    for (const dir of ["shared", "canvas"]) {
      const root = join(KIT_PKG, "templates", dir);
      for (const f of filesUnder(root, /\.ts$/)) templates.set(f, readFileSync(join(root, f)));
    }
    return { ...base, ceFiles: () => new Map(ce), templateFiles: () => new Map(templates) };
  })();
  return canvas;
}

/** The starter template's controls (the shared sim reads left/right/up/down). */
export const STARTER_CONTROLS: GameJson["controls"] = {
  pointer: false,
  actions: ["left", "right", "up", "down"].map((id) => ({
    id,
    label: id[0]?.toUpperCase() + id.slice(1),
    keys: [`Arrow${id[0]?.toUpperCase()}${id.slice(1)}`],
  })),
};

/** A new Canvas game as seeding leaves it: the starter template, the engine's src/ce/** and world module, game.json. */
export async function starterFiles(
  extra: Record<string, string | Uint8Array> = {},
): Promise<Record<string, string | Uint8Array>> {
  const kit = await canvasKit();
  const files: Record<string, string | Uint8Array> = {};
  for (const [p, b] of kit.templateFiles("canvas")) files[p] = b;
  for (const [p, b] of kit.ceFiles("canvas")) files[p] = b;
  files["src/ce/world-data.ts"] = REAL_WORLD_DATA;
  return { ...files, ...extra };
}
