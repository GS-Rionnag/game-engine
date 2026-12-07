import { posix } from "node:path";
import { type Diagnostic, type EngineId, FILE_RULES, foldKey } from "@ce/contracts";
import { allowedSpecifiers, CE_FILES, isCePath, resolveSpecifier } from "@ce/game-kit";
import type { Loader, Message, Plugin } from "esbuild";
import { diagnostic } from "./diagnostics";
import { type FileMap, VIRTUAL } from "./file-map";

/**
 * The import guard (S2 §3, Phase W+T §1.36, WO12.T8): an esbuild plugin that answers **every** resolve and load from
 * the in-memory file map, so esbuild never touches the disk.
 *
 * - Relative imports stay inside the project and resolve to `x`, `x.ts` or `x/index.ts` in the map. Assets resolve
 *   only under `assets/` and `sounds/` with a `FILE_RULES` extension (binary → `Uint8Array`; `.svg`, `.glsl`, `.wgsl`
 *   → text; `.json` → JSON).
 * - Bare specifiers resolve only from the engine's kit-spec allowlist and become `globalThis.__CE_KIT__[spec]`; a
 *   refusal lists what is available.
 * - `node:`, URLs (`http(s):`, `file:`, `data:` …), absolute, `\`, drive and UNC specifiers are refused. esbuild puts
 *   the import's file, line and column on the refusal; a location outside the project is dropped by the mapper.
 * - `ce:*` virtual modules resolve only for the entry and the kit's own `src/ce/**` code. Bot code may reach
 *   `src/ce/**` only through its public `src/ce/index.ts` (any import kind, dynamic `import()` included), and may not
 *   use `require()` at all: the other kit modules hold the single-use bridge link a forged proof would need.
 *
 * The guard covers the module graph only. `fetch`, `eval`, `Worker` and URL strings are the lint's job (feedback),
 * and the frame CSP is the security boundary.
 */

const GUARD_PLUGIN = "ce-guard";
const NS_PROJECT = "ce-proj";
const NS_VIRTUAL = "ce-virtual";
const NS_KIT = "ce-kit";

/** What the guard saw, for the bundle step: kit specifiers in use (→ optional kit files) and bundled asset bytes. */
export interface GuardState {
  kitSpecifiers: Set<string>;
  assetBytes: number;
}

export const newGuardState = (): GuardState => ({ kitSpecifiers: new Set(), assetBytes: 0 });

const VIRTUAL_IDS: ReadonlySet<string> = new Set(Object.values(VIRTUAL));
const ASSET_ROOTS = ["assets", "sounds"] as const;
const TEXT_LOADER: Record<string, Loader> = {
  ".ts": "ts",
  ".json": "json",
  ".svg": "text",
  ".glsl": "text",
  ".wgsl": "text",
};

const extOf = (p: string): string => {
  const base = p.slice(p.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  return dot > 0 ? foldKey(base.slice(dot)) : "";
};

const loaderFor = (p: string): Loader => TEXT_LOADER[extOf(p)] ?? "binary";
const isAsset = (p: string): boolean => ASSET_ROOTS.some((r) => foldKey(p).startsWith(`${r}/`));

/** Why `spec` may never be imported, before any lookup; null when it is a candidate. */
function refuseSpecifier(spec: string): string | null {
  if (spec.includes("\\")) return `Import "${spec}" uses "\\"; use "/" between folders`;
  if (spec.startsWith("//"))
    return `Import "${spec}" is a network path; games may not load files from outside`;
  if (/^[A-Za-z]:/.test(spec))
    return `Import "${spec}" is an absolute path; import project files relatively`;
  if (spec.startsWith("/"))
    return `Import "${spec}" is an absolute path; import project files relatively`;
  if (/^node:/i.test(spec)) return `Import "${spec}": Node modules are not available in games`;
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(spec) && !VIRTUAL_IDS.has(spec)) {
    return `Import "${spec}" is a URL; games may not load code or files from outside the project`;
  }
  return null;
}

const isRelative = (s: string): boolean =>
  s === "." || s === ".." || s.startsWith("./") || s.startsWith("../");

