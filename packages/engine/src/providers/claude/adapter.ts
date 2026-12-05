import { type ChildProcess, execFile, spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import {
  type AgentProvider,
  type AgentRunRequest,
  type AgentRunResult,
  ProviderError,
  type ProviderEvent,
  type ProviderStatus,
} from "@ce/contracts";
import { z } from "zod";
import { buildClaudeArgs } from "./args";
import { type ClaudeExecutable, resolveClaudeExecutable } from "./resolve";
import { toCliJsonSchema } from "./schema";
import { parseClaudeStream } from "./stream";

const isWin = process.platform === "win32";
const STDERR_TAIL = 4000;
const KILL_GRACE_MS = 1500;
const VERSION_TIMEOUT_MS = 10_000;

type Parsed = Awaited<ReturnType<typeof parseClaudeStream>>;

const notInstalled = (detail?: string) =>
  new ProviderError("not-installed", "Claude Code was not found", detail);

/** Kills the child and everything it spawned. Resolves once the kill command has run. */
function killTree(child: ChildProcess): Promise<void> {
  const pid = child.pid;
  if (pid === undefined) return Promise.resolve();
  if (!isWin) {
    try {
      process.kill(-pid, "SIGKILL"); // detached → the child leads its own process group
    } catch {
      child.kill("SIGKILL");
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
      child.kill();
      resolve();
    });
    k.once("close", () => resolve());
  });
}

async function writeFiles(dir: string, files: Record<string, string> | undefined): Promise<void> {
  for (const [name, content] of Object.entries(files ?? {})) {
    const target = path.resolve(dir, name);
    const rel = path.relative(dir, target);
    if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) {
      throw new Error(`File path "${name}" resolves outside the run directory`);
    }
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content, "utf8");
  }
}

function execute(
  exe: ClaudeExecutable,
  args: string[],
  cwd: string,
  req: AgentRunRequest<unknown>,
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
        windowsHide: true,
        detached: !isWin,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (e) {
      fail(notInstalled(e instanceof Error ? e.message : String(e)));
      return;
    }
    const { stdin, stdout, stderr } = child;
    if (!stdin || !stdout || !stderr) {
      fail(new ProviderError("exited", "Claude process has no stdio"));
      return;
    }

    const closed = new Promise<number | null>((r) => child.once("close", (code) => r(code)));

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
      if (e.code === "ENOENT" || e.code === "EACCES" || e.code === "EINVAL") {
        fail(notInstalled(e.message));
      } else {
        fail(new ProviderError("exited", "Claude process failed", e.message));
      }
    });

    let stderrTail = "";
    stderr.setEncoding("utf8");
    stderr.on("data", (d: string) => {
      stderrTail = (stderrTail + d).slice(-STDERR_TAIL);
    });

    stdin.on("error", () => {}); // EPIPE when the CLI exits before reading stdin; reported via exit
    stdin.end(req.prompt, "utf8");

    const onEvent = (e: ProviderEvent) => {
      if (!settled) req.onEvent?.(e);
    };
    const parsed = parseClaudeStream(
      createInterface({ input: stdout, crlfDelay: Number.POSITIVE_INFINITY }),
      onEvent,
    ).then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    );

    void Promise.all([parsed, closed]).then(([p, code]) => {
      if (settled) return;
      if (p.ok) {
        settled = true;
        cleanup();
        resolve(p.value);
      } else if (p.error instanceof ProviderError && p.error.kind === "bad-output" && code !== 0) {
        const detail = stderrTail.trim();
        fail(
          new ProviderError(
            "exited",
            `Claude exited with code ${code ?? "unknown"}`,
            detail === "" ? undefined : detail,
          ),
        );
      } else {
        fail(p.error);
      }
    });
  });
}

export class ClaudeProvider implements AgentProvider {
  readonly id = "claude" as const;
  readonly #executable: string | undefined;

  /** `executable` overrides env CE_CLAUDE_PATH and PATH lookup. */
  constructor(opts: { executable?: string } = {}) {
    this.#executable = opts.executable;
  }

  #resolve(): Promise<ClaudeExecutable | null> {
    return resolveClaudeExecutable(
      this.#executable === undefined ? {} : { override: this.#executable },
    );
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

  async run<T>(req: AgentRunRequest<T>): Promise<AgentRunResult<T>> {
    if (req.signal?.aborted) throw new ProviderError("cancelled", "Run cancelled");
    const exe = await this.#resolve();
    if (!exe) throw notInstalled("Install Claude Code or set CE_CLAUDE_PATH");
    const args = buildClaudeArgs({
      jsonSchema: toCliJsonSchema(req.output),
      systemPrompt: req.systemPrompt,
      ...(req.model !== undefined && { model: req.model }),
      ...(req.tools !== undefined && { tools: req.tools }),
    });

    const dir = await mkdtemp(path.join(tmpdir(), "ce-claude-"));
    try {
      await writeFiles(dir, req.files);
      const r = await execute(exe, args, dir, req);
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
        durationMs: r.durationMs,
      };
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(
        () => {},
      );
    }
  }
}
