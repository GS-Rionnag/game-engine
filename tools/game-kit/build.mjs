#!/usr/bin/env node
// `npm run kit:build` (Phase W+T §1.23, WO12.T22): builds the game kit into apps/desktop/build-assets/game-kit/.
//
//   node tools/game-kit/build.mjs            build, then require the output to equal kit-pins.json's manifest
//   node tools/game-kit/build.mjs --update   build and rewrite kit-pins.json's manifest (review the diff!)
//
// Inputs: the engines installed in tools/game-kit/node_modules (its own lockfile; never a repo workspace), the
// game-kit runtime, adapters and templates from packages/game-kit, and the `@ce/contracts` sources + zod's d.ts from
// the repo install. Every version is asserted against kit-pins.json, contracts' ENGINE_PINS/PHYSICS_PINS and the
// engine's toolchain before anything is built, and this host's esbuild binary against its pinned sha256.
//
// Output (LF text everywhere, so hashes don't depend on git's autocrlf):
// - one classic IIFE per kit-spec file (S1/S2 §2): each defines `globalThis.__CE_KIT__[<specifier>]` (frozen,
//   non-writable) for every specifier it owns; Pixi's `unsafe-eval` shim is imported first; `import.meta.url` is
//   defined (Three needs an absolute base); `three-addons.js` takes `three` from the kit, so there is one THREE;
// - `ce-bridge.js`: the prebuilt tester bridge (test builds only);
// - `ce/` (the runtime minus the bridge-only files), `adapters/`, `templates/`: sources copied for the build's file
//   map and for seeding;
// - `types/` + `ts-lib/`: the d.ts closure of a fixture importing EVERY allowlisted specifier plus `@ce/contracts`,
//   computed by TypeScript's own resolution, with each package's package.json;
// - `manifest.json`: sha256 per file, versions, toolchain. The build fails unless it equals the committed manifest.
//
// `--flavor canvas` (or CE_KIT_FLAVOR=canvas; Phase R F39) builds the CANVAS-ONLY kit: the real runtime, bridge,
// templates/shared + templates/canvas and the canvas adapter, with no engine packages (no phaser, pixi, three, rapier,
// planck). It needs no `kit:install`: it runs on the repo's own install (root esbuild and typescript, the same pinned
// versions) and writes apps/desktop/build-assets/canvas/game-kit/. Its committed manifest is `canvasManifest` in
// kit-pins.json (`--update` rewrites it). `npm run e2e` packages it so a studio spec can build a real game; Forge's
// `preMake` refuses it, as it refuses the fixture kit.
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { publishDir } from "./publish-dir.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const KIT_PKG = join(REPO, "packages", "game-kit");
const PINS_FILE = join(HERE, "kit-pins.json");
const TEMPLATE_VERSION = "0.1.0";

const flagValue = (name) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const FLAVOR = flagValue("--flavor") ?? process.env.CE_KIT_FLAVOR ?? "real";
if (FLAVOR !== "real" && FLAVOR !== "canvas") {
  console.error(`kit:build: unknown flavour ${FLAVOR} (real or canvas)`);
  process.exit(1);
}
const CANVAS = FLAVOR === "canvas";
const OUT = CANVAS
  ? join(REPO, "apps", "desktop", "build-assets", "canvas", "game-kit")
  : join(REPO, "apps", "desktop", "build-assets", "game-kit");
/** The canvas flavour builds from the repo's install; the real one from tools/game-kit's own. */
const req = createRequire(join(CANVAS ? REPO : HERE, "package.json"));

const J = JSON.stringify;
const sha256 = (b) => createHash("sha256").update(b).digest("hex");
const lf = (s) => s.replace(/\r\n?/g, "\n");
const posix = (p) => p.split("\\").join("/");
const fail = (msg) => {
  console.error(`kit:build: ${msg}`);
  process.exit(1);
};

/** Keys sorted at every level: the manifest's one byte form. */
function stable(v) {
  if (Array.isArray(v)) return v.map(stable);
  if (v && typeof v === "object") {
    return Object.fromEntries(
      Object.keys(v)
        .sort()
        .map((k) => [k, stable(v[k])]),
    );
  }
  return v;
}
const jsonText = (v) => `${JSON.stringify(stable(v), null, 2)}\n`;

