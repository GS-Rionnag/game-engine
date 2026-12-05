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

/** Node binary for running .js entry points. In Electron, process.execPath is not node. */
function nodeCommand(): string {
  return process.versions.electron === undefined ? process.execPath : "node";
}

function forFile(file: string): ClaudeExecutable {
  return SCRIPT_RE.test(file)
    ? { command: nodeCommand(), argsPrefix: [file] }
    : { command: file, argsPrefix: [] };
}

/**
 * Windows npm shims (claude.cmd / claude.ps1 / extensionless sh) cannot be spawned without cmd.exe,
 * whose ~8 KB command line is too small for real schemas. Find the real target instead.
 */
async function resolveShim(shim: string): Promise<ClaudeExecutable | null> {
  const dir = path.dirname(shim);
  const standard = path.join(
    dir,
    "node_modules",
    "@anthropic-ai",
    "claude-code",
    "bin",
    "claude.exe",
  );
  if (await isFile(standard)) return forFile(standard);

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
  for (const t of targets) if (/\.exe$/i.test(t) && (await isFile(t))) return forFile(t);
  for (const t of targets) if (SCRIPT_RE.test(t) && (await isFile(t))) return forFile(t);
  return null;
}

async function fromFile(file: string): Promise<ClaudeExecutable | null> {
  if (SCRIPT_RE.test(file)) return forFile(file);
  if (isWin) {
    const ext = path.extname(file);
    if (SHIM_RE.test(file) || ext === "") return resolveShim(file);
    return forFile(file);
  }
  // macOS/Linux: npm and Homebrew install `claude` as a symlink; report the real target.
  return forFile(await realpath(file));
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
  const override = opts.override ?? getEnv(env, "CE_CLAUDE_PATH");
  if (override !== undefined && override !== "") {
    const file = path.resolve(override);
    return (await isFile(file)) ? fromFile(file) : null;
  }
  const candidates = [
    ...pathCandidates(env),
    ...(opts.fallbacks === false ? [] : fallbackCandidates(env)),
  ];
  for (const file of candidates) {
    if (!(await isFile(file))) continue;
    const exe = await fromFile(file);
    if (exe) return exe;
  }
  return null;
}
