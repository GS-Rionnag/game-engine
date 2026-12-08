import { type ChildProcess, execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import {
  type AccountStatus,
  type AgentProvider,
  type AgentRunRequest,
  type AgentRunResult,
  ProviderError,
  type ProviderEvent,
  type ProviderInit,
  type ProviderStatus,
  type SignInMethod,
} from "@ce/contracts";
import { z } from "zod";
import { failedRunCost } from "../../burrow/budgets";
import { mergeAccountEnv } from "./account-env";
import { buildClaudeArgs } from "./args";
import {
  type AuthLimits,
  type AuthRuntime,
  DEFAULT_AUTH_LIMITS,
  readAuthStatus,
  runSignIn,
  runSignOut,
  type SignInUpdate,
} from "./auth";
import { createLiveJson } from "./live-json";
import { type ClaudeExecutable, resolveClaudeExecutable } from "./resolve";
import { toCliJsonSchema } from "./schema";
import { parseClaudeStream, SCHEMA_FAILURE } from "./stream";
import { type ClaudeUsageResult, readClaudeUsage, unavailableUsage } from "./usage";

const isWin = process.platform === "win32";
const STDERR_TAIL = 2000;
const KILL_GRACE_MS = 1500;
const VERSION_TIMEOUT_MS = 10_000;

type Parsed = Awaited<ReturnType<typeof parseClaudeStream>>;

const notInstalled = (detail?: string, message = "Claude Code was not found") =>
  new ProviderError("not-installed", message, detail);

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
  "CLAUDE_CONFIG_DIR",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "ALL_PROXY",
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
]);
const ENV_ALLOW_PREFIX = ["LC_", "XDG_", "FAKE_CLAUDE_"];
const ENV_DENY_PREFIX = ["ANTHROPIC_", "ELECTRON_", "CLAUDE_CODE_USE_", "NODE_OPTIONS"];

/** The child gets an allowlisted environment: no API keys, provider switches or loader options. */
function childEnv(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined) continue;
    const upper = key.toUpperCase();
    if (ENV_DENY_PREFIX.some((p) => upper.startsWith(p))) continue;
    if (ENV_ALLOW.has(upper) || ENV_ALLOW_PREFIX.some((p) => upper.startsWith(p))) out[key] = value;
  }
  return out;
}

const RESERVED_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/** Kills the child and everything it spawned. Resolves once the kill command has run. */
function killTree(child: ChildProcess): Promise<void> {
  const pid = child.pid;
  if (pid === undefined || child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve();
  }
  return killPidTree(pid);
}

/**
 * Kills process `pid` and everything it spawned: POSIX kills its process group (a `detached` child leads its
 * own) and falls back to the pid alone; Windows runs `taskkill /T /F`, falling back to a plain kill. Never
 * throws; resolves once the kill command has run.
 */
export function killPidTree(pid: number): Promise<void> {
  const killPid = (signal?: NodeJS.Signals): void => {
    try {
      process.kill(pid, signal);
    } catch {
      // already gone
    }
  };
  if (!isWin) {
    try {
      process.kill(-pid, "SIGKILL"); // detached → the child leads its own process group
    } catch {
      killPid("SIGKILL");
    }
    return Promise.resolve();
  }
  const taskkill = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe");
  return new Promise((resolve) => {
    const k = spawn(taskkill, ["/PID", String(pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    });
    k.once("error", () => {
      killPid();
      resolve();
    });
    k.once("close", () => resolve());
  });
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

async function writeFiles(dir: string, files: Record<string, string> | undefined): Promise<void> {
  for (const [name, content] of Object.entries(files ?? {})) {
    for (const segment of name.split(/[\\/]/)) {
      if (RESERVED_NAME.test(segment.split(".")[0] ?? "")) {
        throw new Error(`File path "${name}" uses a reserved Windows device name`);
      }
    }
    const target = path.resolve(dir, name);
    const rel = path.relative(dir, target);
    if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) {
      throw new Error(`File path "${name}" resolves outside the run directory`);
    }
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content, "utf8");
  }
}

