import { constants } from "node:fs";
import { access, readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

export interface ClaudeExecutable {
  command: string;
  argsPrefix: string[];
}

export interface ResolveOptions {
  /** Takes precedence over env CE_CLAUDE_PATH. */
  override?: string;
  env?: NodeJS.ProcessEnv | Record<string, string | undefined>;
  /** Also probe well-known install locations (GUI apps often get a minimal PATH). Default true. */
  fallbacks?: boolean;
}

const isWin = process.platform === "win32";
const SCRIPT_RE = /\.(mjs|cjs|js)$/i;
const SHIM_RE = /\.(cmd|bat|ps1)$/i;

function getEnv(env: ResolveOptions["env"], name: string): string | undefined {
  if (!env) return undefined;
  if (!isWin) return env[name];
  const key = Object.keys(env).find((k) => k.toUpperCase() === name);
  return key === undefined ? undefined : env[key];
}

async function isFile(p: string): Promise<boolean> {
  try {
    if (!(await stat(p)).isFile()) return false;
    if (!isWin) await access(p, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

interface Ctx {
  env: ResolveOptions["env"];
  fallbacks: boolean;
}

const NODE_NAME = isWin ? "node.exe" : "node";

function nodeFallbackDirs(env: ResolveOptions["env"]): string[] {
  if (isWin) {
    const dirs = [
      getEnv(env, "PROGRAMFILES"),
      getEnv(env, "PROGRAMFILES(X86)"),
      getEnv(env, "LOCALAPPDATA") && path.join(getEnv(env, "LOCALAPPDATA") ?? "", "Programs"),
    ];
    return dirs.flatMap((d) => (d ? [path.join(d, "nodejs")] : []));
  }
  return ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", path.join(homedir(), ".local", "bin")];
}

/**
 * Node binary for running .js entry points: next to the original shim/script, well-known install
 * dirs, process.execPath (only when it really is node, not Electron), then PATH. Falls back to the
 * bare name "node" so a spawn failure names it.
 */
async function findNode(nearDir: string, ctx: Ctx): Promise<string> {
  const candidates = [path.join(nearDir, NODE_NAME)];
  if (ctx.fallbacks)
    candidates.push(...nodeFallbackDirs(ctx.env).map((d) => path.join(d, NODE_NAME)));
  if (process.versions.electron === undefined) candidates.push(process.execPath);
  const pathDirs = (getEnv(ctx.env, "PATH") ?? "").split(path.delimiter);
  for (const d of pathDirs)
    if (d.trim() !== "") candidates.push(path.join(d.replace(/^"(.*)"$/, "$1"), NODE_NAME));
  for (const c of candidates) if (await isFile(c)) return c;
  return "node";
}

async function forFile(
  file: string,
  ctx: Ctx,
  nearDir = path.dirname(file),
): Promise<ClaudeExecutable> {
  return SCRIPT_RE.test(file)
    ? { command: await findNode(nearDir, ctx), argsPrefix: [file] }
    : { command: file, argsPrefix: [] };
}

/**
 * Windows npm shims (claude.cmd / claude.ps1 / extensionless sh) cannot be spawned without cmd.exe,
 * whose ~8 KB command line is too small for real schemas. Find the real target instead.
 */
async function resolveShim(shim: string, ctx: Ctx): Promise<ClaudeExecutable | null> {
  const dir = path.dirname(shim);
  const standard = path.join(
    dir,
    "node_modules",
    "@anthropic-ai",
    "claude-code",
    "bin",
    "claude.exe",
  );
  if (await isFile(standard)) return forFile(standard, ctx);

  let text: string;
  try {
    text = await readFile(shim, "utf8");
  } catch {
    return null;
  }
  const targets: string[] = [];
  for (const m of text.matchAll(/"([^"\r\n]+)"/g)) {
    const raw = m[1] ?? "";
    if (!/claude/i.test(raw)) continue;
    const expanded = raw.replace(
      /%~dp0\\?|%dp0%\\?|\$basedir[\\/]?|\$PSScriptRoot[\\/]?/gi,
      `${dir}\\`,
    );
    targets.push(path.resolve(dir, expanded));
  }
  // Prefer a native executable over a script entry point.
  for (const t of targets) if (/\.exe$/i.test(t) && (await isFile(t))) return forFile(t, ctx);
  for (const t of targets) if (SCRIPT_RE.test(t) && (await isFile(t))) return forFile(t, ctx, dir);
  return null;
}

async function fromFile(file: string, ctx: Ctx): Promise<ClaudeExecutable | null> {
  if (SCRIPT_RE.test(file)) return forFile(file, ctx);
  if (isWin) {
    const ext = path.extname(file);
    if (SHIM_RE.test(file) || ext === "") return resolveShim(file, ctx);
    return forFile(file, ctx);
  }
  // macOS/Linux: npm and Homebrew install `claude` as a symlink; report the real target.
  try {
    return await forFile(await realpath(file), ctx, path.dirname(file));
  } catch {
    return null;
  }
}

function pathCandidates(env: ResolveOptions["env"]): string[] {
  const dirs = (getEnv(env, "PATH") ?? "").split(path.delimiter).filter((d) => d.trim() !== "");
  if (!isWin) return dirs.map((d) => path.join(d, "claude"));
  const exts = (getEnv(env, "PATHEXT") ?? ".COM;.EXE;.BAT;.CMD").split(";").filter((e) => e !== "");
  const out: string[] = [];
  for (const d of dirs) {
    const dir = d.replace(/^"(.*)"$/, "$1");
    for (const ext of [...exts, ".PS1", ""]) out.push(path.join(dir, `claude${ext.toLowerCase()}`));
  }
  return out;
}

function fallbackCandidates(env: ResolveOptions["env"]): string[] {
  const home = homedir();
  if (isWin) {
    const appData = getEnv(env, "APPDATA");
    return [
      path.join(home, ".local", "bin", "claude.exe"),
      ...(appData ? [path.join(appData, "npm", "claude.cmd")] : []),
    ];
  }
  return [
    path.join(home, ".local", "bin", "claude"),
    path.join(home, ".claude", "local", "claude"),
    "/opt/homebrew/bin/claude",
    "/usr/local/bin/claude",
  ];
}

/**
 * Finds the `claude` CLI to spawn with `shell: false`.
 * Order: opts.override, env CE_CLAUDE_PATH (no PATH fallback if set but missing), PATH, well-known locations.
 */
export async function resolveClaudeExecutable(
  opts: ResolveOptions = {},
): Promise<ClaudeExecutable | null> {
  const env = opts.env ?? process.env;
  const ctx: Ctx = { env, fallbacks: opts.fallbacks !== false };
  const override = opts.override ?? getEnv(env, "CE_CLAUDE_PATH");
  if (override !== undefined && override !== "") {
    const file = path.resolve(override);
    return (await isFile(file)) ? fromFile(file, ctx) : null;
  }
  const candidates = [
    ...pathCandidates(env),
    ...(opts.fallbacks === false ? [] : fallbackCandidates(env)),
  ];
  for (const file of candidates) {
    if (!(await isFile(file))) continue;
    const exe = await fromFile(file, ctx);
    if (exe) return exe;
  }
  return null;
}