/** The map key a relative import names, or a refusal message. */
function resolveRelative(
  map: FileMap,
  fromDir: string,
  spec: string,
): { path: string } | { error: string } {
  const joined = posix.normalize(posix.join(fromDir, spec));
  if (joined === ".." || joined.startsWith("../") || posix.isAbsolute(joined)) {
    return { error: `Import "${spec}" escapes the project folder` };
  }
  const base = joined.replace(/\/$/, "");
  const found = [base, `${base}.ts`, `${base}/index.ts`].find((c) => map.has(c));
  if (found) {
    if (isAsset(found)) {
      const root = foldKey(found).split("/")[0] as (typeof ASSET_ROOTS)[number];
      const allowed: readonly string[] = FILE_RULES[root];
      if (!allowed.includes(extOf(found))) {
        return { error: `Import "${spec}": ${root}/ files must end in ${allowed.join(", ")}` };
      }
    }
    return { path: found };
  }
  const folded = new Map([...map.keys()].map((k) => [foldKey(k), k]));
  for (const c of [base, `${base}.ts`, `${base}/index.ts`]) {
    const near = folded.get(foldKey(c));
    if (near) return { error: `Import "${spec}" matches "${near}" only in letter case` };
  }
  if (isAsset(base)) return { error: `Import "${spec}": the asset ${base} does not exist` };
  return { error: `Cannot find "${spec}" (looked for ${base}, ${base}.ts, ${base}/index.ts)` };
}

export function guardPlugin(map: FileMap, engine: EngineId, state: GuardState): Plugin {
  const allowed = allowedSpecifiers(engine);
  return {
    name: GUARD_PLUGIN,
    setup(b) {
      b.onResolve({ filter: /.*/ }, (args) => {
        const spec = args.path;
        if (args.kind === "entry-point") {
          return spec === VIRTUAL.entry
            ? { path: spec, namespace: NS_VIRTUAL }
            : { errors: [{ text: `Unexpected entry point "${spec}"` }] };
        }
        const fromVirtual = args.namespace === NS_VIRTUAL;
        const fromKit = args.namespace === NS_PROJECT && isCePath(args.importer);
        if (VIRTUAL_IDS.has(spec)) {
          if (fromVirtual || fromKit) return { path: spec, namespace: NS_VIRTUAL };
          return { errors: [{ text: `Import "${spec}" is internal to the engine kit` }] };
        }
        const fromBot = args.namespace === NS_PROJECT && !fromKit;
        if (fromBot && (args.kind === "require-call" || args.kind === "require-resolve")) {
          return { errors: [{ text: `require("${spec}") is not available in games; use import` }] };
        }
        const refused = refuseSpecifier(spec);
        if (refused) return { errors: [{ text: refused }] };
        if (isRelative(spec)) {
          const fromDir = fromVirtual ? "." : posix.dirname(args.importer);
          const r = resolveRelative(map, fromDir, spec);
          if (!("path" in r)) return { errors: [{ text: r.error }] };
          // Bot code reaches the kit only through its public index: the rest of src/ce/** holds the bridge link.
          if (fromBot && isCePath(r.path) && r.path !== CE_FILES.index) {
            return {
              errors: [
                {
                  text: `Import "${spec}" reaches ${r.path}, which is internal to the engine kit; import "src/ce" instead`,
                },
              ],
            };
          }
          return { path: r.path, namespace: NS_PROJECT };
        }
        const kitSpec = resolveSpecifier(spec);
        if (allowed.includes(kitSpec)) {
          state.kitSpecifiers.add(kitSpec);
          return { path: kitSpec, namespace: NS_KIT };
        }
        const list = allowed.length > 0 ? allowed.join(", ") : "nothing";
        return {
          errors: [{ text: `"${spec}" is not in the ${engine} engine kit. Available: ${list}` }],
        };
      });

      b.onLoad({ filter: /.*/, namespace: NS_PROJECT }, (args) => {
        const contents = map.get(args.path);
        if (!contents) return { errors: [{ text: `${args.path} is not in the project` }] };
        if (isAsset(args.path)) state.assetBytes += contents.length;
        return { contents, loader: loaderFor(args.path) };
      });
      b.onLoad({ filter: /.*/, namespace: NS_VIRTUAL }, (args) => {
        const contents = map.get(args.path);
        if (!contents) return { errors: [{ text: `${args.path} is missing` }] };
        return { contents, loader: "ts" };
      });
      b.onLoad({ filter: /.*/, namespace: NS_KIT }, (args) => ({
        contents: `module.exports = globalThis.__CE_KIT__[${JSON.stringify(args.path)}];\n`,
        loader: "js",
      }));
    },
  };
}

/** An esbuild message as a contract diagnostic: `guard` for this plugin's refusals, `esbuild` otherwise. */
export function esbuildDiagnostic(m: Message, severity: "error" | "warning"): Diagnostic {
  const loc = m.location;
  const file = loc?.file.startsWith(`${NS_PROJECT}:`)
    ? loc.file.slice(NS_PROJECT.length + 1)
    : undefined;
  return diagnostic({
    source: m.pluginName === GUARD_PLUGIN ? "guard" : "esbuild",
    severity,
    message: m.text,
    file,
    line: loc?.line,
    col: loc ? loc.column + 1 : undefined,
  });
}