const AUTH_SCHEME = /^(bearer|basic|digest|token)$/i;

/**
 * Header values of an MCP config, their whitespace-separated parts, and the JSON-escaped forms of each: what
 * must never reach an error. The auth scheme word of a multi-part value ("Bearer" in "Bearer <token>") is not
 * a secret on its own; every other part is.
 */
function mcpSecrets(config: AgentRunRequest<unknown>["mcpConfig"]): string[] {
  const out = new Set<string>();
  for (const server of Object.values(config?.servers ?? {})) {
    for (const value of Object.values(server.headers ?? {})) {
      const parts = value.split(/\s+/).filter((p) => p.length > 0);
      const credentials =
        parts.length > 1 && AUTH_SCHEME.test(parts[0] ?? "") ? parts.slice(1) : parts;
      for (const part of [value, ...credentials]) {
        if (part.length < 4) continue;
        out.add(part);
        out.add(JSON.stringify(part).slice(1, -1));
      }
    }
  }
  return [...out];
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "[::1]", "localhost"]);

/** MCP servers carry bearer tokens, so they may only be loopback http (decision 1 of the B4 split). */
function checkMcpUrls(config: AgentRunRequest<unknown>["mcpConfig"]): void {
  for (const [name, server] of Object.entries(config?.servers ?? {})) {
    let ok = false;
    try {
      const u = new URL(server.url);
      ok =
        u.protocol === "http:" &&
        u.username === "" &&
        u.password === "" &&
        LOOPBACK_HOSTS.has(u.hostname);
    } catch {
      // not a URL
    }
    if (!ok) {
      throw new ProviderError(
        "exited",
        `MCP server "${name}" must be a loopback http URL (127.0.0.1, ::1 or localhost, no credentials)`,
      );
    }
  }
}

function redact(text: string, secrets: string[]): string {
  return secrets.reduce((t, secret) => t.split(secret).join("[redacted]"), text);
}

/** A copy of `err` with every secret replaced; other errors pass through (they never carry config text). */
function redactError(err: unknown, secrets: string[]): unknown {
  if (secrets.length === 0 || !(err instanceof ProviderError)) return err;
  return new ProviderError(
    err.kind,
    redact(err.message, secrets),
    err.detail === undefined ? undefined : redact(err.detail, secrets),
    err.resetsAt,
    err.costUsd,
  );
}

const WORK_KEY = /^[a-z0-9-]+$/;

/** A work key becomes a directory name: lowercase letters, digits and hyphens only. */
function checkWorkKey(key: string): string {
  if (!WORK_KEY.test(key)) {
    throw new Error(`workKey "${key}" must match [a-z0-9-]+ (no path separators)`);
  }
  return key;
}

/**
 * A directory per work key, reused and never deleted: the CLI's prompt cache is keyed on the
 * working directory, so a stable one lets later runs read the prefix instead of re-creating it.
 */
async function stableDir(workKey: string): Promise<string> {
  const dir = path.join(tmpdir(), "ce-claude", workKey);
  await mkdir(dir, { recursive: true });
  return dir;
}

/**
 * The folder for prompt files: one private folder per process, made with `mkdtemp` (mode 0700, a random name), so no
 * other local user can pre-create it or swap a file in it (a fixed `<tmp>/<name>` would be shared `/tmp` on Linux).
 * Removed when the process exits.
 */
let promptDir: Promise<string> | undefined;
function privatePromptDir(): Promise<string> {
  promptDir ??= mkdtemp(path.join(tmpdir(), "ce-prompts-")).then((dir) => {
    process.once("exit", () => {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // best effort at exit
      }
    });
    return dir;
  });
  return promptDir;
}

/** Prompt files this process wrote, by content hash: each is written once and reused. */
const promptFiles = new Map<string, Promise<string>>();

