import { type ChildProcess, execFile, spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import type { AccountStatus, SignInMethod, SignInProgress } from "@ce/contracts";
import type { ClaudeExecutable } from "./resolve";

/**
 * Sign-in progress as the provider reports it. The provider does not know its account id, so the
 * caller adds `id` to make a `SignInProgress`.
 */
export type SignInUpdate = Omit<SignInProgress, "id">;

export interface AuthRuntime {
  exe: ClaudeExecutable;
  /** The account's full child env (`mergeAccountEnv` already applied). Never logged or reported. */
  env: NodeJS.ProcessEnv;
  configDir?: string | undefined;
  killTree(child: ChildProcess): Promise<void>;
  reapGroup(child: ChildProcess): void;
}

export interface AuthLimits {
  statusMs: number;
  signInMs: number;
  signOutMs: number;
}

export const DEFAULT_AUTH_LIMITS: AuthLimits = {
  statusMs: 10_000,
  signInMs: 10 * 60_000,
  signOutMs: 15_000,
};

const isWin = process.platform === "win32";
const KILL_GRACE_MS = 1500;
const MAX_LINE_BUFFER = 64 * 1024;

const ESC = String.fromCharCode(27);
const BEL = String.fromCharCode(7);
const OSC8 = new RegExp(`${ESC}\\]8;[^${BEL}${ESC}]*(?:${BEL}|${ESC}\\\\)`, "g");
const CSI = new RegExp(`${ESC}\\[[0-9;?]*[ -/]*[@-~]`, "g");

const ALLOWED_HOSTS = new Set(["claude.ai", "claude.com", "platform.claude.com"]);

/** Only an https link to an Anthropic host may be offered to the user (and to `shell.openExternal`). */
export function isAllowedSignInUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "" || url.port !== "") {
    return false;
  }
  const host = url.hostname.toLowerCase();
  return ALLOWED_HOSTS.has(host) || host.endsWith(".anthropic.com");
}

interface Captured {
  /** Exit code, or undefined when the process never ran to an exit. */
  code: number | undefined;
  stdout: string;
  timedOut: boolean;
  /** The CLI could not be started at all (missing file, shim, no permission). */
  notFound: boolean;
}

/** Runs the CLI to completion. Output is read even when the exit code is non-zero. */
function capture(rt: AuthRuntime, args: string[], timeoutMs: number): Promise<Captured> {
  return new Promise((resolve) => {
    try {
      const child = execFile(
        rt.exe.command,
        [...rt.exe.argsPrefix, ...args],
        {
          shell: false,
          windowsHide: true,
          timeout: timeoutMs,
          encoding: "utf8",
          env: rt.env,
          cwd: tmpdir(),
        },
        (err, stdout) => {
          if (err === null) {
            resolve({ code: 0, stdout, timedOut: false, notFound: false });
            return;
          }
          const e = err as NodeJS.ErrnoException & { killed?: boolean; stdout?: string };
          const text = typeof stdout === "string" && stdout !== "" ? stdout : (e.stdout ?? "");
          const spawnFailed = e.code === "ENOENT" || e.code === "EACCES" || e.code === "EINVAL";
          resolve({
            code: typeof e.code === "number" ? e.code : undefined,
            stdout: text,
            timedOut: e.killed === true && typeof e.code !== "number",
            notFound: spawnFailed,
          });
        },
      );
      child.stdin?.on("error", () => {});
      child.stdin?.end();
    } catch {
      // Node's own message can quote an env value, so report nothing from it.
      resolve({ code: undefined, stdout: "", timedOut: false, notFound: true });
    }
  });
}

const str = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);

