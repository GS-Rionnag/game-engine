import { createHash } from "node:crypto";
import { type Diagnostic, FILE_RULES, foldKey } from "@ce/contracts";
import ts from "typescript";
import { diagnostic, projectFile } from "./diagnostics";
import { type FileMap, VIRTUAL } from "./file-map";
import type { KitSource } from "./kit";
import { TYPESCRIPT_VERSION } from "./toolchain";

/**
 * The type-check (Phase W+T §1.37, S2 §6, WO12.T10): a TypeScript **builder program** over an in-memory host, so a
 * re-check after an edit only re-checks what the edit affects. esbuild is transpile-only, so this runs beside it.
 *
 * Virtual layout (no disk access at all):
 * - project files at `/kit/<path>` (`.ts` and `.json`; other assets are typed by wildcard modules);
 * - kit types `types/<pkg>/…` at `/kit/node_modules/<pkg>/…`, which is safe because no project path can contain
 *   `node_modules` (`reserved-folder`); TypeScript's libs from the kit's `ts-lib/` at `/ts-lib/`;
 * - `ce:game` and `ce:checks` resolve to `/kit/.ce-game.ts` and `/kit/.ce-checks.ts` (the file map's own sources), so the win/lose check exports
 *   are type-checked against `(sim) => boolean`; their errors are reported against `game.json`.
 *
 * Diagnostics outside the project (kit d.ts, libs) keep the message and drop the location (N §8 N2).
 */

const ROOT = "/kit";
const LIB_DIR = "/ts-lib";
const CE_DIR = `${ROOT}/.ce`;
const GLOBALS = `${CE_DIR}/globals.d.ts`;
const VIRTUAL_FILES: Record<string, string> = {
  [VIRTUAL.game]: `${ROOT}/.ce-game.ts`,
  [VIRTUAL.checks]: `${ROOT}/.ce-checks.ts`,
};

const TEXT_ASSETS = new Set([".svg", ".glsl", ".wgsl"]);
const binaryExts = (): string[] =>
  [...new Set([...FILE_RULES.assets, ...FILE_RULES.sounds])].filter(
    (e) => e !== ".json" && !TEXT_ASSETS.has(e),
  );

/** Engine-written ambient declarations: the mode define and the asset loaders (binary → bytes, text → string). */
const GLOBALS_SOURCE = [
  // `var`, matching the kit runtime's own `declare global { var __CE_MODE__ }` (a `const` here clashes: TS2451).
  'declare var __CE_MODE__: "test" | "play" | "export";',
  ...binaryExts().map(
    (e) => `declare module "*${e}" {\n  const bytes: Uint8Array;\n  export default bytes;\n}`,
  ),
  ...[...TEXT_ASSETS].map(
    (e) => `declare module "*${e}" {\n  const text: string;\n  export default text;\n}`,
  ),
  "",
].join("\n");

const TYPECHECK_OPTIONS: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2023,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  lib: ["lib.es2023.d.ts", "lib.dom.d.ts"],
  types: [],
  strict: true,
  noUncheckedIndexedAccess: true,
  esModuleInterop: true,
  skipLibCheck: true,
  noEmit: true,
  resolveJsonModule: true,
  allowImportingTsExtensions: true,
  forceConsistentCasingInFileNames: true,
};

const utf8 = new TextDecoder();
const sha = (s: string): string => createHash("sha256").update(s).digest("hex");

type Entry = {
  key: string;
  builder: ts.SemanticDiagnosticsBuilderProgram | undefined;
  sources: Map<string, { text: string; sf: ts.SourceFile }>;
};

export interface Typechecker {
  check(map: FileMap, kit: KitSource): Promise<Diagnostic[]>;
}

/** Map a kit type key to its virtual file name, or null for an unknown key. */
function typeFileName(key: string): string | null {
  if (key.startsWith("types/")) return `${ROOT}/node_modules/${key.slice("types/".length)}`;
  if (key.startsWith("ts-lib/")) return `${LIB_DIR}/${key.slice("ts-lib/".length)}`;
  return null;
}

function toDiagnostic(d: ts.Diagnostic): Diagnostic | null {
  const severity =
    d.category === ts.DiagnosticCategory.Error
      ? "error"
      : d.category === ts.DiagnosticCategory.Warning
        ? "warning"
        : null;
  if (!severity) return null;
  const message = ts.flattenDiagnosticMessageText(d.messageText, "\n");
  const code = `TS${d.code}`;
  const name = d.file?.fileName;
  if (name === VIRTUAL_FILES[VIRTUAL.checks] || name === VIRTUAL_FILES[VIRTUAL.game]) {
    return diagnostic({
      source: "tsc",
      severity,
      code,
      file: "game.json",
      message: `game.json check: ${message}`,
    });
  }
  const rel = name?.startsWith(`${ROOT}/`) ? projectFile(name.slice(ROOT.length + 1)) : undefined;
  if (!rel || !d.file || d.start === undefined)
    return diagnostic({ source: "tsc", severity, code, message });
  const at = d.file.getLineAndCharacterOfPosition(d.start);
  return diagnostic({
    source: "tsc",
    severity,
    code,
    message,
    file: rel,
    line: at.line + 1,
    col: at.character + 1,
  });
}