/**
 * The appended system prompt as a content-addressed file `<private dir>/<sha256>.md`, reused by every run of this
 * process with the same text (R1, S1 row 11: Windows refuses a command line past ~32,000 chars, and a role prompt with
 * its core skills is ~40 KB). Only this process writes the folder, so the file is trusted once written.
 */
function promptFile(text: string): Promise<string> {
  const bytes = Buffer.from(text, "utf8");
  const hash = createHash("sha256").update(bytes).digest("hex");
  let file = promptFiles.get(hash);
  if (file === undefined) {
    file = (async () => {
      const dir = await privatePromptDir();
      const target = path.join(dir, `${hash}.md`);
      await writeFile(target, bytes, { mode: 0o600, flag: "wx" });
      return target;
    })();
    promptFiles.set(hash, file);
    file.catch(() => promptFiles.delete(hash));
  }
  return file;
}

/**
 * Passes lines through, calling `tap` for each non-blank one (any stdout line is a sign of life) and `onLine`
 * for each line. `onEnd` runs once the lines are exhausted.
 */
async function* tapLines(
  lines: AsyncIterable<string>,
  tap: () => void,
  onLine?: (line: string) => void,
  onEnd?: () => void,
): AsyncGenerator<string> {
  try {
    for await (const line of lines) {
      if (line.trim() !== "") tap();
      onLine?.(line);
      yield line;
    }
  } finally {
    onEnd?.();
  }
}

const DEFAULT_PROGRESS_INTERVAL_MS = 50;

const strOf = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

/** What the CLI loaded, from its `system/init` line. Missing or malformed fields read as empty. */
function readInit(msg: Record<string, unknown>): ProviderInit {
  const strings = (v: unknown): string[] =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  const named = <R>(v: unknown, make: (name: string, o: Record<string, unknown>) => R): R[] =>
    Array.isArray(v)
      ? v.flatMap((o) => {
          const name = isObj(o) ? strOf(o.name) : undefined;
          return name === undefined || !isObj(o) ? [] : [make(name, o)];
        })
      : [];
  const model = strOf(msg.model);
  return {
    tools: strings(msg.tools),
    skills: strings(msg.skills),
    slashCommands: strings(msg.slash_commands),
    plugins: named(msg.plugins, (name) => name),
    nonBuiltinPlugins: Array.isArray(msg.plugins)
      ? msg.plugins.flatMap((o) => {
          if (isObj(o) && strOf(o.path) === "builtin") return [];
          const name = isObj(o) ? strOf(o.name) : typeof o === "string" ? o : undefined;
          return [name ?? "(unnamed)"];
        })
      : [],
    mcpServers: named(msg.mcp_servers, (name, o) => ({
      name,
      status: strOf(o.status) ?? "unknown",
    })),
    ...(model !== undefined && { model }),
  };
}

/** Calls `onInit` when `raw` is the stream's `system/init` line. Never throws. */
function initFromLine(raw: string, onInit: (init: ProviderInit) => void): void {
  if (!raw.includes('"init"')) return; // cheap pre-filter: most lines are not the init line
  try {
    const msg: unknown = JSON.parse(raw);
    if (isObj(msg) && msg.type === "system" && msg.subtype === "init") onInit(readInit(msg));
  } catch {
    // garbled line: the stream parser reports a missing result
  }
}

export interface ProgressFeed {
  /** Feeds one stdout line of the CLI's stream-json output. Never throws. */
  line(raw: string): void;
  /** The stream is over: sends text still waiting for its interval, then stops. */
  end(): void;
  /** Stops without sending what is waiting (cancelled or failed run). */
  dispose(): void;
}

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Turns `input_json_delta` stream events of the StructuredOutput tool into `onProgress(fieldPath, textDelta)`
 * calls. Deltas are keyed by message id + content-block index; the first StructuredOutput block of a new
 * message/index is a new attempt (the CLI retries output that fails the schema), which resets the reader and,
 * if the earlier attempt sent anything, signals `onProgress("", "")`. Per field, calls are at least
 * `intervalMs` apart (the first delta goes out at once, later ones are merged); `intervalMs <= 0` disables
 * batching.
 */
