import { type ChildProcess, spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { createInterface } from "node:readline";
import type { AccountUsage, UsageUnavailableReason, UsageWindow } from "@ce/contracts";
import { killPidTree } from "../claude/adapter";
import { type CodexExecutable, type CodexResolveOptions, resolveCodexExecutable } from "./resolve";

/** What the probe knows; the host adds provider, account id and label. */
export type CodexUsageResult = Pick<
  AccountUsage,
  "checkedAt" | "windows" | "plan" | "unavailable" | "resetCredits"
>;

const isWin = process.platform === "win32";
const DEFAULT_TIMEOUT_MS = 15_000;
const KILL_GRACE_MS = 1500;
const EXIT_GRACE_MS = 2000;
const SESSION_MINS = 300;
const WEEK_MINS = 10_080;
const MONTH_MINS = 28 * 24 * 60;
const MAX_WINDOW_MINS = 31 * 24 * 60; // the contract's ceiling

const INIT_ID = 1;
const READ_ID = 2;

/**
 * Tells the CLI which client is talking to it. With any override set, codex stops rewriting its
 * `models_cache.json` on every probe (T3 Code does the same with its own name, "T3 Code").
 */
const ORIGINATOR = "Character Engine";
const CLIENT_INFO = { name: "character_engine", title: "Character Engine", version: "0.1.0" };

/** Fixed strings only: probe output is account data and never reaches a message. */
const MESSAGES: Record<UsageUnavailableReason, string> = {
  "signed-out": "Sign in to see usage.",
  unsupported: "This account has no subscription usage limits.",
  "probe-failed": "Couldn't read usage from Codex.",
  offline: "Offline.",
  "not-installed": "Codex was not found.",
};

function unavailableUsage(
  reason: UsageUnavailableReason,
  checkedAt: number = Date.now(),
  plan?: string,
): CodexUsageResult {
  return {
    checkedAt,
    windows: [],
    ...(plan !== undefined && { plan }),
    unavailable: { reason, message: MESSAGES[reason] },
  };
}

const ENV_ALLOW = new Set([
  "PATH",
  "PATHEXT",
  "SYSTEMROOT",
  "COMSPEC",
  "TEMP",
  "TMP",
  "TMPDIR",
  "HOME",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "HOMEDRIVE",
  "HOMEPATH",
  "LANG",
  "TERM",
  "USER",
  "USERNAME",
  "LOGNAME",
  "SHELL",
  "CODEX_HOME",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "ALL_PROXY",
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
]);
const ENV_ALLOW_PREFIX = ["LC_", "XDG_", "FAKE_CODEX_"];

/**
 * The probe's environment: an allowlist (no API keys, provider switches or loader options) plus the
 * originator override. Whatever `CODEX_INTERNAL_ORIGINATOR_OVERRIDE` the source had is replaced.
 */
export function codexProbeEnv(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined) continue;
    const upper = key.toUpperCase();
    if (ENV_ALLOW.has(upper) || ENV_ALLOW_PREFIX.some((p) => upper.startsWith(p))) out[key] = value;
  }
  out.CODEX_INTERNAL_ORIGINATOR_OVERRIDE = ORIGINATOR;
  return out;
}

/** The CLI mode that speaks JSON-RPC over stdio. */
const USAGE_ARGS = ["app-server"];

/** The three stdin lines the probe sends, LF-terminated (no "jsonrpc" field, as the CLI expects). */
export function buildInitializeRequest(): string {
  return `${JSON.stringify({
    id: INIT_ID,
    method: "initialize",
    params: { clientInfo: CLIENT_INFO, capabilities: { experimentalApi: true } },
  })}\n`;
}
const INITIALIZED = `${JSON.stringify({ method: "initialized" })}\n`;
const READ_REQUEST = `${JSON.stringify({ id: READ_ID, method: "account/rateLimits/read", params: null })}\n`;

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const finite = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) ? v : undefined;

const PLAN = /^[a-z0-9_-]{1,30}$/;

/** "Plus" → "plus", "ChatGPT Pro" → "chatgpt_pro"; undefined when nothing usable is left. */
function planOf(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const slug = v
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 30)
    .replace(/_+$/, "");
  return PLAN.test(slug) ? slug : undefined;
}

