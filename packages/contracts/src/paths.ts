import { z } from "zod";

/**
 * Project paths: the single source of truth for what a path inside a game project is, how two paths compare
 * (ASCII case-folded, segment by segment), what a glob means (an exact path or a whole `dir/**` subtree), which paths
 * bots may never write, and why a write is refused. Pure: no I/O.
 */

/** Top-level entries of a game project. Root files (game.json, brief.md, design.md) are a whole path on their own. */
export const PROJECT_ROOTS = [
  "game.json",
  "brief.md",
  "design.md",
  "lore",
  "src",
  "assets",
  "sounds",
  "dist",
] as const;
export type ProjectRoot = (typeof PROJECT_ROOTS)[number];

const ROOT_FILES: ReadonlySet<string> = new Set(["game.json", "brief.md", "design.md"]);
const ROOTS: ReadonlySet<string> = new Set(PROJECT_ROOTS);

/** The credits files: the engine renders them from each downloaded file's provenance (A4). */
export const CREDITS_FILES = ["assets/CREDITS.json", "sounds/CREDITS.json"] as const;

/** Paths only the engine writes. */
export const ENGINE_OWNED = [
  "game.json",
  "brief.md",
  "dist/**",
  "src/ce/**",
  "lore/**",
  ...CREDITS_FILES,
] as const;

/** Paths no bot may write; uploads are written by the customer only. */
export const READ_ONLY_FOR_BOTS = [
  ...ENGINE_OWNED,
  "assets/uploads/**",
  "sounds/uploads/**",
] as const;

/** Extensions a file may have, by root (folded). Never .js .html .css .wasm .ktx2 .basis. */
export const FILE_RULES = {
  src: [".ts", ".json", ".glsl", ".wgsl"],
  assets: [".png", ".webp", ".jpg", ".jpeg", ".svg", ".glb", ".json", ".woff2"],
  sounds: [".wav", ".mp3", ".ogg", ".json"],
  lore: [".md"],
  "design.md": [".md"],
} as const;

const KIB = 1024;
const MIB = 1024 * KIB;

export const FILE_LIMITS = {
  textBytes: 512 * KIB,
  binaryBytes: 8 * MIB,
  projectBytes: 96 * MIB,
  files: 2000,
  /** ≈32 MiB once base64'd into the bundle. */
  bundledAssetBytes: 24 * MIB,
  assetFilesPerOrder: 10,
} as const;

const MAX_PATH_CHARS = 200;
const MAX_DEPTH = 8;
const SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/;
/** Windows device names, matched against the part of a segment before its first dot. COM0/LPT0 included. */
const DEVICE = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;

/** ASCII-only case fold, segment by segment. Non-ASCII is left as is (ProjectPath never admits it). */
export function foldKey(p: string): string {
  return p.replace(/[A-Z]+/g, (s) => s.toLowerCase());
}

/** Why `p` is not a project path, or null when it is. */
function pathProblem(p: string): string | null {
  if (p.length === 0) return "Path is empty";
  if (p.length > MAX_PATH_CHARS) return `Path is longer than ${MAX_PATH_CHARS} characters`;
  if (p.includes("\\")) return "Use / between folders, not \\";
  if (p.startsWith("/")) return "Path must be relative to the project";
  const segs = p.split("/");
  if (segs.length > MAX_DEPTH) return `Path is more than ${MAX_DEPTH} levels deep`;
  for (const seg of segs) {
    if (seg === "") return "Path has an empty folder name";
    if (seg === "." || seg === "..") return "Path may not use . or ..";
    if (!SEGMENT.test(seg)) {
      return `"${seg.slice(0, 64)}" may use only letters, digits, _ . - and must start with a letter, digit or _`;
    }
    if (seg.endsWith(".")) return `"${seg}" may not end with a dot`;
    if (DEVICE.test(seg.split(".")[0] ?? "")) return `"${seg}" is a reserved Windows device name`;
  }
  const root = foldKey(segs[0] ?? "");
  if (!ROOTS.has(root)) return `Path must start with one of: ${PROJECT_ROOTS.join(", ")}`;
  if (ROOT_FILES.has(root) && segs.length > 1) return `${root} is a file, not a folder`;
  return null;
}