export function createProgressFeed(
  onProgress: (fieldPath: string, textDelta: string) => void,
  intervalMs: number = DEFAULT_PROGRESS_INTERVAL_MS,
): ProgressFeed {
  const reader = createLiveJson();
  const pending = new Map<string, string>();
  const lastSent = new Map<string, number>();
  let timer: NodeJS.Timeout | undefined;
  let activeKey: string | undefined;
  let messageId = "";
  let sentAny = false;

  const send = (fieldPath: string, textDelta: string): void => {
    sentAny = true;
    try {
      onProgress(fieldPath, textDelta);
    } catch {
      // a throwing consumer must not stop the stream
    }
  };

  const stopTimer = (): void => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };

  const schedule = (): void => {
    if (timer !== undefined || pending.size === 0) return;
    let due = Number.POSITIVE_INFINITY;
    for (const path of pending.keys()) due = Math.min(due, (lastSent.get(path) ?? 0) + intervalMs);
    timer = setTimeout(
      () => {
        timer = undefined;
        const now = Date.now();
        for (const [path, text] of [...pending]) {
          if (now - (lastSent.get(path) ?? Number.NEGATIVE_INFINITY) < intervalMs) continue;
          pending.delete(path);
          lastSent.set(path, now);
          send(path, text);
        }
        schedule();
      },
      Math.max(0, due - Date.now()),
    );
    timer.unref();
  };

  const delta = (path: string, text: string): void => {
    if (intervalMs <= 0) {
      send(path, text);
      return;
    }
    const waiting = pending.get(path);
    const now = Date.now();
    if (
      waiting === undefined &&
      now - (lastSent.get(path) ?? Number.NEGATIVE_INFINITY) >= intervalMs
    ) {
      lastSent.set(path, now);
      send(path, text);
      return;
    }
    pending.set(path, (waiting ?? "") + text);
    schedule();
  };

  const newAttempt = (key: string): void => {
    const earlier = activeKey !== undefined;
    activeKey = key;
    reader.reset();
    stopTimer();
    pending.clear();
    lastSent.clear();
    if (earlier && sentAny) send("", "");
    sentAny = false;
  };

  const event = (ev: Json): void => {
    if (ev.type === "message_start") {
      messageId = isObj(ev.message) && typeof ev.message.id === "string" ? ev.message.id : "";
    } else if (ev.type === "content_block_start") {
      const block = ev.content_block;
      if (isObj(block) && block.type === "tool_use" && block.name === "StructuredOutput") {
        const key = `${messageId}:${String(ev.index)}`;
        if (key !== activeKey) newAttempt(key);
      }
    } else if (ev.type === "content_block_delta") {
      const d = ev.delta;
      if (!isObj(d) || d.type !== "input_json_delta" || typeof d.partial_json !== "string") return;
      if (`${messageId}:${String(ev.index)}` !== activeKey) return;
      for (const f of reader.push(d.partial_json)) delta(f.fieldPath, f.textDelta);
    }
  };

  return {
    line(raw) {
      // Cheap pre-filter: most lines are not stream events.
      if (!raw.includes('"stream_event"')) return;
      try {
        const msg: unknown = JSON.parse(raw);
        if (isObj(msg) && msg.type === "stream_event" && isObj(msg.event)) event(msg.event);
      } catch {
        // garbled line: the stream parser reports a missing result
      }
    },
    end() {
      stopTimer();
      for (const [path, text] of [...pending]) send(path, text);
      pending.clear();
    },
    dispose() {
      stopTimer();
      pending.clear();
    },
  };
}

/**
 * A run that ended without reporting its cost is charged by the one rule (`failedRunCost`, Z-fix3): killed, timed out
 * or crashed before its result → its whole `--max-budget-usd`; a failure that spends nothing → $0. A reported cost
 * stands. Without a limit there is nothing to charge.
 */