function parseJsonObject(text: string): Record<string, unknown> | undefined {
  const tryParse = (s: string): Record<string, unknown> | undefined => {
    try {
      const v: unknown = JSON.parse(s);
      return typeof v === "object" && v !== null && !Array.isArray(v)
        ? (v as Record<string, unknown>)
        : undefined;
    } catch {
      return undefined;
    }
  };
  const trimmed = text.trim();
  const direct = tryParse(trimmed);
  if (direct) return direct;
  const first = trimmed.indexOf("{");
  const last = trimmed.lastIndexOf("}");
  return first >= 0 && last > first ? tryParse(trimmed.slice(first, last + 1)) : undefined;
}

/** `claude auth status --json`. A signed-out CLI exits 1 with valid JSON on stdout, so stdout wins. */
export async function readAuthStatus(
  rt: AuthRuntime,
  limits: AuthLimits = DEFAULT_AUTH_LIMITS,
): Promise<AccountStatus> {
  const r = await capture(rt, ["auth", "status", "--json"], limits.statusMs);
  const checkedAt = Date.now();
  if (r.notFound) return { installed: false, checkedAt };
  if (r.timedOut) {
    return { installed: true, checkedAt, error: "Checking the sign-in status timed out." };
  }
  const json = parseJsonObject(r.stdout);
  if (json === undefined || typeof json.loggedIn !== "boolean") {
    return {
      installed: true,
      checkedAt,
      error: "Couldn't read the sign-in status from Claude Code.",
    };
  }
  const authMethod = str(json.authMethod);
  const email = str(json.email);
  const orgName = str(json.orgName);
  const plan = str(json.subscriptionType) ?? str(json.planTier);
  const expires = json.loginExpiresAt;
  const loginExpiresAt =
    typeof expires === "string" || typeof expires === "number" ? expires : undefined;
  return {
    installed: true,
    loggedIn: json.loggedIn,
    ...(authMethod !== undefined && { authMethod }),
    ...(email !== undefined && { email }),
    ...(orgName !== undefined && { orgName }),
    ...(plan !== undefined && { plan }),
    ...(loginExpiresAt !== undefined && { loginExpiresAt }),
    checkedAt,
  };
}

/** `claude auth logout`. The error never carries CLI output. */
export async function runSignOut(
  rt: AuthRuntime,
  limits: AuthLimits = DEFAULT_AUTH_LIMITS,
): Promise<{ ok: boolean; error?: string }> {
  const r = await capture(rt, ["auth", "logout"], limits.signOutMs);
  if (r.notFound) return { ok: false, error: "Claude Code was not found." };
  if (r.timedOut) return { ok: false, error: "Signing out timed out." };
  if (r.code === 0) return { ok: true };
  return {
    ok: false,
    error: `Claude Code couldn't sign out (exit code ${r.code ?? "unknown"}).`,
  };
}

/** Sign-in must not see a browser override or any token: a refresh token makes the CLI skip the browser flow. */
function signInEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue;
    const upper = key.toUpperCase();
    if (upper === "BROWSER" || upper.startsWith("CLAUDE_CODE_OAUTH_")) continue;
    out[key] = value;
  }
  return out;
}

const urlLine = (line: string): string | undefined => {
  const clean = line.replace(OSC8, "").replace(CSI, "").trim();
  return /^https:\/\/\S+$/.test(clean) ? clean : undefined;
};

/**
 * Headless `claude auth login`. Reports progress through `onProgress` and resolves once a terminal
 * state (`signed-in`, `failed` or `canceled`) was reported, exactly once. Never rejects. The sign-in
 * URL is passed only to `onProgress`; no CLI output line is logged or put in an error.
 */
