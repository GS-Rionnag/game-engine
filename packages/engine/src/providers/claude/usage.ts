import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { createInterface } from "node:readline";
import type { AccountUsage, UsageUnavailableReason, UsageWindow } from "@ce/contracts";
import type { AuthRuntime } from "./auth";

/** What the probe knows; the host adds provider, account id and label. */
export type ClaudeUsageResult = Pick<
  AccountUsage,
  "checkedAt" | "windows" | "plan" | "unavailable"
>;

const isWin = process.platform === "win32";
const DEFAULT_TIMEOUT_MS = 15_000;
const KILL_GRACE_MS = 1500;
const EXIT_GRACE_MS = 2000;
const SESSION_MINS = 300;
const WEEK_MINS = 10_080;
const MAX_WINDOWS = 12;

/** Fixed strings only: probe output is account data and never reaches a message. */
const MESSAGES: Record<UsageUnavailableReason, string> = {
  "signed-out": "Sign in to see usage.",
  unsupported: "This account has no subscription usage limits.",
  "probe-failed": "Couldn't read usage from Claude Code.",
  offline: "Offline.",
  "not-installed": "Claude Code was not found.",
};

export function unavailableUsage(
  reason: UsageUnavailableReason,
  checkedAt: number = Date.now(),
  plan?: string,
): ClaudeUsageResult {
  return {
    checkedAt,
    windows: [],
    ...(plan !== undefined && { plan }),
    unavailable: { reason, message: MESSAGES[reason] },
  };
}

/** Never `--bare`: it disables the subscription login the probe relies on. */
export function buildUsageArgs(): string[] {
  return [
    "-p",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--verbose",
    "--setting-sources",
    "",
    "--no-session-persistence",
    "--tools",
    "",
    "--strict-mcp-config",
  ];
}

/** The one stdin line the probe sends (LF-terminated). */
export function buildUsageRequest(requestId: string): string {
  return `${JSON.stringify({
    type: "control_request",
    request_id: requestId,
    request: { subtype: "get_usage", skip_behaviors: true },
  })}\n`;
}

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const finite = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) ? v : undefined;
const nonEmpty = (v: unknown): string | undefined =>
  typeof v === "string" && v.trim() !== "" ? v.trim() : undefined;

const PLAN = /^[a-z0-9_-]{1,30}$/;

const slugify = (name: string, max: number): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, max);

/** "Max 20x" -> "max_20x"; undefined when nothing usable is left. */
function planOf(v: unknown): string | undefined {
  const name = nonEmpty(v);
  const slug = name === undefined ? undefined : slugify(name, 30);
  return slug !== undefined && PLAN.test(slug) ? slug : undefined;
}

const slugOf = (name: string): string => slugify(name, 40);

/** Cuts at a code point, never inside a surrogate pair. */
const truncate = (s: string, max: number): string => Array.from(s).slice(0, max).join("");

interface WindowBase {
  id: string;
  kind: UsageWindow["kind"];
  label: string;
  windowMins: number;
  modelName?: string;
}

/** One window from `{utilization, utilization_precise?, resets_at?}`; undefined when it has no usable number. */
function windowFrom(raw: unknown, base: WindowBase): UsageWindow | undefined {
  if (!isObj(raw)) return undefined;
  const used = finite(raw.utilization_precise) ?? finite(raw.utilization);
  if (used === undefined) return undefined;
  const resets = typeof raw.resets_at === "string" ? Date.parse(raw.resets_at) : Number.NaN;
  return {
    id: base.id,
    kind: base.kind,
    label: base.label,
    usedPercent: Math.min(100, Math.max(0, used)),
    ...(Number.isFinite(resets) && resets >= 0 && { resetsAt: Math.trunc(resets) }),
    windowMins: base.windowMins,
    ...(base.modelName !== undefined && { modelName: base.modelName }),
  };
}

/**
 * Maps the `get_usage` response body to the usage contract. Lenient: unknown fields are ignored and missing
 * pieces skipped. Never throws.
 */