/** A type-checker with an LRU of builder programs (two by default: an engine gate build and a bot's view). */
export function createTypechecker(o: { programs?: number } = {}): Typechecker {
  const limit = o.programs ?? 2;
  const lru: Entry[] = [];
  const kitIds = new WeakMap<KitSource, number>();
  let nextKit = 0;

  function entryFor(key: string): Entry {
    const i = lru.findIndex((e) => e.key === key);
    const e =
      i >= 0 ? (lru.splice(i, 1)[0] as Entry) : { key, builder: undefined, sources: new Map() };
    lru.unshift(e);
    lru.length = Math.min(lru.length, limit);
    return e;
  }

  return {
    async check(map, kit) {
      const pinned = kit.manifest.toolchain.typescript;
      if (ts.version !== TYPESCRIPT_VERSION || pinned !== ts.version) {
        return [
          diagnostic({
            source: "tsc",
            message: `TypeScript ${ts.version} is loaded; the kit pins ${pinned} and the engine ${TYPESCRIPT_VERSION}`,
          }),
        ];
      }
      const files = new Map<string, string>();
      for (const [k, text] of await kit.types()) {
        const name = typeFileName(k);
        if (name) files.set(name, text);
      }
      files.set(GLOBALS, GLOBALS_SOURCE);
      const roots: string[] = [GLOBALS];
      for (const [p, bytes] of map) {
        const virtual = VIRTUAL_FILES[p];
        if (virtual) {
          files.set(virtual, utf8.decode(bytes));
          roots.push(virtual);
          continue;
        }
        const k = foldKey(p);
        if (k.endsWith(".ts") || k.endsWith(".json")) {
          files.set(`${ROOT}/${p}`, utf8.decode(bytes));
          if (k.endsWith(".ts")) roots.push(`${ROOT}/${p}`);
        }
      }
      const dirs = new Set<string>();
      for (const f of files.keys()) {
        for (
          let d = f.slice(0, f.lastIndexOf("/"));
          d.length > 0;
          d = d.slice(0, d.lastIndexOf("/"))
        ) {
          dirs.add(d);
        }
      }

      if (!kitIds.has(kit)) kitIds.set(kit, nextKit++);
      const entry = entryFor(`kit-${kitIds.get(kit)}`);
      const host = compilerHost(files, dirs, entry);
      const builder = ts.createSemanticDiagnosticsBuilderProgram(
        roots,
        TYPECHECK_OPTIONS,
        host,
        entry.builder,
      );
      entry.builder = builder;
      for (const name of [...entry.sources.keys()])
        if (!files.has(name)) entry.sources.delete(name);

      const program = builder.getProgram();
      const raw = [
        ...program.getOptionsDiagnostics(),
        ...program.getGlobalDiagnostics(),
        ...program.getSyntacticDiagnostics(),
        ...builder.getSemanticDiagnostics(),
      ];
      return raw.map(toDiagnostic).filter((d): d is Diagnostic => d !== null);
    },
  };
}

function compilerHost(
  files: Map<string, string>,
  dirs: Set<string>,
  entry: Entry,
): ts.CompilerHost {
  const cache = ts.createModuleResolutionCache(ROOT, (f) => f, TYPECHECK_OPTIONS);
  const host: ts.CompilerHost = {
    getSourceFile(fileName, languageVersionOrOptions) {
      const text = files.get(fileName);
      if (text === undefined) return undefined;
      const hit = entry.sources.get(fileName);
      if (hit && hit.text === text) return hit.sf;
      const sf = ts.createSourceFile(fileName, text, languageVersionOrOptions);
      // A builder program compares file versions to decide what to re-check (what `tsc --watch` hosts set).
      (sf as ts.SourceFile & { version: string }).version = sha(text);
      entry.sources.set(fileName, { text, sf });
      return sf;
    },
    getDefaultLibFileName: (options) => `${LIB_DIR}/${ts.getDefaultLibFileName(options)}`,
    getDefaultLibLocation: () => LIB_DIR,
    writeFile: () => {},
    getCurrentDirectory: () => ROOT,
    getDirectories: () => [],
    getCanonicalFileName: (f) => f,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
    fileExists: (f) => files.has(f),
    readFile: (f) => files.get(f),
    directoryExists: (d) => dirs.has(d.replace(/\/$/, "")),
    realpath: (f) => f,
    createHash: sha,
    resolveModuleNameLiterals(literals, containingFile, _redirected, options) {
      return literals.map((lit) => {
        const virtual = VIRTUAL_FILES[lit.text];
        if (virtual) {
          return {
            resolvedModule: {
              resolvedFileName: virtual,
              extension: ts.Extension.Ts,
              isExternalLibraryImport: false,
            },
          };
        }
        return ts.resolveModuleName(lit.text, containingFile, options, host, cache);
      });
    },
  };
  return host;
}