export async function runSignIn(
  rt: AuthRuntime,
  method: SignInMethod,
  onProgress: (update: SignInUpdate) => void,
  signal: AbortSignal | undefined,
  limits: AuthLimits = DEFAULT_AUTH_LIMITS,
): Promise<void> {
  let finished = false;
  let resolveDone: () => void = () => {};
  const done = new Promise<void>((r) => {
    resolveDone = r;
  });
  const emit = (update: SignInUpdate) => {
    try {
      onProgress(update);
    } catch {
      // a throwing consumer must not break the sign-in
    }
  };
  let timer: NodeJS.Timeout | undefined;
  const finish = (update: SignInUpdate) => {
    if (finished) return;
    finished = true;
    if (timer !== undefined) clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
    emit(update);
    resolveDone();
  };
  // Replaced once the child exists; a no-op while it is being started.
  let stop: (update: SignInUpdate) => void = (update) => finish(update);
  function onAbort() {
    stop({ state: "canceled" });
  }

  if (signal?.aborted) {
    finish({ state: "canceled" });
    return done;
  }
  signal?.addEventListener("abort", onAbort, { once: true });
  emit({ state: "starting" });

  let child: ChildProcess;
  try {
    if (rt.configDir !== undefined && rt.configDir !== "") {
      await mkdir(rt.configDir, { recursive: true });
    }
    if (finished) return done;
    child = spawn(rt.exe.command, [...rt.exe.argsPrefix, "auth", "login", `--${method}`], {
      shell: false,
      windowsHide: true,
      detached: !isWin,
      stdio: ["pipe", "pipe", "pipe"],
      env: signInEnv(rt.env),
      cwd: rt.configDir !== undefined && rt.configDir !== "" ? rt.configDir : tmpdir(),
    });
  } catch {
    finish({ state: "failed", error: "Claude Code could not be started." });
    return done;
  }
  const { stdin, stdout, stderr } = child;
  if (!stdin || !stdout || !stderr) {
    finish({ state: "failed", error: "Claude Code could not be started." });
    return done;
  }

  let decided: SignInUpdate | undefined;
  const closed = new Promise<void>((r) => child.once("close", () => r()));
  stop = (update) => {
    if (finished || decided) return;
    decided = update;
    if (timer !== undefined) clearTimeout(timer);
    const grace = new Promise((r) => setTimeout(r, KILL_GRACE_MS).unref());
    void rt
      .killTree(child)
      .then(() => Promise.race([closed, grace]))
      .then(() => finish(update));
  };
  timer = setTimeout(
    () => stop({ state: "failed", error: "Sign-in timed out. Please try again." }),
    limits.signInMs,
  );

  child.once("error", () => {
    if (decided) return;
    decided = { state: "failed", error: "Claude Code could not be started." };
    finish(decided);
  });
  stdin.on("error", () => {}); // stdin stays open on purpose; EPIPE only if the CLI exits
  stderr.on("data", () => {}); // drained, never kept or logged
  stdout.setEncoding("utf8");
  let buffer = "";
  let urlSeen = false;
  stdout.on("data", (chunk: string) => {
    if (urlSeen) return;
    buffer += chunk;
    let nl = buffer.indexOf("\n");
    while (nl >= 0 && !urlSeen) {
      const url = urlLine(buffer.slice(0, nl));
      buffer = buffer.slice(nl + 1);
      nl = buffer.indexOf("\n");
      if (url === undefined) continue;
      urlSeen = true;
      buffer = "";
      if (decided) return;
      if (isAllowedSignInUrl(url)) {
        emit({ state: "waiting-for-browser", url });
      } else {
        stop({
          state: "failed",
          error:
            "Claude Code gave a sign-in link that is not on an Anthropic site, so it was not opened.",
        });
      }
    }
    if (buffer.length > MAX_LINE_BUFFER) buffer = "";
  });

  child.once("close", (code) => {
    rt.reapGroup(child);
    stdin.destroy();
    if (decided || finished) return;
    if (code !== 0) {
      finish({
        state: "failed",
        error: `Claude Code couldn't sign you in (exit code ${code ?? "unknown"}).`,
      });
      return;
    }
    void readAuthStatus(rt, limits).then((status) => {
      if (decided || finished) return;
      if (status.loggedIn === true) finish({ state: "signed-in" });
      else {
        finish({
          state: "failed",
          error: "Claude Code finished, but the account is still signed out.",
        });
      }
    });
  });

  return done;
}
