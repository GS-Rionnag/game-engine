import { type AgentRunResult, ProviderError, type ProviderEvent } from "@ce/contracts";

type Json = Record<string, unknown>;

const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === "number" ? v : undefined);

/**
 * The `bad-output` messages of a schema failure (R1 A7, S1 rows 5a/5c): the CLI ended without a valid structured
 * output after its own schema retries, or the adapter's zod check refused the one it gave. The executor may retry these once; every other error it never retries.
 */
export const SCHEMA_FAILURE = {
  noStructuredOutput: "Claude result has no structured_output",
  retriesExhausted: "Claude ran out of structured output retries",
  /** The CLI accepted the output, but the zod schema (stricter than its JSON Schema) refused it. */
  shapeMismatch: "Claude output did not match the expected shape",
} as const;

// Text fallbacks, used only when the result carries no structured error fields.
const AUTH_RE =
  /invalid api key|please run \/login|not logged in|failed to authenticate|authentication[_ ]error|\bunauthorized\b|api error: 401\b/i;
const RATE_RE =
  /rate.?limit|limit reached|usage limit|overloaded_quota|api error: 429\b|too many requests/i;
const OVERLOADED_RE = /overloaded_error|api error: 5\d\d\b|\boverloaded\b/i;

function rateLimitEvent(info: Json): ProviderEvent {
  const window = str(info.rateLimitType);
  const windows = isObj(info.unifiedWindows) ? info.unifiedWindows : undefined;
  const w = window !== undefined && windows && isObj(windows[window]) ? windows[window] : undefined;
  const utilization = isObj(w) ? num(w.utilization) : undefined;
  const resetsAt = num(info.resetsAt);
  return {
    type: "rate-limit",
    status: str(info.status) ?? "unknown",
    ...(window !== undefined && { window }),
    ...(utilization !== undefined && { utilization }),
    ...(resetsAt !== undefined && { resetsAt }),
  };
}

export type ClaudeUsage = NonNullable<AgentRunResult<unknown>["usage"]>;

/** Token counts from the result's `usage`; undefined when it reports none. */
function readUsage(raw: unknown): ClaudeUsage | undefined {
  if (!isObj(raw)) return undefined;
  const fields = {
    inputTokens: num(raw.input_tokens),
    outputTokens: num(raw.output_tokens),
    cacheReadTokens: num(raw.cache_read_input_tokens),
    cacheCreationTokens: num(raw.cache_creation_input_tokens),
  };
  const present = Object.entries(fields).filter(([, v]) => v !== undefined);
  return present.length > 0 ? (Object.fromEntries(present) as ClaudeUsage) : undefined;
}

export async function parseClaudeStream(
  lines: AsyncIterable<string>,
  onEvent?: (e: ProviderEvent) => void,
): Promise<{ structured: unknown; costUsd?: number; usage?: ClaudeUsage; durationMs: number }> {
  let result: Json | undefined;
  let rejectedResetsAt: number | undefined;
  let rejected = false;

  for await (const raw of lines) {
    const line = raw.trim();
    if (line === "") continue;
    let msg: unknown;
    try {
      msg = JSON.parse(line);
    } catch {
      continue; // partial / garbled line; absence of a result line is reported below
    }
    if (!isObj(msg)) continue;

    if (msg.type === "stream_event" && isObj(msg.event)) {
      const delta = isObj(msg.event.delta) ? msg.event.delta : undefined;
      if (msg.event.type === "content_block_delta") {
        // With --json-schema the answer itself streams as partial tool-input JSON.
        const text =
          delta?.type === "text_delta"
            ? str(delta.text)
            : delta?.type === "input_json_delta"
              ? str(delta.partial_json)
              : undefined;
        if (text !== undefined && text !== "") onEvent?.({ type: "text-delta", text });
      }
    } else if (
      msg.type === "assistant" &&
      isObj(msg.message) &&
      Array.isArray(msg.message.content)
    ) {
      for (const block of msg.message.content) {
        if (isObj(block) && block.type === "tool_use") {
          const name = str(block.name);
          if (name !== undefined && name !== "StructuredOutput") onEvent?.({ type: "tool", name });
        }
      }
    } else if (msg.type === "rate_limit_event" && isObj(msg.rate_limit_info)) {
      const info = msg.rate_limit_info;
      if (info.status === "rejected") {
        rejected = true;
        rejectedResetsAt = num(info.resetsAt);
      }
      onEvent?.(rateLimitEvent(info));
    } else if (msg.type === "result") {
      result = msg;
    }
  }

  if (result === undefined) {
    throw new ProviderError("bad-output", "Claude stream ended without a result");
  }

  try {
    checkResult(result, rejected, rejectedResetsAt);
  } catch (e) {
    // A failed run still cost what the CLI reports: the executor counts it (R1 A7 budget cap).
    throw e instanceof ProviderError ? e.withCost(num(result.total_cost_usd)) : e;
  }
  const costUsd = num(result.total_cost_usd);
  const usage = readUsage(result.usage);
  return {
    structured: result.structured_output,
    ...(costUsd !== undefined && { costUsd }),
    ...(usage !== undefined && { usage }),
    durationMs: num(result.duration_ms) ?? 0,
  };
}

/** Throws the `ProviderError` a result that is not a success with a structured output means. */
function checkResult(
  result: Record<string, unknown>,
  rejected: boolean,
  rejectedResetsAt: number | undefined,
): void {
  // The CLI's own structured-output retry limit (S1 row 5c): a schema failure, whatever `is_error` and the exit say.
  if (result.subtype === "error_max_structured_output_retries") {
    throw new ProviderError("bad-output", SCHEMA_FAILURE.retriesExhausted);
  }

  if (result.is_error === true) {
    const errors = Array.isArray(result.errors)
      ? result.errors.filter((x): x is string => typeof x === "string")
      : [];
    const text =
      str(result.result) ??
      (errors.length > 0 ? errors.join("; ") : undefined) ??
      str(result.subtype) ??
      "Claude reported an error";
    const status = num(result.api_error_status);
    const type = str(result.api_error_type);
    const structured =
      status !== undefined || type !== undefined || result.terminal_reason !== undefined;
    if (status === 401 || status === 403 || type === "authentication_error") {
      throw new ProviderError("not-signed-in", text);
    }
    if (rejected || status === 429) {
      throw new ProviderError("rate-limited", text, undefined, rejectedResetsAt);
    }
    if (type === "overloaded_error" || (status !== undefined && status >= 500 && status <= 599)) {
      throw new ProviderError("overloaded", text);
    }
    if (!structured) {
      if (RATE_RE.test(text)) throw new ProviderError("rate-limited", text);
      if (OVERLOADED_RE.test(text)) throw new ProviderError("overloaded", text);
      if (AUTH_RE.test(text)) throw new ProviderError("not-signed-in", text);
    }
    throw new ProviderError("exited", text);
  }

  if (result.structured_output === undefined) {
    // Only a `success` with no output is a schema failure (S1 row 5a); any other ending (a turn or budget stop that
    // was not flagged `is_error`) is a stop, never retried as a bad report.
    if (str(result.subtype) !== "success") {
      throw new ProviderError(
        "exited",
        str(result.subtype) ?? "Claude ended without a result subtype",
      );
    }
    throw new ProviderError("bad-output", SCHEMA_FAILURE.noStructuredOutput);
  }
}
