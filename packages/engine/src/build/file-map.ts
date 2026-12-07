import {
  type Diagnostic,
  FILE_LIMITS,
  foldedIndex,
  foldKey,
  GameJson,
  ProjectPath,
  refusePath,
  type Sha256,
} from "@ce/contracts";
import { CE_FILES, isCePath } from "@ce/game-kit";
import type { FileRecord } from "../burrow/types";
import { diagnostic } from "./diagnostics";
import type { KitSource } from "./kit";

/**
 * The build's input (Phase W+T §1.25, §1.26, §1.35 step 1, WO12.T7): an in-memory map from the project store, never a
 * working tree on disk. Only `src/`, `assets/`, `sounds/` and `game.json` enter it; `refusePath` runs on every key
 * (it refuses `node_modules` anywhere), and the store's limits are re-checked. Runtime code under `src/ce/**` comes
 * **from the kit, never from the store**; the one generated file, `src/ce/world-data.ts`, comes from the store only
 * when the engine wrote it. The three virtual modules are generated here, from the store's `game.json`.
 */

/** Project paths plus the virtual `ce:*` modules. */
export type FileMap = Map<string, Uint8Array>;

export const VIRTUAL = { entry: "ce:entry", game: "ce:game", checks: "ce:checks" } as const;
const MAIN_MODULE = "src/main.ts";

/** Roots that feed a build; `brief.md`, `design.md`, `lore/` and `dist/` never do. */
const BUILD_ROOTS: ReadonlySet<string> = new Set(["src", "assets", "sounds"]);
const TEXT_EXTS = [".ts", ".json", ".svg", ".glsl", ".wgsl"];

const isTextPath = (p: string): boolean => {
  const k = foldKey(p);
  return TEXT_EXTS.some((e) => k.endsWith(e));
};

const utf8 = new TextDecoder("utf-8", { fatal: true });
const encode = (s: string): Uint8Array => new TextEncoder().encode(s);

export interface FileMapInput {
  files: readonly FileRecord[];
  /** A verified blob read (the store's `get`). */
  read(h: Sha256): Promise<Uint8Array>;
  kit: KitSource;
}

export interface FileMapResult {
  map: FileMap;
  /** The store's `game.json`, when present and valid. */
  game: GameJson | null;
  diagnostics: Diagnostic[];
}

const mapError = (message: string, file?: string): Diagnostic =>
  diagnostic({ source: "map", message, file });

/** `ce:game`: what the runtime needs from game.json (controls, viewport, engine, physics). */
function gameModule(g: GameJson): string {
  const game = {
    engine: g.engine,
    physics: g.physics,
    viewport: g.viewport,
    controls: g.controls,
  };
  return `${GAME_PREFIX}${JSON.stringify(game)}${GAME_SUFFIX}`;
}

const GAME_PREFIX = "export const GAME = ";
const GAME_SUFFIX = " as const;\nexport default GAME;\n";

/** The action ids of the map's `ce:game` module (what `strings.extract` drops as ids); [] when absent. */
export function actionIdsOf(map: FileMap): string[] {
  const src = map.get(VIRTUAL.game);
  if (!src) return [];
  const text = utf8.decode(src);
  if (!text.startsWith(GAME_PREFIX) || !text.endsWith(GAME_SUFFIX)) return [];
  const game = JSON.parse(text.slice(GAME_PREFIX.length, -GAME_SUFFIX.length)) as {
    controls: GameJson["controls"];
  };
  return game.controls.actions.map((a) => a.id);
}

/**
 * `ce:checks`: the win (and lose) check named in game.json, typed `(sim) => boolean` so the type-check proves the
 * export exists and has that shape (esbuild drops the annotation).
 */
function checksModule(g: GameJson): string {
  const imp = (c: GameJson["winCheck"], local: string) =>
    `import { ${c.export} as ${local} } from ${JSON.stringify(`./${c.module}`)};\n`;
  return (
    imp(g.winCheck, "ceWin") +
    (g.loseCheck ? imp(g.loseCheck, "ceLose") : "") +
    "type Check = (sim: never) => boolean;\n" +
    "export const winCheck: Check = ceWin;\n" +
    `export const loseCheck: Check | undefined = ${g.loseCheck ? "ceLose" : "undefined"};\n`
  );
}

/**
 * `ce:entry`: ESM order registers with the bridge before any bot module runs, then the bot's `src/main.ts` defines the
 * game, then **the kit boots it**: the template's adapter (`src/ce/adapter.ts`, kit code) gets `ce:game` and
 * `ce:checks`, so a game always runs with game.json's controls and win/lose checks (bot code cannot reach the boot).
 */
const ENTRY = [
  `import ${JSON.stringify(`./${CE_FILES.register}`)};`,
  `import ${JSON.stringify(`./${MAIN_MODULE}`)};`,
  `import { GAME } from ${JSON.stringify(VIRTUAL.game)};`,
  `import { loseCheck, winCheck } from ${JSON.stringify(VIRTUAL.checks)};`,
  `import { start } from ${JSON.stringify(`./${CE_FILES.adapter}`)};`,
  "void start(GAME, { winCheck, loseCheck });",
  "",
].join("\n");