function readJson(p) {
  return JSON.parse(readFileSync(p, "utf8"));
}

/** Every file under `dir` (recursively), as `/`-separated paths relative to it, sorted. */
function walk(dir, keep = () => true) {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((e) => e.isFile())
    .map((e) => posix(relative(dir, join(e.parentPath, e.name))))
    .filter(keep)
    .sort();
}

// ── pins ─────────────────────────────────────────────────────────────────────────────────────────────────────────

if (!CANVAS && !existsSync(join(HERE, "node_modules", "esbuild"))) {
  fail("tools/game-kit has no install. Run: npm ci --prefix tools/game-kit --ignore-scripts");
}
const esbuild = req("esbuild");
const ts = req("typescript");

/** The repo's TypeScript constants (kit-spec, contracts pins, engine toolchain), bundled once and imported. */
async function repoConstants() {
  const at = (...p) => J(posix(join(REPO, ...p)));
  const r = await esbuild.build({
    stdin: {
      contents: [
        `export * from ${at("packages", "game-kit", "src", "kit-spec.ts")};`,
        `export { ENGINE_PINS, PHYSICS_PINS } from ${at("packages", "contracts", "src", "project.ts")};`,
        `export { BROWSER_TARGET, ESBUILD_VERSION, GAME_BASE_URL, LINT_VERSION, TYPESCRIPT_VERSION } from ${at("packages", "engine", "src", "build", "toolchain.ts")};`,
      ].join("\n"),
      resolveDir: REPO,
      loader: "ts",
    },
    bundle: true,
    format: "esm",
    platform: "node",
    write: false,
    logLevel: "silent",
    tsconfigRaw: "{}",
  });
  const code = Buffer.from(r.outputFiles[0].contents).toString("base64");
  return import(`data:text/javascript;base64,${code}`);
}

const C = await repoConstants();
const update = process.argv.includes("--update");
const pins = readJson(PINS_FILE);

/** What kit-pins.json must pin, from the repo's own constants (`@types/three` must track three's release). */
function expectedPackages() {
  const typesThree = pins.packages?.["@types/three"];
  if (
    typeof typesThree !== "string" ||
    !typesThree.startsWith(`${C.ENGINE_PINS.three.version.replace(/\.\d+$/, "")}.`)
  ) {
    fail(`@types/three ${typesThree} does not match three ${C.ENGINE_PINS.three.version}`);
  }
  return {
    "@dimforge/rapier2d-compat": C.PHYSICS_PINS.rapier2d,
    "@dimforge/rapier3d-compat": C.PHYSICS_PINS.rapier3d,
    "@types/three": typesThree,
    esbuild: C.ESBUILD_VERSION,
    phaser: C.ENGINE_PINS.phaser.version,
    "pixi.js": C.ENGINE_PINS.pixi.version,
    planck: C.PHYSICS_PINS.planck,
    three: C.ENGINE_PINS.three.version,
    typescript: C.TYPESCRIPT_VERSION,
  };
}

/** Canvas flavour: the repo's own esbuild and typescript are the pinned versions, and the binary is the pinned one. */
function assertCanvasToolchain() {
  const problems = [];
  const target = `${process.platform}-${process.arch}`;
  const installed = (name) => readJson(req.resolve(`${name}/package.json`)).version;
  if (installed("esbuild") !== C.ESBUILD_VERSION)
    problems.push(`root esbuild ${installed("esbuild")} != ${C.ESBUILD_VERSION}`);
  if (installed("typescript") !== C.TYPESCRIPT_VERSION)
    problems.push(`root typescript ${installed("typescript")} != ${C.TYPESCRIPT_VERSION}`);
  const pinned = pins.manifest?.toolchain?.esbuildSha256?.[target];
  const binDir = dirname(req.resolve(`@esbuild/${target}/package.json`));
  const bin = join(binDir, process.platform === "win32" ? "esbuild.exe" : join("bin", "esbuild"));
  if (!pinned) problems.push(`kit-pins.json pins no esbuild binary for ${target}`);
  else if (!existsSync(bin) || sha256(readFileSync(bin)) !== pinned) {
    problems.push(`esbuild binary for ${target} does not match its pinned sha256`);
  }
  if (problems.length > 0) fail(`pins do not hold:\n  ${problems.join("\n  ")}`);
}