/** One window from `{usedPercent, windowDurationMins, resetsAt (epoch s)}`; undefined without a usable percent. */
function windowFrom(raw: unknown, id: string): UsageWindow | undefined {
  if (!isObj(raw)) return undefined;
  const used = finite(raw.usedPercent);
  if (used === undefined) return undefined;
  const mins = finite(raw.windowDurationMins);
  const windowMins = mins !== undefined && mins >= 1 ? Math.round(mins) : undefined;
  let kind: UsageWindow["kind"] = "other";
  let label = "Usage";
  if (windowMins === SESSION_MINS) {
    kind = "session";
    label = "Session";
  } else if (windowMins === WEEK_MINS) {
    kind = "weekly";
    label = "Weekly";
  } else if (windowMins !== undefined && windowMins >= MONTH_MINS) {
    kind = "monthly";
    label = "Monthly";
  }
  const resetsSec = finite(raw.resetsAt);
  // The contract wants a safe-integer epoch ms; an absurd value drops the reset, not the window.
  const resetsMs = resetsSec === undefined ? undefined : Math.round(resetsSec * 1000);
  const resetsAt =
    resetsMs !== undefined && Number.isSafeInteger(resetsMs) && resetsMs > 0 ? resetsMs : undefined;
  return {
    id,
    kind,
    label,
    usedPercent: Math.min(100, Math.max(0, used)),
    ...(resetsAt !== undefined && { resetsAt }),
    ...(windowMins !== undefined && windowMins <= MAX_WINDOW_MINS && { windowMins }),
  };
}

/**
 * Maps the `account/rateLimits/read` result to the usage contract. Lenient: unknown fields are ignored and
 * missing pieces skipped. Never throws.
 */
export function parseRateLimitsResult(
  result: unknown,
  checkedAt: number = Date.now(),
): CodexUsageResult {
  if (!isObj(result)) return unavailableUsage("probe-failed", checkedAt);
  const byId = isObj(result.rateLimitsByLimitId) ? result.rateLimitsByLimitId.codex : undefined;
  const limits = isObj(result.rateLimits) ? result.rateLimits : isObj(byId) ? byId : undefined;
  if (limits === undefined) return unavailableUsage("probe-failed", checkedAt);
  const plan = planOf(limits.planType);

  const windows: UsageWindow[] = [];
  for (const [raw, id] of [
    [limits.primary, "codex_primary"],
    [limits.secondary, "codex_secondary"],
  ] as const) {
    const w = windowFrom(raw, id);
    if (w !== undefined) windows.push(w);
  }
  if (windows.length === 0) return unavailableUsage("probe-failed", checkedAt, plan);

  const credits = isObj(result.rateLimitResetCredits)
    ? finite(result.rateLimitResetCredits.availableCount)
    : undefined;
  const resetCredits =
    credits !== undefined && Number.isInteger(credits) && credits >= 0 && credits <= 999
      ? credits
      : undefined;
  return {
    checkedAt,
    windows,
    ...(plan !== undefined && { plan }),
    ...(resetCredits !== undefined && { resetCredits }),
  };
}

/** A JSON-RPC error object → why usage is unavailable. Never reads anything but the code and message. */
function reasonFor(error: unknown): UsageUnavailableReason {
  if (!isObj(error)) return "probe-failed";
  const message = typeof error.message === "string" ? error.message : "";
  // Both: a bare -32600 is just "Invalid Request".
  if (error.code === -32600 && /authentication required|not (?:logged|signed) in/i.test(message)) {
    return "signed-out";
  }
  return "probe-failed";
}

/** What the probe needs from the provider: the resolved CLI and its child env. */
interface CodexUsageRuntime {
  exe: CodexExecutable;
  env: NodeJS.ProcessEnv;
}

function killTree(child: ChildProcess): Promise<void> {
  const pid = child.pid;
  if (pid === undefined || child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve();
  }
  return killPidTree(pid);
}

/** POSIX only, best effort: descendants may outlive a child that exited on its own. */
function reapGroup(child: ChildProcess): void {
  if (isWin || child.pid === undefined) return;
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    // group already gone
  }
}

/**
 * Asks `codex app-server` for this account's rate limits (no turn, no quota spent): `initialize` → on its
 * answer `initialized` + `account/rateLimits/read`. Never throws and never logs or reports CLI output.
 */
