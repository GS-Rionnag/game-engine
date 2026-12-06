import path from "node:path";
import type { AccountCandidate, AccountStatus, ClaudeAccount } from "@ce/contracts";

/** Everything discovery touches, injected so tests run on an in-memory filesystem. */
export type DiscoveryDeps = {
  env: Record<string, string | undefined>;
  homedir: string;
  /** Names only. Rejects for a missing path or a file. */
  readdir(dir: string): Promise<string[]>;
  exists(p: string): Promise<boolean>;
  /** Used only for `~/.t3/userdata/settings.json`. */
  readFile(p: string): Promise<string>;
  realpath(p: string): Promise<string>;
};

/** A discovered folder. `binaryPath` is only ever set from a T3 Code instance. */
export type FoundCandidate = Omit<AccountCandidate, "alreadyAdded" | "status"> & {
  binaryPath?: string;
};

const MAX_PATH = 1024;
const MAX_NAME = 60;
const DEFAULT_ACCOUNT_ID = "claude-default";

/** The first match wins: folders that hold a Claude login or its state. */
const CONFIG_MARKERS = [".credentials.json", ".claude.json", "settings.json", "projects"];

function isWindowsPath(p: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(p) || p.startsWith("\\\\");
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function nonEmptyString(v: unknown, max = MAX_PATH): string | undefined {
  if (typeof v !== "string") return undefined;
  const t = v.trim();
  return t.length > 0 && t.length <= max ? t : undefined;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

type T3Instance = { homePath: string; binaryPath?: string; displayName?: string };

/**
 * Pulls Claude instances out of T3 Code's settings. The exact map key isn't relied on: any object
 * with `driver: "claudeAgent"` counts. Only `homePath`, `binaryPath` and `displayName` are read;
 * the rest of the instance (env, secrets) is never looked at.
 */
function parseT3Instances(text: string): T3Instance[] {
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch {
    return [];
  }
  const found: T3Instance[] = [];
  const walk = (node: unknown, depth: number): void => {
    if (depth > 5) return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1);
      return;
    }
    if (!isRecord(node)) return;
    if (node.driver === "claudeAgent") {
      const config = isRecord(node.config) ? node.config : {};
      const homePath = nonEmptyString(config.homePath);
      if (!homePath) return;
      const binaryPath = nonEmptyString(config.binaryPath);
      const displayName = nonEmptyString(node.displayName, 200);
      found.push({
        homePath,
        ...(binaryPath ? { binaryPath } : {}),
        ...(displayName ? { displayName } : {}),
      });
      return;
    }
    for (const value of Object.values(node)) walk(value, depth + 1);
  };
  walk(root, 0);
  return found;
}

type Internal = FoundCandidate & { hasT3Name: boolean };

/**
 * Finds existing Claude config folders, in default-priority order: `CLAUDE_CONFIG_DIR`, `~/.claude`,
 * every other `~/.claude*` folder that looks like a config dir, then T3 Code's instances.
 * Deduped by real path (case-insensitive for Windows paths); the earliest source wins but a T3
 * name and binary path are kept.
 */
export async function findCandidates(deps: DiscoveryDeps): Promise<FoundCandidate[]> {
  const win = isWindowsPath(deps.homedir);
  const pf = win ? path.win32 : path.posix;
  const found = new Map<string, Internal>();

  const clean = (raw: string): string | undefined => {
    let p = raw.trim();
    if (p === "~") p = deps.homedir;
    else if (p.startsWith("~/") || p.startsWith("~\\")) p = pf.join(deps.homedir, p.slice(2));
    if (!pf.isAbsolute(p)) return undefined;
    p = pf.normalize(p);
    const root = pf.parse(p).root;
    while (p.length > root.length && /[\\/]$/.test(p)) p = p.slice(0, -1);
    return p.length <= MAX_PATH ? p : undefined;
  };
  const isDir = (p: string): Promise<boolean> =>
    deps.readdir(p).then(
      () => true,
      () => false,
    );
  const keyOf = async (p: string): Promise<string> => {
    let real = p;
    try {
      real = await deps.realpath(p);
    } catch {
      // An unresolvable path is compared as written.
    }
    const norm = pf.normalize(real).replace(/[\\/]+$/, "");
    return win ? norm.toLowerCase() : norm;
  };
  const add = async (
    raw: string,
    source: AccountCandidate["source"],
    extra: { displayName?: string; binaryPath?: string } = {},
  ): Promise<void> => {
    const p = clean(raw);
    if (!p || !(await isDir(p))) return;
    const key = await keyOf(p);
    const existing = found.get(key);
    if (existing) {
      if (extra.displayName && !existing.hasT3Name) {
        existing.displayName = displayNameFor(p, extra.displayName);
        existing.hasT3Name = true;
      }
      if (extra.binaryPath && !existing.binaryPath) existing.binaryPath = extra.binaryPath;
      return;
    }
    found.set(key, {
      configDir: p,
      displayName: displayNameFor(p, extra.displayName),
      source,
      hasT3Name: Boolean(extra.displayName),
      ...(extra.binaryPath ? { binaryPath: extra.binaryPath } : {}),
    });
  };

  // 1. CLAUDE_CONFIG_DIR. Windows env names are case-insensitive but a copied object isn't.
  const envKey = Object.keys(deps.env).find((k) =>
    win ? k.toUpperCase() === "CLAUDE_CONFIG_DIR" : k === "CLAUDE_CONFIG_DIR",
  );
  const fromEnv = envKey === undefined ? undefined : nonEmptyString(deps.env[envKey]);
  if (fromEnv) await add(fromEnv, "env");

  // 2. ~/.claude, whether or not it looks used: it is where the CLI reads when nothing is set.
  await add(pf.join(deps.homedir, ".claude"), "home");

  // 3. Other ~/.claude* folders that look like config dirs.
  let names: string[] = [];
  try {
    names = await deps.readdir(deps.homedir);
  } catch {
    // An unreadable home just means no scan results.
  }
  for (const name of names.filter((n) => n.startsWith(".claude") && n !== ".claude").sort()) {
    const dir = pf.join(deps.homedir, name);
    const marked = await Promise.all(CONFIG_MARKERS.map((m) => deps.exists(pf.join(dir, m))));
    if (marked.some(Boolean)) await add(dir, "scan");
  }

  // 4. T3 Code's provider instances, read-only.
  const t3File = pf.join(deps.homedir, ".t3", "userdata", "settings.json");
  try {
    if (await deps.exists(t3File)) {
      for (const inst of parseT3Instances(await deps.readFile(t3File))) {
        await add(inst.homePath, "t3", {
          ...(inst.displayName ? { displayName: inst.displayName } : {}),
          ...(inst.binaryPath ? { binaryPath: inst.binaryPath } : {}),
        });
      }
    }
  } catch {
    // Missing or unreadable T3 settings is normal.
  }

  return [...found.values()].map(({ hasT3Name: _drop, ...candidate }) => candidate);
}