/** A file or folder path inside a game project: POSIX, relative, ASCII, under a known root. */
export const ProjectPath = z.string().superRefine((p, ctx) => {
  const problem = pathProblem(p);
  if (problem) ctx.addIssue({ code: "custom", message: problem });
});
export type ProjectPath = z.infer<typeof ProjectPath>;

type ParsedGlob = { key: string; subtree: boolean };

function globProblem(g: string): string | null {
  if (g.endsWith("/**")) {
    const base = g.slice(0, -3);
    const problem = pathProblem(base);
    if (problem) return problem;
    if (ROOT_FILES.has(foldKey(base))) return `${foldKey(base)} is a file, not a folder`;
    return null;
  }
  return pathProblem(g);
}

/** An exact project path, or `<path>/**` for that whole subtree. No other wildcards. */
export const PathGlob = z.string().superRefine((g, ctx) => {
  const problem = globProblem(g);
  if (problem) ctx.addIssue({ code: "custom", message: problem });
});
export type PathGlob = z.infer<typeof PathGlob>;

function parseGlob(g: string): ParsedGlob {
  const problem = globProblem(g);
  if (problem) throw new TypeError(`Not a project path or glob: ${JSON.stringify(g)} (${problem})`);
  return g.endsWith("/**")
    ? { key: foldKey(g.slice(0, -3)), subtree: true }
    : { key: foldKey(g), subtree: false };
}

/** `key` equals `base` or lies under it, by whole segments. */
function within(key: string, base: string): boolean {
  return key === base || key.startsWith(`${base}/`);
}

/**
 * Every path matched by `p` (a path or a glob) is matched by `g`. Folded, whole segments: `src/ce/**` covers
 * `src/CE/bridge.ts` but not `src/cell/x.ts`. Throws on input that is not a path or glob.
 */
export function globCovers(g: string, p: string): boolean {
  const outer = parseGlob(g);
  const inner = parseGlob(p);
  if (!outer.subtree) return !inner.subtree && inner.key === outer.key;
  return within(inner.key, outer.key);
}

/** Some path is matched by both `a` and `b`. Folded, whole segments. Throws on input that is not a path or glob. */
export function globsOverlap(a: string, b: string): boolean {
  const x = parseGlob(a);
  const y = parseGlob(b);
  if (x.subtree && y.subtree) return within(x.key, y.key) || within(y.key, x.key);
  if (x.subtree) return within(y.key, x.key);
  if (y.subtree) return within(x.key, y.key);
  return x.key === y.key;
}

export const PATH_REFUSAL_CODES = [
  "invalid-path",
  "reserved-folder",
  "config-file",
  "shadows-bridge",
  "case-collision",
  "file-folder-clash",
  "extension-not-allowed",
] as const;
export type PathRefusalCode = (typeof PATH_REFUSAL_CODES)[number];
export type PathRefusal = { code: PathRefusalCode; message: string };

const CONFIG_BASENAMES: ReadonlySet<string> = new Set([
  "package.json",
  "tsconfig.json",
  "jsconfig.json",
  ".npmrc",
  ".babelrc",
]);
const CONFIG_PATTERNS = [
  /^.+\.config\.(js|cjs|mjs|ts|cts|mts|json|jsonc|json5)$/,
  /^(tsconfig|jsconfig)\..+\.(json|jsonc|json5)$/,
];
/**
 * Folder names no project path may pass through, folded. TypeScript's bundler resolution looks in the nearest parent
 * node_modules first, so a bot-written one could replace an engine kit's types for a whole module.
 */
const RESERVED_FOLDERS: ReadonlySet<string> = new Set(["node_modules"]);

