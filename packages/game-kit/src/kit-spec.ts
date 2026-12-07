// The one allowlist of kit files <-> import specifiers (plan item 22, S2 §2). The build guard and the
// kit builder both read this file, so the allowlist and the pre-bundles cannot drift apart.
// Pure data + pure functions: no runtime dependencies, type-only imports from contracts.
import type { EngineId, Sha256 } from "@ce/contracts";

export const KIT_SCHEMA = 1;

/** esbuild packaging targets whose binary sha256 the manifest pins. */
export const KIT_TARGETS = ["win32-x64", "darwin-arm64", "darwin-x64", "linux-x64"] as const;
export type Target = (typeof KIT_TARGETS)[number];

/** `ce-bridge.js` is prebuilt, pinned in the manifest and loaded before `game.js`. */
export const KIT_BRIDGE_FILE = "ce-bridge.js";

/**
 * Runtime files only the prebuilt `ce-bridge.js` uses. `kit:build` keeps them out of the kit's `ce/` (so out of every
 * game's bot-visible `src/ce/`), and a play or export bundle that still reaches one fails (`bundle.ts`).
 */
export const KIT_TEST_ONLY_RUNTIME = ["bridge.ts", "tester.ts", "text-log.ts"] as const;

/** Kit folders (under the kit dir) holding LF-normalised sources and verified type data. */
export const KIT_DIRS = {
  ce: "ce",
  adapters: "adapters",
  templates: "templates",
  types: "types",
  tsLib: "ts-lib",
  manifest: "manifest.json",
} as const;

/** `templates/shared` plus one folder per engine; their files seed `src/**` of a new project. */
export const TEMPLATE_DIRS = [
  "shared",
  "phaser",
  "pixi",
  "three",
  "canvas",
] as const satisfies readonly (EngineId | "shared")[];

/** Engine-owned files under `src/ce/**`: the kit runtime, the adapter, and the one generated file. */
export const CE_DIR = "src/ce";
export const CE_FILES = {
  index: "src/ce/index.ts",
  register: "src/ce/register.ts",
  adapter: "src/ce/adapter.ts",
  worldData: "src/ce/world-data.ts",
} as const;

/** True when `path` is inside `src/ce/**` (folded, like every other project path check). */
export function isCePath(path: string): boolean {
  return path.toLowerCase().startsWith(`${CE_DIR}/`);
}

export type KitFileSpec = {
  readonly name: string;
  readonly engine: EngineId;
  /** Specifiers this file defines on `globalThis.__CE_KIT__`, in import order. */
  readonly specifiers: readonly string[];
  /** Loaded only when the game imports one of its specifiers. */
  readonly optional: boolean;
};

const THREE_ADDONS = [
  "controls/OrbitControls.js",
  "controls/MapControls.js",
  "controls/PointerLockControls.js",
  "loaders/GLTFLoader.js",
  "loaders/DRACOLoader.js",
  "loaders/FontLoader.js",
  "geometries/TextGeometry.js",
  "postprocessing/EffectComposer.js",
  "postprocessing/RenderPass.js",
  "postprocessing/UnrealBloomPass.js",
  "postprocessing/OutputPass.js",
  "utils/BufferGeometryUtils.js",
  "utils/SkeletonUtils.js",
  "math/SimplexNoise.js",
  // Deliberately absent: loaders/KTX2Loader.js and libs/* (need unsafe-eval / decoder sources, S1 §1).
] as const;

/** Per engine: base files first, then optional ones, in load order. */
export const KIT_FILES: readonly KitFileSpec[] = [
  { name: "phaser.js", engine: "phaser", specifiers: ["phaser"], optional: false },
  {
    name: "pixi.js",
    engine: "pixi",
    // S1: the unsafe-eval shim is imported first so it is installed before any app.init().
    specifiers: [
      "pixi.js/unsafe-eval",
      "pixi.js",
      "pixi.js/math-extras",
      "pixi.js/advanced-blend-modes",
    ],
    optional: false,
  },
  {
    name: "rapier2d.js",
    engine: "pixi",
    specifiers: ["@dimforge/rapier2d-compat"],
    optional: true,
  },
  { name: "three.js", engine: "three", specifiers: ["three"], optional: false },
  {
    name: "three-addons.js",
    engine: "three",
    specifiers: THREE_ADDONS.map((a) => `three/addons/${a}`),
    optional: true,
  },
  {
    name: "rapier3d.js",
    engine: "three",
    specifiers: ["@dimforge/rapier3d-compat"],
    optional: true,
  },
  { name: "planck.js", engine: "canvas", specifiers: ["planck"], optional: true },
];

/** The kit files an engine template may load, base first. */
export function kitFilesFor(engine: EngineId): KitFileSpec[] {
  return KIT_FILES.filter((f) => f.engine === engine);
}