function assertPins() {
  if (CANVAS) return assertCanvasToolchain();
  const want = expectedPackages();
  const problems = [];
  const deps = readJson(join(HERE, "package.json")).dependencies ?? {};
  const lock = readJson(join(HERE, "package-lock.json"));
  for (const [name, version] of Object.entries(want)) {
    if (pins.packages[name] !== version)
      problems.push(`kit-pins.json ${name} ${pins.packages[name]} != ${version}`);
    if (deps[name] !== version)
      problems.push(`package.json ${name} ${deps[name]} != ${version} (exact pins only)`);
    const locked = lock.packages?.[`node_modules/${name}`]?.version;
    if (locked !== version) problems.push(`package-lock.json ${name} ${locked} != ${version}`);
    const installed = readJson(join(HERE, "node_modules", name, "package.json")).version;
    if (installed !== version) problems.push(`installed ${name} ${installed} != ${version}`);
  }
  for (const name of Object.keys(deps))
    if (!(name in want)) problems.push(`package.json has unpinned ${name}`);
  for (const name of Object.keys(pins.packages))
    if (!(name in want)) problems.push(`kit-pins.json has unknown ${name}`);
  const target = `${process.platform}-${process.arch}`;
  const pinned = pins.manifest?.toolchain?.esbuildSha256?.[target];
  const binDir = join(HERE, "node_modules", "@esbuild", target);
  const bin = join(binDir, process.platform === "win32" ? "esbuild.exe" : join("bin", "esbuild"));
  if (!pinned) problems.push(`kit-pins.json pins no esbuild binary for ${target}`);
  else if (!existsSync(bin) || sha256(readFileSync(bin)) !== pinned) {
    problems.push(`esbuild binary for ${target} does not match its pinned sha256`);
  }
  if (problems.length > 0) fail(`pins do not hold:\n  ${problems.join("\n  ")}`);
}
assertPins();

// ── engine kit files and the bridge ──────────────────────────────────────────────────────────────────────────────

/** Repo sources load with LF line endings (autocrlf must not change what a template literal holds). */
const lfSources = {
  name: "ce-lf",
  setup(b) {
    b.onLoad({ filter: /\.[cm]?[jt]s$/ }, (args) => {
      if (posix(args.path).includes("/node_modules/")) return undefined;
      return {
        contents: lf(readFileSync(args.path, "utf8")),
        loader: args.path.endsWith(".ts") ? "ts" : "js",
      };
    });
  },
};

/** `three` inside three-addons.js is the kit's THREE (three.js loads first). */
const threeFromKit = {
  name: "ce-three-from-kit",
  setup(b) {
    b.onResolve({ filter: /^three$/ }, () => ({ path: "three", namespace: "ce-kit" }));
    b.onLoad({ filter: /.*/, namespace: "ce-kit" }, (args) => ({
      contents: `module.exports = globalThis.__CE_KIT__[${J(args.path)}];`,
      loader: "js",
    }));
  },
};

function kitEntry(spec) {
  const lines = spec.specifiers.map((s, i) => `import * as m${i} from ${J(s)};`);
  lines.push(
    "const kit = (globalThis.__CE_KIT__ ??= {});",
    "const put = (spec, ns) =>",
    "  Object.defineProperty(kit, spec, {",
    "    value: Object.freeze(Object.assign(Object.create(null), ns, { __esModule: true })),",
    "    enumerable: true,",
    "  });",
    ...spec.specifiers.map((s, i) => `put(${J(s)}, m${i});`),
  );
  return lines.join("\n");
}