function parseGame(bytes: Uint8Array): { game: GameJson } | { problem: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(utf8.decode(bytes));
  } catch {
    return { problem: "game.json is not valid JSON" };
  }
  const r = GameJson.safeParse(raw);
  if (r.success) return { game: r.data };
  const issue = r.error.issues[0];
  const at = issue?.path.length ? ` at ${issue.path.join(".")}` : "";
  return { problem: `game.json is invalid${at}: ${issue?.message ?? "unknown problem"}` };
}

export async function buildFileMap(i: FileMapInput): Promise<FileMapResult> {
  const diagnostics: Diagnostic[] = [];
  const map: FileMap = new Map();
  const live = i.files.filter((f) => !f.deleted);
  const index = foldedIndex(live.map((f) => f.path));

  if (live.length > FILE_LIMITS.files) {
    diagnostics.push(
      mapError(`The project has ${live.length} files; the limit is ${FILE_LIMITS.files}`),
    );
  }
  const total = live.reduce((n, f) => n + f.bytes, 0);
  if (total > FILE_LIMITS.projectBytes) {
    diagnostics.push(
      mapError(`The project is ${total} bytes; the limit is ${FILE_LIMITS.projectBytes}`),
    );
  }

  let game: GameJson | null = null;
  let worldData: Uint8Array | null = null;
  const sorted = [...live].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  for (const f of sorted) {
    const key = foldKey(f.path);
    if (key === "game.json") {
      const parsed = parseGame(await i.read(f.hash));
      if ("game" in parsed) game = parsed.game;
      else diagnostics.push(mapError(parsed.problem, "game.json"));
      continue;
    }
    const shape = ProjectPath.safeParse(f.path);
    if (!shape.success) {
      // Never a build input, wherever it claims to live: the store should not hold it at all.
      diagnostics.push(mapError(`${JSON.stringify(f.path)}: ${shape.error.issues[0]?.message}`));
      continue;
    }
    if (!BUILD_ROOTS.has(key.split("/")[0] ?? "")) continue;
    if (isCePath(f.path)) {
      // The kit supplies src/ce/**; only the engine-written world module is taken from the store.
      if (key === CE_FILES.worldData && f.by === "engine") worldData = await i.read(f.hash);
      continue;
    }
    const refusal = refusePath(f.path, index);
    if (refusal) {
      diagnostics.push(mapError(refusal.message, f.path));
      continue;
    }
    const text = isTextPath(f.path);
    const cap = text ? FILE_LIMITS.textBytes : FILE_LIMITS.binaryBytes;
    if (f.bytes > cap) {
      diagnostics.push(mapError(`${f.path} is ${f.bytes} bytes; the limit is ${cap}`, f.path));
      continue;
    }
    const bytes = await i.read(f.hash);
    if (text) {
      try {
        utf8.decode(bytes);
      } catch {
        diagnostics.push(mapError(`${f.path} is not valid UTF-8 text`, f.path));
        continue;
      }
    }
    map.set(f.path, bytes);
  }

  if (!game) {
    if (!live.some((f) => foldKey(f.path) === "game.json")) {
      diagnostics.push(
        mapError("game.json is missing; the engine writes it from the approved brief"),
      );
    }
    return { map, game: null, diagnostics };
  }

  const kitVersion = i.kit.manifest.templateVersion;
  if (game.template.version !== kitVersion) {
    diagnostics.push(
      mapError(
        `This game was made with kit ${game.template.version}; this app ships kit ${kitVersion}. Remix it to rebuild.`,
        "game.json",
      ),
    );
  }
  for (const [p, b] of i.kit.ceFiles(game.engine)) map.set(p, b);
  if (worldData) map.set(CE_FILES.worldData, worldData);
  else {
    diagnostics.push(
      mapError(
        `${CE_FILES.worldData} is missing; the engine writes it when the brief is approved`,
        CE_FILES.worldData,
      ),
    );
  }
  if (!map.has(CE_FILES.register))
    diagnostics.push(mapError(`The kit has no ${CE_FILES.register}`));
  if (!map.has(MAIN_MODULE)) {
    diagnostics.push(mapError(`${MAIN_MODULE} is missing; every game starts there`));
  }
  for (const c of [game.winCheck, game.loseCheck]) {
    if (c && !map.has(c.module)) {
      diagnostics.push(
        mapError(
          `game.json names the check ${c.module}#${c.export}, but ${c.module} does not exist`,
          "game.json",
        ),
      );
    }
  }

  map.set(VIRTUAL.entry, encode(ENTRY));
  map.set(VIRTUAL.game, encode(gameModule(game)));
  map.set(VIRTUAL.checks, encode(checksModule(game)));
  return { map, game, diagnostics };
}