/** Runs `statusOf` for each candidate: at most `concurrency` at a time, each capped at `timeoutMs`. */
export async function withStatus<C extends { configDir: string }>(
  cands: C[],
  statusOf: (configDir: string, signal?: AbortSignal) => Promise<AccountStatus>,
  opts: { timeoutMs?: number; concurrency?: number } = {},
): Promise<(C & { status: AccountStatus })[]> {
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const workers = Math.max(1, Math.min(opts.concurrency ?? 4, cands.length));
  const results: (C & { status: AccountStatus })[] = new Array(cands.length);

  const check = async (configDir: string): Promise<AccountStatus> => {
    const ctl = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<AccountStatus>((resolve) => {
      timer = setTimeout(() => {
        ctl.abort();
        const after = timeoutMs >= 1000 ? `${timeoutMs / 1000}s` : `${timeoutMs}ms`;
        // The check started but never answered, so the CLI is there; the login is unknown.
        resolve({ installed: true, checkedAt: Date.now(), error: `Timed out after ${after}` });
      }, timeoutMs);
    });
    try {
      return await Promise.race([statusOf(configDir, ctl.signal), timedOut]);
    } catch (e) {
      return { installed: false, checkedAt: Date.now(), error: errorMessage(e) };
    } finally {
      clearTimeout(timer);
    }
  };

  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < cands.length) {
      const i = next++;
      const cand = cands[i] as C;
      results[i] = { ...cand, status: await check(cand.configDir) };
    }
  };
  await Promise.all(Array.from({ length: workers }, worker));
  return results;
}

/** `.claude_work` → "Claude Work". A non-blank T3 name wins. Always 1..60 characters. */
export function displayNameFor(configDir: string, t3Name?: string): string {
  const named = t3Name?.trim();
  if (named) return named.slice(0, MAX_NAME);
  const base =
    configDir
      .split(/[\\/]+/)
      .filter(Boolean)
      .pop() ?? "";
  const words = base.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (words.length === 0) return "Claude";
  return words
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ")
    .slice(0, MAX_NAME);
}

/** A slug valid as an `AccountId`, not in `taken` (which is not modified) and not a Windows device name. */
export function accountIdFor(displayName: string, taken: Set<string>): string {
  const isTaken = (id: string): boolean => taken.has(id) || RESERVED_ID.test(id);
  const trim = (s: string): string => s.replace(/^-+|-+$/g, "");
  const slug =
    trim(
      displayName
        .normalize("NFKD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-"),
    ).slice(0, 64) || "account";
  const base = trim(slug);
  if (!isTaken(base)) return base;
  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const candidate = `${trim(base.slice(0, 64 - suffix.length))}${suffix}`;
    if (!isTaken(candidate)) return candidate;
  }
}

/** Windows device names: an id names a folder and secret files, so these are never used. */
const RESERVED_ID = /^(con|prn|aux|nul|com\d|lpt\d)$/;

/**
 * The accounts to seed on first run: every signed-in candidate as an external account, the first
 * one (in the order given) the default. With none signed in, one `claude-default` that inherits the
 * CLI's own config dir (no `configDir`).
 */
export function firstRunAccounts(
  cands: {
    configDir: string;
    displayName: string;
    source: AccountCandidate["source"];
    status: AccountStatus;
    binaryPath?: string;
  }[],
): { accounts: ClaudeAccount[]; defaultAccountId?: string } {
  const taken = new Set<string>();
  const accounts: ClaudeAccount[] = [];
  for (const c of cands) {
    if (c.status.loggedIn !== true || c.configDir.trim() === "") continue;
    const displayName = c.displayName.trim().slice(0, MAX_NAME) || displayNameFor(c.configDir);
    const id = accountIdFor(displayName, taken);
    taken.add(id);
    accounts.push({
      id,
      driver: "claude",
      displayName,
      enabled: true,
      configDir: c.configDir,
      ...(c.binaryPath ? { binaryPath: c.binaryPath } : {}),
      managedConfigDir: false,
      env: [],
    });
  }
  const first = accounts[0];
  if (first) return { accounts, defaultAccountId: first.id };
  return {
    accounts: [
      {
        id: DEFAULT_ACCOUNT_ID,
        driver: "claude",
        displayName: "Claude",
        enabled: true,
        managedConfigDir: false,
        env: [],
      },
    ],
    defaultAccountId: DEFAULT_ACCOUNT_ID,
  };
}
