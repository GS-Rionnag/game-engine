import { ProviderError, type ProviderEvent } from "@ce/contracts";

type Json = Record<string, unknown>;

const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === "number" ? v : undefined);

const AUTH_RE =
  /invalid api key|\/login|not logged in|log in|sign in|authentication|unauthorized|401/i;
const RATE_RE = /rate.?limit|limit reached|usage limit|429|overloaded_quota/i;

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

export async function parseClaudeStream(
  lines: AsyncIterable<string>,
  onEvent?: (e: ProviderEvent) => void,
): Promise<{ structured: unknown; costUsd?: number; durationMs: number }> {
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
      if (msg.event.type === "content_block_delta" && delta?.type === "text_delta") {
        const text = str(delta.text);
        if (text !== undefined) onEvent?.({ type: "text-delta", text });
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

  if (result.is_error === true) {
    const text = str(result.result) ?? str(result.subtype) ?? "Claude reported an error";
    if (rejected || RATE_RE.test(text)) {
      throw new ProviderError("rate-limited", text, undefined, rejectedResetsAt);
    }
    if (AUTH_RE.test(text)) throw new ProviderError("not-signed-in", text);
    throw new ProviderError("exited", text);
  }

  if (result.structured_output === undefined) {
    throw new ProviderError("bad-output", "Claude result has no structured_output");
  }
  const costUsd = num(result.total_cost_usd);
  return {
    structured: result.structured_output,
    ...(costUsd !== undefined && { costUsd }),
    durationMs: num(result.duration_ms) ?? 0,
  };
}