function runCodexUsage(
  rt: CodexUsageRuntime,
  opts: { timeoutMs?: number } = {},
): Promise<CodexUsageResult> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  return new Promise<CodexUsageResult>((resolve) => {
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const settle = (result: CodexUsageResult): boolean => {
      if (settled) return false;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      resolve(result);
      return true;
    };

    let child: ChildProcess;
    try {
      child = spawn(rt.exe.command, [...rt.exe.argsPrefix, ...USAGE_ARGS], {
        shell: false,
        windowsHide: true,
        detached: !isWin,
        stdio: ["pipe", "pipe", "pipe"],
        env: rt.env,
        cwd: tmpdir(),
      });
    } catch {
      // Node's own message can quote an env value, so report nothing from it.
      settle(unavailableUsage("probe-failed"));
      return;
    }
    const { stdin, stdout, stderr } = child;
    const closed = new Promise<void>((r) => child.once("close", () => r()));
    const grace = (ms: number) => new Promise<void>((r) => setTimeout(r, ms).unref());
    if (!stdin || !stdout || !stderr) {
      void killTree(child);
      settle(unavailableUsage("probe-failed"));
      return;
    }

    /** Fails the probe, but only once the child is gone (or the grace ran out). */
    const abort = (): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      void killTree(child)
        .then(() => Promise.race([closed, grace(KILL_GRACE_MS)]))
        .then(() => resolve(unavailableUsage("probe-failed")));
    };
    timer = setTimeout(abort, timeoutMs);

    child.once("error", (err: NodeJS.ErrnoException) => {
      settle(unavailableUsage(err.code === "ENOENT" ? "not-installed" : "probe-failed"));
    });
    child.once("close", () => {
      reapGroup(child);
      settle(unavailableUsage("probe-failed")); // exited without the answer
    });
    stdin.on("error", () => {}); // EPIPE when the CLI exits first; reported via close
    stderr.on("data", () => {}); // drained, never kept or logged
    stdout.setEncoding("utf8");

    /** Settles with the answer, closes stdin so the CLI exits, and kills it if it lingers. */
    const finish = (result: CodexUsageResult): void => {
      if (!settle(result)) return;
      stdin.end();
      void Promise.race([closed.then(() => true), grace(EXIT_GRACE_MS).then(() => false)]).then(
        (exited) => {
          if (!exited) void killTree(child);
        },
      );
    };
    /** Fails the probe on a path that has an error answer; the child is killed, not left to linger. */
    const fail = (result: CodexUsageResult): void => {
      if (!settle(result)) return;
      void killTree(child);
    };

    const write = (line: string): void => {
      try {
        stdin.write(line);
      } catch {
        abort();
      }
    };

    const onLine = (line: string): void => {
      if (settled) return;
      let msg: unknown;
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }
      // Notifications (and any server request) carry a `method`; only answers to our ids matter.
      if (!isObj(msg) || typeof msg.method === "string") return;
      if (msg.id === INIT_ID) {
        if (msg.error !== undefined) fail(unavailableUsage(reasonFor(msg.error)));
        else if (msg.result !== undefined) write(INITIALIZED + READ_REQUEST);
      } else if (msg.id === READ_ID) {
        if (msg.error !== undefined) finish(unavailableUsage(reasonFor(msg.error)));
        else if ("result" in msg) finish(parseRateLimitsResult(msg.result));
      }
    };
    createInterface({ input: stdout, crlfDelay: Number.POSITIVE_INFINITY }).on("line", onLine);

    write(buildInitializeRequest());
  });
}

export interface ReadCodexUsageOptions extends CodexResolveOptions {
  /** Overall deadline for the probe; default 15 s. */
  timeoutMs?: number;
}

/**
 * This account's Codex usage windows through `codex app-server` (no turn, no quota spent), normalised to the
 * usage contract. Never throws; a missing CLI, a signed-out account or a failed probe is `unavailable`.
 */
export async function readCodexUsage(opts: ReadCodexUsageOptions = {}): Promise<CodexUsageResult> {
  try {
    const source = opts.env ?? process.env;
    const exe = await resolveCodexExecutable(opts);
    if (exe === null) return unavailableUsage("not-installed");
    return await runCodexUsage(
      { exe, env: codexProbeEnv(source) },
      opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {},
    );
  } catch {
    return unavailableUsage("probe-failed");
  }
}