export function parseUsageBody(body: unknown, checkedAt: number = Date.now()): ClaudeUsageResult {
  if (!isObj(body)) return unavailableUsage("probe-failed", checkedAt);
  const plan = planOf(body.subscription_type);
  const limits = isObj(body.rate_limits) ? body.rate_limits : undefined;
  // Neither the flag nor any limits: not a usage body at all.
  if (typeof body.rate_limits_available !== "boolean" && limits === undefined) {
    return unavailableUsage("probe-failed", checkedAt, plan);
  }
  const available =
    body.rate_limits_available === true ||
    (body.rate_limits_available === undefined && limits !== undefined);
  if (!available) {
    const signedOut = body.subscription_type === null || body.subscription_type === undefined;
    return unavailableUsage(signedOut ? "signed-out" : "unsupported", checkedAt, plan);
  }

  const windows: UsageWindow[] = [];
  const used = new Set<string>();
  const add = (w: UsageWindow | undefined): void => {
    if (w === undefined || windows.length >= MAX_WINDOWS) return;
    let id = w.id;
    for (let n = 2; used.has(id); n++) id = `${w.id}_${n}`.slice(0, 64);
    used.add(id);
    windows.push({ ...w, id });
  };
  add(
    windowFrom(limits?.five_hour, {
      id: "five_hour",
      kind: "session",
      label: "Session",
      windowMins: SESSION_MINS,
    }),
  );
  add(
    windowFrom(limits?.seven_day, {
      id: "seven_day",
      kind: "weekly",
      label: "Weekly",
      windowMins: WEEK_MINS,
    }),
  );
  const scoped = limits?.model_scoped ?? body.model_scoped;
  for (const entry of Array.isArray(scoped) ? scoped : []) {
    const name = isObj(entry) ? nonEmpty(entry.display_name) : undefined;
    if (name === undefined) continue;
    add(
      windowFrom(entry, {
        id: `seven_day_${slugOf(name) || "model"}`,
        kind: "weekly",
        label: truncate(`Weekly · ${name}`, 60),
        windowMins: WEEK_MINS,
        modelName: truncate(name, 40),
      }),
    );
  }
  if (windows.length === 0) return unavailableUsage("probe-failed", checkedAt, plan);
  return { checkedAt, windows, ...(plan !== undefined && { plan }) };
}

/** What the probe needs from the provider: the resolved CLI, its child env and the process killers. */
type UsageRuntime = Pick<AuthRuntime, "exe" | "env" | "killTree" | "reapGroup">;

/**
 * Asks the CLI for this account's usage with a `get_usage` control request (no model call; the CLI keeps the
 * tokens). Never throws and never logs or reports CLI output.
 */
export function readClaudeUsage(
  rt: UsageRuntime,
  opts: { timeoutMs?: number; requestId?: string } = {},
): Promise<ClaudeUsageResult> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const requestId = opts.requestId ?? randomUUID();
  return new Promise<ClaudeUsageResult>((resolve) => {
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const settle = (result: ClaudeUsageResult): boolean => {
      if (settled) return false;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      resolve(result);
      return true;
    };

    let child: ChildProcess;
    try {
      child = spawn(rt.exe.command, [...rt.exe.argsPrefix, ...buildUsageArgs()], {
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
      void rt.killTree(child);
      settle(unavailableUsage("probe-failed"));
      return;
    }

    /** Fails the probe, but only once the child is gone (or the grace ran out). */
    const abort = (): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      void rt
        .killTree(child)
        .then(() => Promise.race([closed, grace(KILL_GRACE_MS)]))
        .then(() => resolve(unavailableUsage("probe-failed")));
    };
    timer = setTimeout(abort, timeoutMs);

    child.once("error", () => {
      void rt.killTree(child);
      settle(unavailableUsage("probe-failed"));
    });
    child.once("close", () => {
      rt.reapGroup(child);
      settle(unavailableUsage("probe-failed")); // exited without the answer
    });
    stdin.on("error", () => {}); // EPIPE when the CLI exits first; reported via close
    stderr.on("data", () => {}); // drained, never kept or logged
    stdout.setEncoding("utf8");

    const onLine = (line: string): void => {
      if (settled || !line.includes("control_response")) return;
      let msg: unknown;
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }
      const response = isObj(msg) && msg.type === "control_response" ? msg.response : undefined;
      if (!isObj(response) || response.request_id !== requestId) return;
      const result =
        response.subtype === "success"
          ? parseUsageBody(response.response)
          : unavailableUsage("probe-failed");
      if (!settle(result)) return;
      // Done: close stdin so the CLI exits; if it lingers, kill it.
      stdin.end();
      void Promise.race([closed.then(() => true), grace(EXIT_GRACE_MS).then(() => false)]).then(
        (exited) => {
          if (!exited) void rt.killTree(child);
        },
      );
    };
    createInterface({ input: stdout, crlfDelay: Number.POSITIVE_INFINITY }).on("line", onLine);

    try {
      stdin.write(buildUsageRequest(requestId));
    } catch {
      abort();
    }
  });
}
