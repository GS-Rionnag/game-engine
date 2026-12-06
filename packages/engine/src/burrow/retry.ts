/**
 * The typed retry table (design spec §4.5). Pure: given an error a bot run rejected with and how many
 * attempts have failed so far, decide what the engine does next. Reasons are plain words, never raw
 * stderr or provider messages.
 *
 * `attempt` is 1-based: the number of the attempt that just failed (the first failure is `1`).
 */
import type { ProviderErrorKind } from "@ce/contracts";
import type { RetryKind } from "./types";

/** Backoff for overloaded / 5xx / crash: `min(10 s · 2^(attempt−1), 120 s)`. */
const BACKOFF_BASE_MS = 10_000;
const BACKOFF_CAP_MS = 120_000;

/**
 * Overloaded / 5xx / crash retry while `attempt ≤ 3` (three retries, so up to four runs), then fail.
 * Delays are therefore 10 s, 20 s, 40 s; the 120 s cap only bites if this limit is raised.
 */
export const MAX_BACKOFF_RETRIES = 3;
/** A hung run (watchdog or provider timeout) is retried while `attempt ≤ 2`, then goes to the Director. */
export const MAX_WATCHDOG_RETRIES = 2;

/** What the engine does with a failed run. */
export type RetryDecision =
  | { action: "retry"; kind: RetryKind; delayMs: number }
  | { action: "pause"; reason: "quota" | "auth"; resumesAt?: number }
  | { action: "to-director"; reason: string }
  | { action: "fail"; reason: string };

/** Thrown (or used as the rejection) by the engine when the inactivity watchdog killed a run. */
export class WatchdogError extends Error {
  constructor(message = "The run showed no activity and was stopped.") {
    super(message);
    this.name = "WatchdogError";
  }
}

/** Backoff before retry number `attempt` (1-based): `min(10 s · 2^(attempt−1), 120 s)`. */
export function backoffMs(attempt: number): number {
  const n = Math.max(1, Math.floor(attempt));
  return Math.min(BACKOFF_BASE_MS * 2 ** (n - 1), BACKOFF_CAP_MS);
}

/**
 * The one seconds→ms conversion in the Burrow: `ProviderError.resetsAt` is epoch SECONDS (the
 * CLI's `rate_limit_info.resetsAt`, kept as-is for the contract and the desktop). Everything
 * downstream (`resumesAt`, quota, timers) is epoch milliseconds.
 */
function toResumesAtMs(resetsAtSeconds: number): number {
  return resetsAtSeconds * 1000;
}

interface ErrorLike {
  name?: unknown;
  kind?: unknown;
  resetsAt?: unknown;
}

function asErrorLike(err: unknown): ErrorLike | undefined {
  return typeof err === "object" && err !== null ? (err as ErrorLike) : undefined;
}

function retryWithBackoff(kind: RetryKind, attempt: number, what: string): RetryDecision {
  if (attempt <= MAX_BACKOFF_RETRIES) return { action: "retry", kind, delayMs: backoffMs(attempt) };
  return { action: "fail", reason: `${what} kept failing after ${MAX_BACKOFF_RETRIES} retries.` };
}

function retryHung(attempt: number): RetryDecision {
  if (attempt <= MAX_WATCHDOG_RETRIES) return { action: "retry", kind: "watchdog", delayMs: 0 };
  return {
    action: "to-director",
    reason: `The run stopped responding ${attempt} times in a row.`,
  };
}

/**
 * The table, keyed by every `ProviderErrorKind` (a new kind fails the typecheck until mapped):
 *
 * | error | decision |
 * |---|---|
 * | `overloaded` (529 / 5xx) | retry `overloaded`, backoff, ≤ 3 retries, then fail |
 * | `exited` (crash) | retry `crash`, backoff, ≤ 3 retries, then fail |
 * | `timeout`, `WatchdogError` | retry `watchdog`, ≤ 2 retries, then to-director |
 * | `rate-limited` | pause the crew for `quota`, `resumesAt` when the error carries it |
 * | `not-signed-in` (auth loss) | pause the crew for `auth` |
 * | `not-installed` (Claude Code missing) | fail with a plain install reason (signing in can't fix it) |
 * | `bad-output` (schema-invalid, incl. success without `structured_output`) | to-director |
 * | `cancelled`, anything unknown | fail |
 */
const BY_KIND: Record<ProviderErrorKind, (err: ErrorLike, attempt: number) => RetryDecision> = {
  overloaded: (_e, attempt) =>
    retryWithBackoff("overloaded", attempt, "The AI service is busy and"),
  exited: (_e, attempt) => retryWithBackoff("crash", attempt, "The run crashed and"),
  timeout: (_e, attempt) => retryHung(attempt),
  "rate-limited": (e) => {
    const resetsAt = typeof e.resetsAt === "number" ? e.resetsAt : undefined;
    return {
      action: "pause",
      reason: "quota",
      ...(resetsAt !== undefined && { resumesAt: toResumesAtMs(resetsAt) }),
    };
  },
  "not-signed-in": () => ({ action: "pause", reason: "auth" }),
  "not-installed": () => ({
    action: "fail",
    reason: "Claude Code isn't installed. Install it, then try again.",
  }),
  "bad-output": () => ({
    action: "to-director",
    reason: "The bot's answer did not match the required format.",
  }),
  cancelled: () => ({ action: "fail", reason: "The run was cancelled." }),
};

const UNKNOWN: RetryDecision = { action: "fail", reason: "The run failed for an unknown reason." };

/** Decide what to do about a failed run. See the table on `BY_KIND`. */
export function classify(err: unknown, attempt: number): RetryDecision {
  const e = asErrorLike(err);
  if (e === undefined) return UNKNOWN;
  if (e.name === "WatchdogError") return retryHung(attempt);
  if (e.name === "AbortError") return BY_KIND.cancelled(e, attempt);
  if (typeof e.kind === "string" && Object.hasOwn(BY_KIND, e.kind)) {
    return BY_KIND[e.kind as ProviderErrorKind](e, attempt);
  }
  return UNKNOWN;
}