async function bundleKitFile(spec) {
  const r = await esbuild.build({
    stdin: {
      contents: kitEntry(spec),
      resolveDir: HERE,
      loader: "js",
      sourcefile: `kit-${spec.name}`,
    },
    absWorkingDir: HERE,
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    target: C.BROWSER_TARGET,
    minify: true,
    legalComments: "eof",
    charset: "utf8",
    define: { "import.meta.url": J(C.GAME_BASE_URL) },
    tsconfigRaw: "{}",
    logLevel: "silent",
    plugins: spec.name === "three-addons.js" ? [threeFromKit] : [],
  });
  return Buffer.from(r.outputFiles[0].contents);
}

async function bundleBridge() {
  const r = await esbuild.build({
    stdin: {
      contents: 'import { installBridge } from "./bridge";\ninstallBridge(globalThis);\n',
      resolveDir: join(KIT_PKG, "src", "runtime"),
      loader: "ts",
      sourcefile: "ce-bridge-entry.ts",
    },
    absWorkingDir: KIT_PKG,
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    target: C.BROWSER_TARGET,
    charset: "utf8",
    define: { __CE_MODE__: J("test") },
    tsconfigRaw: "{}",
    logLevel: "silent",
    plugins: [lfSources],
  });
  return Buffer.from(lf(Buffer.from(r.outputFiles[0].contents).toString("utf8")), "utf8");
}

// ── sources ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** ce/, adapters/ and templates/ as kit-relative path → LF text. */
function sources() {
  const out = new Map();
  const add = (key, file) => out.set(key, Buffer.from(lf(readFileSync(file, "utf8")), "utf8"));
  const runtime = join(KIT_PKG, "src", "runtime");
  const testOnly = new Set(C.KIT_TEST_ONLY_RUNTIME);
  for (const f of walk(runtime, (p) => p.endsWith(".ts") && !p.includes("/"))) {
    if (!testOnly.has(f)) add(`${C.KIT_DIRS.ce}/${f}`, join(runtime, f));
  }
  for (const dir of CANVAS ? ["shared", "canvas"] : C.TEMPLATE_DIRS) {
    const root = join(KIT_PKG, "templates", dir);
    if (!existsSync(root)) fail(`templates/${dir} is missing`);
    for (const f of walk(root, (p) => p.endsWith(".ts")))
      add(`${C.KIT_DIRS.templates}/${dir}/${f}`, join(root, f));
    if (dir === "shared") continue;
    const adapter = join(KIT_PKG, "adapters", `${dir}.ts`);
    if (!existsSync(adapter)) fail(`adapters/${dir}.ts is missing`);
    add(`${C.KIT_DIRS.adapters}/${dir}.ts`, adapter);
  }
  return out;
}

// ── types: the d.ts closure TypeScript itself resolves ───────────────────────────────────────────────────────────

const TYPECHECK_OPTIONS = {
  target: ts.ScriptTarget.ES2023,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  lib: ["lib.es2023.d.ts", "lib.dom.d.ts"],
  types: [],
  strict: true,
  skipLibCheck: true,
  noEmit: true,
  esModuleInterop: true,
  resolveJsonModule: true,
  allowImportingTsExtensions: true,
};

/** The install roots type packages come from: tools/game-kit's (real flavour only), then the repo's. */
const NODE_MODULES = (CANVAS ? [] : [join(HERE, "node_modules")])
  .concat(join(REPO, "node_modules"))
  .filter((nm) => existsSync(nm));

/** Where a resolved file lives in the kit (`types/<pkg>/…`, `ts-lib/…`), or null when it is not kit material. */
function typeKey(real) {
  const p = posix(real);
  const libDir = posix(dirname(req.resolve("typescript/lib/lib.d.ts")));
  if (p.startsWith(`${libDir}/`)) return `${C.KIT_DIRS.tsLib}/${p.slice(libDir.length + 1)}`;
  for (const nm of NODE_MODULES) {
    const root = `${posix(realpathSync(nm))}/`;
    if (p.startsWith(root)) return `${C.KIT_DIRS.types}/${p.slice(root.length)}`;
  }
  const contracts = `${posix(realpathSync(join(REPO, "packages", "contracts")))}/`;
  if (p.startsWith(contracts))
    return `${C.KIT_DIRS.types}/@ce/contracts/${p.slice(contracts.length)}`;
  return null;
}

