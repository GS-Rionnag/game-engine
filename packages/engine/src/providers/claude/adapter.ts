import { type ChildProcess, execFile, spawn } from "node:child_process";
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
  type ProviderStatus,
  type SignInMethod,
} from "@ce/contracts";
import { z } from "zod";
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
import { type ClaudeExecutable, resolveClaudeExecutable } from "./resolve";
import { toCliJsonSchema } from "./schema";
import { parseClaudeStream } from "./stream";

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

/** Passes lines through, calling `tap` for each non-blank one (any stdout line is a sign of life). */
async function* tapLines(lines: AsyncIterable<string>, tap: () => void): AsyncGenerator<string> {
  for await (const line of lines) {
    if (line.trim() !== "") tap();
    yield line;
  }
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
    const cleanup = () => {
      if (timer !== undefined) clearTimeout(timer);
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

    const closed = new Promise<number | null>((r) => child.once("close", (code) => r(code)));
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
        .then(() => reject(err));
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
    const lines = createInterface({ input: stdout, crlfDelay: Number.POSITIVE_INFINITY });
    const parsed = parseClaudeStream(
      tapLines(lines, () => notify(req.onActivity)),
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
      } else if (p.error instanceof ProviderError && p.error.kind === "bad-output" && code !== 0) {
        fail(new ProviderError("exited", `Claude exited with code ${code ?? "unknown"}`, tail()));
      } else if (p.error instanceof ProviderError && p.error.kind === "exited") {
        fail(new ProviderError("exited", p.error.message, describe(p.error.detail, tail())));
      } else {
        fail(p.error);
      }
    });
  });
}

export class ClaudeProvider implements AgentProvider {
  readonly id = "claude" as const;
  readonly #executable: string | undefined;
  readonly #authLimits: AuthLimits;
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
    } = {},
  ) {
    this.#executable = opts.executable;
    this.#authLimits = { ...DEFAULT_AUTH_LIMITS, ...opts.authLimits };
    this.#account =
      opts.env === undefined && opts.configDir === undefined
        ? undefined
        : { env: { ...opts.env }, configDir: opts.configDir };
  }

  #envOverride(): string | undefined {
    const v = process.env.CE_CLAUDE_PATH;
    return v === undefined || v === "" ? undefined : v;
  }

  #childEnv(): NodeJS.ProcessEnv {
    const base = childEnv(process.env);
    return this.#account === undefined ? base : mergeAccountEnv(base, this.#account);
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
    const args = buildClaudeArgs({
      jsonSchema: toCliJsonSchema(req.output),
      systemPrompt: req.systemPrompt,
      ...(req.model !== undefined && { model: req.model }),
      ...(req.tools !== undefined && { tools: req.tools }),
      ...(req.maxTurns !== undefined && { maxTurns: req.maxTurns }),
      ...(req.maxBudgetUsd !== undefined && { maxBudgetUsd: req.maxBudgetUsd }),
    });

    const stable = workKey !== undefined && Object.keys(req.files ?? {}).length === 0;
    const dir = stable
      ? await stableDir(workKey)
      : await mkdtemp(path.join(tmpdir(), "ce-claude-"));
    try {
      await writeFiles(dir, req.files);
      const r = await execute(exe, args, dir, req, this.#childEnv());
      const checked = req.output.safeParse(r.structured);
      if (!checked.success) {
        throw new ProviderError(
          "bad-output",
          "Claude output did not match the expected shape",
          z.prettifyError(checked.error),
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
