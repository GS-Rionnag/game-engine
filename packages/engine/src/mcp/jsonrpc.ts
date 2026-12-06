// JSON-RPC 2.0 parsing and response builders for the engine's loopback MCP server (WO12.W1).
// Pure and transport-free: no Node APIs, so it runs anywhere and the HTTP layer (W2) only moves bytes.

export const PARSE_ERROR = -32700;
export const INVALID_REQUEST = -32600;
export const METHOD_NOT_FOUND = -32601;
export const INVALID_PARAMS = -32602;
export const INTERNAL_ERROR = -32603;

/** Strict bounds. The HTTP layer enforces its own 2 MiB body cap while streaming; this is the second wall. */
export const JSONRPC_LIMITS = {
  messageBytes: 2 * 1024 * 1024,
  batch: 8,
  depth: 64,
  methodChars: 128,
  idChars: 256,
} as const;

export type RpcId = string | number;

export type RpcMessage =
  | { kind: "request"; id: RpcId; method: string; params: unknown }
  | { kind: "notification"; method: string; params: unknown }
  | { kind: "response"; id: RpcId };

export type RpcErrorResponse = {
  jsonrpc: "2.0";
  id: RpcId | null;
  error: { code: number; message: string; data?: unknown };
};
export type RpcResultResponse = { jsonrpc: "2.0"; id: RpcId; result: unknown };
export type RpcResponse = RpcErrorResponse | RpcResultResponse;

type ParsedItem = { ok: true; message: RpcMessage } | { ok: false; error: RpcErrorResponse };
export type ParsedBody =
  | { ok: true; batch: boolean; items: ParsedItem[] }
  | { ok: false; error: RpcErrorResponse };

export function errorResponse(
  id: RpcId | null,
  code: number,
  message: string,
  data?: unknown,
): RpcErrorResponse {
  const error: RpcErrorResponse["error"] = { code, message };
  if (data !== undefined) error.data = data;
  return { jsonrpc: "2.0", id, error };
}

export function resultResponse(id: RpcId, result: unknown): RpcResultResponse {
  return { jsonrpc: "2.0", id, result };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function validId(v: unknown): v is RpcId {
  if (typeof v === "string") return v.length <= JSONRPC_LIMITS.idChars;
  return typeof v === "number" && Number.isSafeInteger(v);
}

function tooDeep(root: unknown): boolean {
  const stack: [unknown, number][] = [[root, 1]];
  for (let top = stack.pop(); top !== undefined; top = stack.pop()) {
    const [value, depth] = top;
    if (typeof value !== "object" || value === null) continue;
    if (depth > JSONRPC_LIMITS.depth) return true;
    for (const child of Object.values(value)) stack.push([child, depth + 1]);
  }
  return false;
}

function bodyTooLarge(raw: string): boolean {
  const max = JSONRPC_LIMITS.messageBytes;
  if (raw.length > max) return true;
  // A UTF-16 unit is at most 3 UTF-8 bytes; only measure when that could matter.
  return raw.length * 3 > max && new TextEncoder().encode(raw).length > max;
}

function parseItem(value: unknown): ParsedItem {
  if (!isRecord(value)) {
    return { ok: false, error: errorResponse(null, INVALID_REQUEST, "Invalid Request") };
  }
  const echo: RpcId | null = validId(value.id) ? value.id : null;
  const bad = (code: number, message: string): ParsedItem => ({
    ok: false,
    error: errorResponse(echo, code, message),
  });
  if (value.jsonrpc !== "2.0" || tooDeep(value)) return bad(INVALID_REQUEST, "Invalid Request");

  if ("method" in value) {
    const { method, params } = value;
    if (
      typeof method !== "string" ||
      method.length === 0 ||
      method.length > JSONRPC_LIMITS.methodChars
    ) {
      return bad(INVALID_REQUEST, "Invalid Request");
    }
    const hasId = "id" in value;
    if (hasId && echo === null) return bad(INVALID_REQUEST, "Invalid Request");
    const paramsOk = params === undefined || isRecord(params);
    // A notification never gets a response, so bad params are dropped rather than answered.
    if (echo === null) {
      return {
        ok: true,
        message: { kind: "notification", method, params: paramsOk ? params : undefined },
      };
    }
    if (!paramsOk) return bad(INVALID_PARAMS, "Invalid params");
    return { ok: true, message: { kind: "request", id: echo, method, params } };
  }

  const hasResult = "result" in value;
  const hasError = "error" in value;
  if (echo === null || hasResult === hasError) return bad(INVALID_REQUEST, "Invalid Request");
  return { ok: true, message: { kind: "response", id: echo } };
}

/**
 * Parse one POST body. `allowBatch` is the caller's decision (MCP allows batches only under 2025-03-26).
 * Item errors are per item; a body that cannot be parsed at all is one error with a null id.
 */
export function parseBody(raw: string, opts: { allowBatch: boolean }): ParsedBody {
  if (bodyTooLarge(raw)) {
    return { ok: false, error: errorResponse(null, INVALID_REQUEST, "Request too large") };
  }
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return { ok: false, error: errorResponse(null, PARSE_ERROR, "Parse error") };
  }
  if (Array.isArray(value)) {
    if (!opts.allowBatch || value.length === 0 || value.length > JSONRPC_LIMITS.batch) {
      return { ok: false, error: errorResponse(null, INVALID_REQUEST, "Invalid Request") };
    }
    return { ok: true, batch: true, items: value.map(parseItem) };
  }
  if (!isRecord(value)) {
    return { ok: false, error: errorResponse(null, INVALID_REQUEST, "Invalid Request") };
  }
  return { ok: true, batch: false, items: [parseItem(value)] };
}