/** Every specifier a game on `engine` may import (after `resolveSpecifier`). */
export function allowedSpecifiers(engine: EngineId): string[] {
  return kitFilesFor(engine).flatMap((f) => f.specifiers);
}

/** Aliases a bot may write for the same module: `three/examples/jsm/X` is `three/addons/X`. */
export function resolveSpecifier(spec: string): string {
  return spec.replace(/^three\/examples\/jsm\//, "three/addons/");
}

/** One kit file's entry in the manifest. */
export type KitManifestFile = {
  name: string;
  sha256: Sha256;
  bytes: number;
  engine: EngineId | "shared";
  specifiers: string[];
  optional: boolean;
};

export type KitManifest = {
  schema: 1;
  templateVersion: string;
  files: KitManifestFile[];
  bridge: { sha256: Sha256 };
  ce: Record<string, Sha256>;
  types: Record<string, Sha256>;
  toolchain: {
    esbuild: string;
    esbuildSha256: Record<Target, Sha256>;
    typescript: string;
    lint: string;
  };
};

const HEX64 = /^[0-9a-f]{64}$/;
const HEX_MSG = "must be 64 lowercase hex characters";

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isHex64(v: unknown): boolean {
  return typeof v === "string" && HEX64.test(v);
}

function safeRelative(p: string): boolean {
  if (p === "" || p.startsWith("/") || p.includes("\\") || /^[a-zA-Z]:/.test(p) || p.includes("\0"))
    return false;
  return p.split("/").every((s) => s !== "" && s !== "." && s !== "..");
}

function checkHashMap(label: string, v: unknown, out: string[]): void {
  if (!isRecord(v)) {
    out.push(`${label} must be an object`);
    return;
  }
  for (const [k, h] of Object.entries(v)) {
    if (!safeRelative(k)) out.push(`${label} key ${JSON.stringify(k)} is not a safe relative path`);
    if (!isHex64(h)) out.push(`${label}[${JSON.stringify(k)}] ${HEX_MSG}`);
  }
}

function sameList(a: readonly unknown[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

function checkFile(raw: unknown, i: number, seen: Set<string>, out: string[]): void {
  const at = `files[${i}]`;
  if (!isRecord(raw)) {
    out.push(`${at} must be an object`);
    return;
  }
  const spec = KIT_FILES.find((f) => f.name === raw.name);
  if (typeof raw.name !== "string" || !spec)
    out.push(`${at}.name ${JSON.stringify(raw.name)} is not a kit file`);
  else if (seen.has(raw.name)) out.push(`${at}.name ${JSON.stringify(raw.name)} is duplicated`);
  else seen.add(raw.name);
  if (!isHex64(raw.sha256)) out.push(`${at}.sha256 ${HEX_MSG}`);
  if (!Number.isInteger(raw.bytes) || (raw.bytes as number) < 0)
    out.push(`${at}.bytes must be a non-negative integer`);
  if (!spec) return;
  if (raw.engine !== spec.engine) out.push(`${at}.engine differs from the kit spec`);
  if (!Array.isArray(raw.specifiers) || !sameList(raw.specifiers, spec.specifiers))
    out.push(`${at}.specifiers differ from the kit spec`);
  if (raw.optional !== spec.optional) out.push(`${at}.optional differs from the kit spec`);
}

function checkToolchain(tc: unknown, out: string[]): void {
  if (!isRecord(tc)) {
    out.push("toolchain must be an object");
    return;
  }
  for (const k of ["esbuild", "typescript", "lint"] as const)
    if (typeof tc[k] !== "string" || tc[k] === "")
      out.push(`toolchain.${k} must be a non-empty string`);
  const h = tc.esbuildSha256;
  const ok =
    isRecord(h) &&
    sameList(Object.keys(h).sort(), [...KIT_TARGETS].sort()) &&
    Object.values(h).every(isHex64);
  if (!ok)
    out.push(`toolchain.esbuildSha256 must have exactly the targets ${KIT_TARGETS.join(", ")}`);
}

/** Pure, zod-free check of a parsed manifest. Returns human-readable issues; `[]` means valid. */
export function validateKitManifest(m: unknown): string[] {
  if (!isRecord(m)) return ["manifest must be an object"];
  const out: string[] = [];
  if (m.schema !== KIT_SCHEMA) out.push("schema must be 1");
  if (typeof m.templateVersion !== "string" || m.templateVersion === "")
    out.push("templateVersion must be a non-empty string");
  if (!Array.isArray(m.files)) out.push("files must be an array");
  else {
    const seen = new Set<string>();
    m.files.forEach((raw: unknown, i) => {
      checkFile(raw, i, seen, out);
    });
  }
  if (!isRecord(m.bridge) || !isHex64(m.bridge.sha256)) out.push(`bridge.sha256 ${HEX_MSG}`);
  checkHashMap("ce", m.ce, out);
  checkHashMap("types", m.types, out);
  checkToolchain(m.toolchain, out);
  return out;
}