/** `types/a/node_modules/@b/c/x.d.ts` → `types/a/node_modules/@b/c`: the package that owns a type key. */
function packageRoot(key) {
  const parts = key.split("/");
  let i = 1;
  let root = parts[0];
  for (;;) {
    const n = parts[i]?.startsWith("@") ? 2 : 1;
    root = [root, ...parts.slice(i, i + n)].join("/");
    i += n;
    if (parts[i] !== "node_modules") return root;
    root = `${root}/node_modules`;
    i++;
  }
}

/** The engine kit files this flavour builds: all of them, or none (the canvas flavour carries no engine package). */
const kitSpecs = CANVAS ? [] : C.KIT_FILES;

function typeClosure() {
  const specifiers = [...new Set(kitSpecs.flatMap((f) => f.specifiers))].sort();
  const fixture = posix(join(HERE, "__kit-types-fixture__.ts"));
  const host = ts.createCompilerHost(TYPECHECK_OPTIONS);
  // A specifier that resolves to plain JS (Pixi's side-effect entries such as `pixi.js/unsafe-eval`) has no types:
  // games import it for its effect only, and the kit carries the JS file so the import still resolves.
  const sideEffect = new Map();
  for (const s of specifiers) {
    const r = ts.resolveModuleName(s, fixture, TYPECHECK_OPTIONS, host).resolvedModule;
    if (!r) fail(`${s} does not resolve from tools/game-kit`);
    if (!/\.d\.[cm]?ts$/.test(r.resolvedFileName)) sideEffect.set(s, r.resolvedFileName);
  }
  const typed = specifiers.filter((s) => !sideEffect.has(s));
  const text = [
    'import type * as contracts from "@ce/contracts";',
    ...[...sideEffect.keys()].map((s) => `import ${J(s)};`),
    ...typed.map((s, i) => `import type * as m${i} from ${J(s)};`),
    `export type All = [typeof contracts, ${typed.map((_, i) => `typeof m${i}`).join(", ")}];`,
    "",
  ].join("\n");
  const getSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (name, lang, ...rest) =>
    posix(name) === fixture
      ? ts.createSourceFile(name, text, lang)
      : getSourceFile(name, lang, ...rest);
  const fileExists = host.fileExists.bind(host);
  host.fileExists = (name) => posix(name) === fixture || fileExists(name);
  const program = ts.createProgram({ rootNames: [fixture], options: TYPECHECK_OPTIONS, host });
  const unresolved = program
    .getSemanticDiagnostics(program.getSourceFile(fixture))
    .map((d) => ts.flattenDiagnosticMessageText(d.messageText, " "));
  if (unresolved.length > 0)
    fail(`the type fixture does not resolve:\n  ${unresolved.join("\n  ")}`);

  const out = new Map();
  const roots = new Set();
  const found = [...program.getSourceFiles().map((sf) => sf.fileName), ...sideEffect.values()];
  for (const name of found) {
    if (posix(name) === fixture) continue;
    const real = realpathSync(name);
    const key = typeKey(real);
    if (key === null) fail(`a type file outside the kit's sources: ${name}`);
    if (key.includes("/test/")) continue;
    out.set(key, Buffer.from(lf(readFileSync(real, "utf8")), "utf8"));
    if (key.startsWith(`${C.KIT_DIRS.types}/`)) roots.add(packageRoot(key));
  }
  for (const root of roots) {
    const rel = root.slice(C.KIT_DIRS.types.length + 1);
    const pkgDir =
      rel === "@ce/contracts"
        ? join(REPO, "packages", "contracts")
        : NODE_MODULES.map((nm) => join(nm, ...rel.split("/"))).find((d) =>
            existsSync(join(d, "package.json")),
          );
    if (!pkgDir) fail(`no package.json for ${root}`);
    out.set(
      `${root}/package.json`,
      Buffer.from(lf(readFileSync(join(pkgDir, "package.json"), "utf8")), "utf8"),
    );
  }
  return out;
}

// ── assemble, compare, publish ───────────────────────────────────────────────────────────────────────────────────