/** Index existing file paths by folded key (the shape `refusePath` reads). */
export function foldedIndex(paths: Iterable<string>): Map<string, string> {
  const index = new Map<string, string>();
  for (const p of paths) index.set(foldKey(p), p);
  return index;
}

function collision(p: string, existingFolded: ReadonlyMap<string, string>): PathRefusal | null {
  const segs = p.split("/");
  const root = segs[0] ?? "";
  if (root !== foldKey(root)) {
    return {
      code: "case-collision",
      message: `Spell the project folder "${root}" as "${foldKey(root)}"`,
    };
  }
  const folded = segs.map(foldKey);
  for (const other of existingFolded.values()) {
    const theirs = other.split("/");
    const n = Math.min(segs.length, theirs.length);
    for (let i = 0; i < n; i++) {
      const mine = segs[i] ?? "";
      const their = theirs[i] ?? "";
      if (folded[i] !== foldKey(their)) break;
      const fileHere = i === segs.length - 1;
      const theirFileHere = i === theirs.length - 1;
      if (mine !== their) {
        const what = fileHere && theirFileHere ? "file" : "folder";
        return {
          code: "case-collision",
          message: `"${segs.slice(0, i + 1).join("/")}" differs only in letter case from the existing ${what} "${theirs.slice(0, i + 1).join("/")}"`,
        };
      }
      if (fileHere !== theirFileHere) {
        const at = segs.slice(0, i + 1).join("/");
        return {
          code: "file-folder-clash",
          message: fileHere ? `"${at}" is already a folder` : `"${at}" is already a file`,
        };
      }
    }
  }
  return null;
}

/**
 * Why a bot may not write the file `p`, or null. Checks, in order: path shape, a node_modules segment anywhere,
 * config-like basenames (incl. tsconfig.*.json, jsconfig.*.json), shadowing the
 * bridge module (`src/ce.*`, `src/ce`), letter-case or file/folder collisions with `existingFolded` (folded key →
 * existing spelling; project roots must use their canonical lowercase spelling), and the extensions allowed for the
 * root. Ownership (ENGINE_OWNED, READ_ONLY_FOR_BOTS, leases) is checked elsewhere.
 */
export function refusePath(
  p: string,
  existingFolded: ReadonlyMap<string, string>,
): PathRefusal | null {
  const problem = pathProblem(p);
  if (problem) return { code: "invalid-path", message: problem };

  const key = foldKey(p);
  const reserved = key.split("/").find((seg) => RESERVED_FOLDERS.has(seg));
  if (reserved) {
    return {
      code: "reserved-folder",
      message: `"${p}" goes through a ${reserved} folder, which games may not contain`,
    };
  }
  const base = key.slice(key.lastIndexOf("/") + 1);
  if (CONFIG_BASENAMES.has(base) || CONFIG_PATTERNS.some((re) => re.test(base))) {
    return {
      code: "config-file",
      message: `"${p}" looks like a tool config file, which games may not contain`,
    };
  }
  if (key === "src/ce" || key.startsWith("src/ce.")) {
    return {
      code: "shadows-bridge",
      message: `"${p}" would hide the engine's bridge module src/ce/`,
    };
  }

  const clash = collision(p, existingFolded);
  if (clash) return clash;

  const root = key.split("/")[0] ?? "";
  const allowed: readonly string[] | undefined = (FILE_RULES as Record<string, readonly string[]>)[
    root
  ];
  const dot = base.lastIndexOf(".");
  const ext = dot > 0 ? base.slice(dot) : "";
  if (!allowed) {
    return {
      code: "extension-not-allowed",
      message: `Bots may not write "${p}"; the engine owns it`,
    };
  }
  if (!allowed.includes(ext)) {
    return {
      code: "extension-not-allowed",
      message: `"${p}" must end in ${allowed.join(", ")} (files under ${root})`,
    };
  }
  return null;
}