function charged(err: unknown, maxBudgetUsd: number | undefined): unknown {
  if (!(err instanceof ProviderError) || err.costUsd !== undefined || maxBudgetUsd === undefined) {
    return err;
  }
  return err.withCost(failedRunCost(err, maxBudgetUsd));
}

function execute(
  exe: ClaudeExecutable,
  args: string[],
  cwd: string,
  req: AgentRunRequest<unknown>,
  env: NodeJS.ProcessEnv,
): Promise<Parsed> {
  return new Promise<Parsed>((resolve, reject) => {
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    let progress: ProgressFeed | undefined;
    const cleanup = () => {
      if (timer !== undefined) clearTimeout(timer);
      progress?.dispose();
      req.signal?.removeEventListener("abort", onAbort);
    };
    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    let child: ChildProcess;
    try {
      child = spawn(exe.command, [...exe.argsPrefix, ...args], {
        cwd,
        shell: false,
        env,
        windowsHide: true,
        detached: !isWin,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (e) {
      // Node's own message can quote an env value (e.g. a NUL byte in a secret), so report only
      // the error code, never `e.message`.
      const code =
        e instanceof Error && "code" in e ? String((e as { code: unknown }).code) : "error";
      fail(notInstalled(`spawn failed: ${code} (command: ${exe.command})`));
      return;
    }
    const { stdin, stdout, stderr } = child;
    if (!stdin || !stdout || !stderr) {
      fail(new ProviderError("exited", "Claude process has no stdio"));
      return;
    }

    let exitSignal: NodeJS.Signals | null = null;
    const closed = new Promise<number | null>((r) =>
      child.once("close", (code, signal) => {
        exitSignal = signal;
        r(code);
      }),
    );
    /** How the process ended, for a crash's message (Z-L1c: a live run's crash must be diagnosable). */
    const ended = (code: number | null) =>
      `code ${code ?? "unknown"}${exitSignal ? `, signal ${exitSignal}` : ""}`;
    let stderrTail = "";
    const tail = () => stderrTail.trim() || undefined;
    const describe = (...parts: (string | undefined)[]) =>
      parts.filter((p) => p !== undefined && p !== "").join(" | ") || undefined;

    const stopWith = (err: ProviderError) => {
      if (settled) return;
      settled = true;
      cleanup();
      const grace = new Promise((r) => setTimeout(r, KILL_GRACE_MS).unref());
      void killTree(child)
        .then(() => Promise.race([closed, grace]))
        .then(() => reject(charged(err, req.maxBudgetUsd)));
    };
    // Declared as a function so cleanup() can reference it before this point.
    function onAbort() {
      stopWith(new ProviderError("cancelled", "Run cancelled"));
    }
    req.signal?.addEventListener("abort", onAbort, { once: true });
    if (req.timeoutMs !== undefined) {
      const ms = req.timeoutMs;
      timer = setTimeout(
        () => stopWith(new ProviderError("timeout", `Claude did not finish within ${ms} ms`)),
        ms,
      );
    }

    child.once("error", (e: NodeJS.ErrnoException) => {
      const detail = describe(`${e.message} (command: ${exe.command})`, tail());
      if (e.code === "ENOENT" || e.code === "EACCES" || e.code === "EINVAL") {
        fail(notInstalled(detail));
      } else {
        fail(new ProviderError("exited", "Claude process failed", detail));
      }
    });

    stderr.setEncoding("utf8");
    stderr.on("data", (d: string) => {
      stderrTail = (stderrTail + d).slice(-STDERR_TAIL);
    });

    stdin.on("error", () => {}); // EPIPE when the CLI exits before reading stdin; reported via exit
    stdin.end(req.prompt, "utf8");

    const onEvent = (e: ProviderEvent) => {
      if (settled) return;
      try {
        req.onEvent?.(e);
      } catch {
        // a throwing consumer must not stop draining stdout
      }
    };
    const notify = (fn: (() => void) | undefined) => {
      if (settled || fn === undefined) return;
      try {
        fn();
      } catch {
        // a throwing consumer must not stop draining stdout
      }
    };
    if (child.pid !== undefined) {
      const { pid } = child;
      const startedAt = Date.now();
      const onSpawn = req.onSpawn;
      if (onSpawn !== undefined) notify(() => onSpawn(pid, startedAt));
    }
    const onProgress = req.onProgress;
    if (onProgress !== undefined) {
      progress = createProgressFeed(
        (path, text) => notify(() => onProgress(path, text)),
        req.progressIntervalMs,
      );
    }
    const feed = progress;
    const onInit = req.onInit;
    const onLine =
      feed === undefined && onInit === undefined
        ? undefined
        : (line: string) => {
            feed?.line(line);
            if (onInit !== undefined) initFromLine(line, (init) => notify(() => onInit(init)));
          };
    const lines = createInterface({ input: stdout, crlfDelay: Number.POSITIVE_INFINITY });
    const parsed = parseClaudeStream(
      tapLines(lines, () => notify(req.onActivity), onLine, feed && (() => feed.end())),
      onEvent,
    ).then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    );

    void closed.then(() => reapGroup(child));

    void Promise.all([parsed, closed]).then(([p, code]) => {
      if (settled) return;
      if (p.ok) {
        settled = true;
        cleanup();
        resolve(p.value);
      } else if (
        p.error instanceof ProviderError &&
        p.error.kind === "bad-output" &&
        p.error.message !== SCHEMA_FAILURE.retriesExhausted &&
        code !== 0
      ) {
        fail(
          charged(
            new ProviderError("exited", `Claude exited with ${ended(code)}`, tail()),
            req.maxBudgetUsd,
          ),
        );
      } else if (p.error instanceof ProviderError && p.error.kind === "exited") {
        fail(
          charged(
            new ProviderError("exited", p.error.message, describe(p.error.detail, tail())).withCost(
              p.error.costUsd,
            ),
            req.maxBudgetUsd,
          ),
        );
      } else {
        fail(charged(p.error, req.maxBudgetUsd));
      }
    });
  });
}

export class ClaudeProvider implements AgentProvider {
  readonly id = "claude" as const;
  readonly #executable: string | undefined;
  readonly #authLimits: AuthLimits;
  readonly #usageTimeoutMs: number | undefined;
  /** Set only for an account-scoped provider; a plain `new ClaudeProvider()` keeps today's env. */
  readonly #account: { env: Record<string, string>; configDir: string | undefined } | undefined;

  /**
   * `executable` overrides PATH lookup and well-known locations. Precedence for the binary:
   * env `CE_CLAUDE_PATH` (non-empty; dev/e2e fakes) > `executable` > PATH > well-known locations.
   * `env` and `configDir` are the account's: they are merged over the allowlisted process env
   * (see `mergeAccountEnv`). Their values are never logged or put in an error.
   */
  constructor(
    opts: {
      executable?: string;
      env?: Record<string, string>;
      configDir?: string;
      /** Test seam: shorter auth timeouts. */
      authLimits?: Partial<AuthLimits>;
      /** Test seam: shorter usage-probe timeout (default 15 s). */
      usageTimeoutMs?: number;
    } = {},
  ) {
    this.#executable = opts.executable;
    this.#authLimits = { ...DEFAULT_AUTH_LIMITS, ...opts.authLimits };
    this.#usageTimeoutMs = opts.usageTimeoutMs;
    this.#account =
      opts.env === undefined && opts.configDir === undefined
        ? undefined
        : { env: { ...opts.env }, configDir: opts.configDir };
  }

  #envOverride(): string | undefined {
    const v = process.env.CE_CLAUDE_PATH;
    return v === undefined || v === "" ? undefined : v;
  }

  /** `extra` is a run's own env: it goes through the same merge (and deny rules) as the account's. */
  #childEnv(extra?: Record<string, string>): NodeJS.ProcessEnv {
    const base = childEnv(process.env);
    if (this.#account === undefined && extra === undefined) return base;
    // A plain provider keeps the process's CLAUDE_CONFIG_DIR, which mergeAccountEnv would otherwise drop.
    const processConfigDir = Object.entries(base).find(
      ([k]) => k.toUpperCase() === "CLAUDE_CONFIG_DIR",
    )?.[1];
    const account = this.#account ?? { env: {}, configDir: processConfigDir };
    return mergeAccountEnv(base, {
      env: { ...account.env, ...extra },
      configDir: account.configDir,
    });
  }

  #resolve(): Promise<ClaudeExecutable | null> {
    // With CE_CLAUDE_PATH set, resolve() reads it itself, so pass no override.
    const override = this.#envOverride() === undefined ? this.#executable : undefined;
    return resolveClaudeExecutable(override === undefined ? {} : { override });
  }

  async detect(): Promise<ProviderStatus> {
    const exe = await this.#resolve();
    if (!exe) return { installed: false };
    const exePath = exe.argsPrefix[0] ?? exe.command;
    const stdout = await new Promise<string | undefined>((resolve) => {
      execFile(
        exe.command,
        [...exe.argsPrefix, "--version"],
        { shell: false, windowsHide: true, timeout: VERSION_TIMEOUT_MS, encoding: "utf8" },
        (err, out) => resolve(err ? undefined : out),
      );
    });
    if (stdout === undefined) return { installed: false, path: exePath };
    const version = /(\d+\.\d+\.\d+(?:[-+][\w.]+)?)/.exec(stdout)?.[1];
    return { installed: true, ...(version !== undefined && { version }), path: exePath };
  }

  async #authRuntime(): Promise<AuthRuntime | null> {
    const exe = await this.#resolve();
    if (!exe) return null;
    return {
      exe,
      env: this.#childEnv(),
      configDir: this.#account?.configDir,
      killTree,
      reapGroup,
    };
  }

  /** `claude auth status --json` for this account; never throws. */
  async authStatus(): Promise<AccountStatus> {
    const rt = await this.#authRuntime();
    if (!rt) return { installed: false, checkedAt: Date.now() };
    const [status, detected] = await Promise.all([
      readAuthStatus(rt, this.#authLimits),
      this.detect().catch(() => undefined),
    ]);
    if (!status.installed) return status;
    return {
      ...status,
      ...(detected?.version !== undefined && { version: detected.version }),
      ...(detected?.path !== undefined && { path: detected.path }),
    };
  }

  /**
   * This account's usage windows via the CLI's `get_usage` control request (no model call; the CLI keeps the
   * tokens). Never throws: any failure is reported as `unavailable`.
   */
  async usage(): Promise<ClaudeUsageResult> {
    try {
      const rt = await this.#authRuntime();
      if (!rt) return unavailableUsage("not-installed");
      return await readClaudeUsage(rt, {
        ...(this.#usageTimeoutMs !== undefined && { timeoutMs: this.#usageTimeoutMs }),
      });
    } catch {
      return unavailableUsage("probe-failed");
    }
  }

  /**
   * Headless `claude auth login`. Reports progress (without the account id, which the caller adds) and
   * resolves after the terminal state (`signed-in`, `failed` or `canceled`). Never rejects.
   */
  async signIn(
    method: SignInMethod,
    onProgress: (update: SignInUpdate) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    const rt = await this.#authRuntime();
    if (!rt) {
      try {
        onProgress({ state: "failed", error: "Claude Code was not found." });
      } catch {
        // a throwing consumer is the consumer's problem
      }
      return;
    }
    await runSignIn(rt, method, onProgress, signal, this.#authLimits);
  }

  /** `claude auth logout` for this account. */
  async signOut(): Promise<{ ok: boolean; error?: string }> {
    const rt = await this.#authRuntime();
    if (!rt) return { ok: false, error: "Claude Code was not found." };
    return runSignOut(rt, this.#authLimits);
  }

  async run<T>(req: AgentRunRequest<T>): Promise<AgentRunResult<T>> {
    if (req.signal?.aborted) throw new ProviderError("cancelled", "Run cancelled");
    const workKey = req.workKey === undefined ? undefined : checkWorkKey(req.workKey);
    const exe = await this.#resolve();
    if (!exe) {
      const wanted = this.#envOverride() ?? this.#executable;
      throw wanted
        ? notInstalled(
            "Check CE_CLAUDE_PATH",
            `Claude Code was not found at ${path.resolve(wanted)}`,
          )
        : notInstalled("Install Claude Code or set CE_CLAUDE_PATH");
    }
    checkMcpUrls(req.mcpConfig); // before anything is written
    const secrets = mcpSecrets(req.mcpConfig);
    // The MCP config may hold a bearer token: it lives in its own private temp dir for this run only.
    let mcpDir: string | undefined;
    try {
      let mcpConfigPath: string | undefined;
      if (req.mcpConfig !== undefined) {
        mcpDir = await mkdtemp(path.join(tmpdir(), "ce-mcp-"));
        mcpConfigPath = path.join(mcpDir, "mcp.json");
        await writeFile(mcpConfigPath, JSON.stringify({ mcpServers: req.mcpConfig.servers }), {
          encoding: "utf8",
          mode: 0o600,
        });
      }
      return await this.#runIn(exe, req, workKey, mcpConfigPath);
    } catch (e) {
      throw redactError(e, secrets);
    } finally {
      if (mcpDir !== undefined) {
        await rm(mcpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(
          () => {},
        );
      }
    }
  }

  async #runIn<T>(
    exe: ClaudeExecutable,
    req: AgentRunRequest<T>,
    workKey: string | undefined,
    mcpConfigPath: string | undefined,
  ): Promise<AgentRunResult<T>> {
    const args = buildClaudeArgs({
      jsonSchema: toCliJsonSchema(req.output),
      systemPromptFile: await promptFile(req.systemPrompt),
      ...(req.model !== undefined && { model: req.model }),
      ...(req.tools !== undefined && { tools: req.tools }),
      ...(req.maxTurns !== undefined && { maxTurns: req.maxTurns }),
      ...(req.maxBudgetUsd !== undefined && { maxBudgetUsd: req.maxBudgetUsd }),
      ...(req.pluginDirs !== undefined && { pluginDirs: req.pluginDirs }),
      ...(req.allowedTools !== undefined && { allowedTools: req.allowedTools }),
      ...(req.permissionMode !== undefined && { permissionMode: req.permissionMode }),
      ...(req.settingSources !== undefined && { settingSources: req.settingSources }),
      ...(req.strictMcpConfig !== undefined && { strictMcpConfig: req.strictMcpConfig }),
      ...(mcpConfigPath !== undefined && { mcpConfigPath }),
    });

    const stable = workKey !== undefined && Object.keys(req.files ?? {}).length === 0;
    const dir = stable
      ? await stableDir(workKey)
      : await mkdtemp(path.join(tmpdir(), "ce-claude-"));
    try {
      await writeFiles(dir, req.files);
      const r = await execute(exe, args, dir, req, this.#childEnv(req.env));
      const checked = req.output.safeParse(r.structured);
      if (!checked.success) {
        throw new ProviderError(
          "bad-output",
          SCHEMA_FAILURE.shapeMismatch,
          z.prettifyError(checked.error),
          undefined,
          r.costUsd,
        );
      }
      return {
        output: checked.data,
        ...(r.costUsd !== undefined && { costUsd: r.costUsd }),
        ...(r.usage !== undefined && { usage: r.usage }),
        durationMs: r.durationMs,
      };
    } finally {
      // A stable dir is kept so the prompt cache keeps hitting.
      if (!stable) {
        await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(
          () => {},
        );
      }
    }
  }
}