const files = new Map(); // kit-relative path → bytes
const kitFiles = [];
for (const spec of kitSpecs) {
  const bytes = await bundleKitFile(spec);
  files.set(spec.name, bytes);
  kitFiles.push({
    name: spec.name,
    sha256: sha256(bytes),
    bytes: bytes.length,
    engine: spec.engine,
    specifiers: [...spec.specifiers],
    optional: spec.optional,
  });
}
const bridge = await bundleBridge();
files.set(C.KIT_BRIDGE_FILE, bridge);
const ce = sources();
const types = typeClosure();
for (const [k, b] of [...ce, ...types]) files.set(k, b);

const hashes = (m) =>
  Object.fromEntries([...m].map(([k, b]) => [k, sha256(b)]).sort(([a], [b]) => (a < b ? -1 : 1)));
const manifest = stable({
  schema: C.KIT_SCHEMA,
  templateVersion: TEMPLATE_VERSION,
  files: kitFiles,
  bridge: { sha256: sha256(bridge) },
  ce: hashes(ce),
  types: hashes(types),
  toolchain: {
    esbuild: C.ESBUILD_VERSION,
    esbuildSha256: pins.manifest.toolchain.esbuildSha256,
    typescript: C.TYPESCRIPT_VERSION,
    lint: C.LINT_VERSION,
  },
});
const invalid = C.validateKitManifest(manifest);
if (invalid.length > 0) fail(`the built manifest is invalid:\n  ${invalid.join("\n  ")}`);

/** Which parts of two manifests differ (names only). */
function manifestDiff(a, b) {
  const out = [];
  const byName = (m) => new Map((m?.files ?? []).map((f) => [f.name, J(stable(f))]));
  const fa = byName(a);
  const fb = byName(b);
  for (const n of new Set([...fa.keys(), ...fb.keys()])) if (fa.get(n) !== fb.get(n)) out.push(n);
  for (const part of ["ce", "types"]) {
    const ka = a?.[part] ?? {};
    const kb = b?.[part] ?? {};
    for (const k of new Set([...Object.keys(ka), ...Object.keys(kb)]))
      if (ka[k] !== kb[k]) out.push(k);
  }
  for (const part of ["schema", "templateVersion", "bridge", "toolchain"]) {
    if (J(stable(a?.[part])) !== J(stable(b?.[part]))) out.push(part);
  }
  return out;
}

const pinKey = CANVAS ? "canvasManifest" : "manifest";
const diff = manifestDiff(manifest, pins[pinKey]);
if (diff.length > 0 && !update) {
  const shown = diff.slice(0, 40).join("\n  ");
  const again = `node tools/game-kit/build.mjs${CANVAS ? " --flavor canvas" : ""} --update`;
  fail(
    `the built kit differs from kit-pins.json's ${pinKey} (${diff.length} entries):\n  ${shown}${diff.length > 40 ? "\n  …" : ""}\n` +
      `If the change is intended, run \`${again}\` and review the kit-pins.json diff.`,
  );
}

const staging = `${OUT}.staging-${process.pid}`;
rmSync(staging, { recursive: true, force: true });
for (const [k, b] of files) {
  const p = join(staging, ...k.split("/"));
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, b);
}
writeFileSync(join(staging, C.KIT_DIRS.manifest), jsonText(manifest));
publishDir(staging, OUT);

if (update) {
  writeFileSync(PINS_FILE, jsonText({ ...pins, [pinKey]: manifest }));
  console.log(`kit:build: kit-pins.json updated (${diff.length} entries changed)`);
}
const total = [...files.values()].reduce((n, b) => n + b.length, 0);
console.log(
  `kit:build (${FLAVOR}): ${basename(OUT)} ok: ${kitFiles.length} engine files, ${ce.size} sources, ${types.size} type files, ` +
    `${(total / 1048576).toFixed(1)} MiB → ${posix(relative(REPO, OUT))}`,
);
for (const f of kitFiles)
  console.log(
    `  ${f.name.padEnd(16)} ${(f.bytes / 1024).toFixed(0).padStart(6)} KiB  ${f.sha256.slice(0, 12)}`,
  );
