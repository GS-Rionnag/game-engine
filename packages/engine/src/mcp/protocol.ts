// MCP protocol dispatch for the engine's loopback server (WO12.W1), table-driven by protocol version.
// Pure and transport-free: no Node APIs. W2 moves bytes in and out; W3 implements `ToolRegistry`.
//
// Verified against the pinned CLI (W0, claude 2.1.330): the first request is `server/discover`; we answer
// -32601 and the CLI falls back to the 2025-11-25 handshake (initialize, notifications/initialized,
// tools/list, tools/call), one POST in and one application/json out. The stateless 2026-07-28 shape is
// supported here too, but only the -32601 fallback has met the real CLI.

import {
  errorResponse,
  INTERNAL_ERROR,
  INVALID_PARAMS,
  INVALID_REQUEST,
  METHOD_NOT_FOUND,
  parseBody,
  type RpcId,
  type RpcMessage,
  type RpcResponse,
  resultResponse,
} from "./jsonrpc";

// ── Version table ─────────────────────────────────────────────────────────────────────────────────

export type ProtocolShape = "handshake" | "stateless";

export const PROTOCOL_VERSIONS: Readonly<Record<string, { shape: ProtocolShape; batch: boolean }>> =
  {
    "2025-03-26": { shape: "handshake", batch: true },
    "2025-06-18": { shape: "handshake", batch: false },
    "2025-11-25": { shape: "handshake", batch: false },
    "2026-07-28": { shape: "stateless", batch: false },
  };

const SUPPORTED = Object.keys(PROTOCOL_VERSIONS);
/** What `initialize` negotiates to when the client asks for a revision this shape doesn't know. */
const NEWEST_HANDSHAKE = "2025-11-25";
/** The stateless shape names its version in every request's `params._meta`. */
const META_VERSION_KEY = "io.modelcontextprotocol/protocolVersion";

function versionInfo(v: string) {
  return Object.hasOwn(PROTOCOL_VERSIONS, v) ? PROTOCOL_VERSIONS[v] : undefined;
}

// ── Tools ─────────────────────────────────────────────────────────────────────────────────────────

/** Model-API tool names can't contain dots, so `fs_read`, not `fs.read`. */
export const TOOL_NAME_PATTERN = /^[a-z][a-z0-9_]{0,47}$/;

/** W0 row 7: the CLI's output cap is token-based (32 KiB passed, 64 KiB failed), so stay well under. */
export const MAX_RESULT_TEXT_BYTES = 24 * 1024;

const GENERIC_TOOL_FAILURE = "The tool failed.";

export type ToolDef = { name: string; description: string; inputSchema: Record<string, unknown> };
/** An image content block (Q1 C25): base64 PNG data. Only successful results carry images. */
type ToolCallImage = { data: string; mimeType: "image/png" };
export type ToolCallOutcome = {
  text: string;
  isError?: boolean;
  images?: readonly ToolCallImage[];
};

/** At most this many images per result, each at most this many base64 characters (a ≤ 640 px wide PNG fits). */
const MAX_RESULT_IMAGES = 2;
export const MAX_IMAGE_BASE64_CHARS = 2 * 1024 * 1024;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** The images of an outcome when every one is well-formed; otherwise null (the whole result then fails). */
function imageBlocks(images: unknown): { type: "image"; data: string; mimeType: string }[] | null {
  if (images === undefined) return [];
  if (!Array.isArray(images) || images.length > MAX_RESULT_IMAGES) return null;
  const out: { type: "image"; data: string; mimeType: string }[] = [];
  for (const im of images) {
    if (
      !isRecord(im) ||
      im.mimeType !== "image/png" ||
      typeof im.data !== "string" ||
      im.data.length === 0 ||
      im.data.length > MAX_IMAGE_BASE64_CHARS ||
      im.data.length % 4 !== 0 ||
      !BASE64.test(im.data)
    ) {
      return null;
    }
    out.push({ type: "image", data: im.data, mimeType: "image/png" });
  }
  return out;
}

/** Implemented by W3. Typed only here. `call` is reached only for a name that `list()` returned. */
export interface ToolRegistry {
  list(): readonly ToolDef[];
  call(
    name: string,
    args: unknown,
    ctx: { signal: AbortSignal; meta: Record<string, unknown> | undefined },
  ): Promise<ToolCallOutcome>;
}

// ── Public API ────────────────────────────────────────────────────────────────────────────────────

interface McpRequestCtx {
  /** The `MCP-Protocol-Version` header, or null/undefined when the request had none. */
  protocolVersion?: string | null;
  signal: AbortSignal;
}

/** `body` is serialised JSON (present on 200 and 400, absent on 202). */
interface McpReply {
  status: 200 | 202 | 400;
  body?: string;
}

export interface McpProtocol {
  handle(message: RpcMessage, ctx: McpRequestCtx): Promise<McpReply>;
  handleBody(raw: string, ctx: McpRequestCtx): Promise<McpReply>;
}

export interface McpProtocolOptions {
  serverInfo: { name: string; version: string };
  registry: ToolRegistry;
  /** "method-not-found" (default, the verified fallback) answers `server/discover` with -32601. */
  discover?: "method-not-found" | "answer";
  maxResultBytes?: number;
}

// ── Internals ─────────────────────────────────────────────────────────────────────────────────────

type Outcome = { status: 200 | 202 | 400; response: RpcResponse | null };

/** A JSON-RPC failure a handler wants reported; anything else thrown becomes a generic internal error. */
class RpcFail extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
  }
}

type Request = Extract<RpcMessage, { kind: "request" }>;
type Handler = (req: Request, ctx: McpRequestCtx) => unknown;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function capText(text: string, max: number): string {
  if (text.length * 3 <= max) return text;
  const all = encoder.encode(text);
  if (all.length <= max) return text;
  // Longest note that fits; under a tiny cap fall back to a short note, then to none, so the cap holds.
  const notes = [
    `\n[output truncated: ${all.length} bytes exceeds the ${max}-byte result limit]`,
    "\n[truncated]",
    "",
  ];
  const note = notes.find((n) => encoder.encode(n).length <= max) ?? "";
  let keep = Math.max(0, max - encoder.encode(note).length);
  while (keep > 0 && ((all[keep] ?? 0) & 0xc0) === 0x80) keep--; // never cut inside a code point
  return decoder.decode(all.subarray(0, keep)) + note;
}

const VERSION_SHAPE = /^\d{4}-\d{2}-\d{2}$/;

function unsupportedVersion(id: RpcId | null, requested: string): RpcResponse {
  // The client controls `requested`: echo it only when it looks like a version, never verbatim.
  return errorResponse(id, INVALID_PARAMS, "Unsupported protocol version", {
    supported: SUPPORTED,
    ...(VERSION_SHAPE.test(requested) ? { requested } : {}),
  });
}

export function createMcpProtocol(opts: McpProtocolOptions): McpProtocol {
  const { serverInfo, registry } = opts;
  const maxResult = opts.maxResultBytes ?? MAX_RESULT_TEXT_BYTES;
  const capabilities = { tools: { listChanged: false } };

  function listTools(): readonly ToolDef[] {
    const tools = registry.list();
    const seen = new Set<string>();
    for (const t of tools) {
      if (
        !TOOL_NAME_PATTERN.test(t.name) ||
        seen.has(t.name) ||
        typeof t.description !== "string" ||
        !isRecord(t.inputSchema)
      ) {
        throw new Error("invalid tool registry");
      }
      seen.add(t.name);
    }
    return tools;
  }

  const ping: Handler = () => ({});

  const initialize: Handler = (req) => {
    const p = req.params;
    if (!isRecord(p) || typeof p.protocolVersion !== "string") {
      throw new RpcFail(INVALID_PARAMS, "Invalid params");
    }
    const asked = versionInfo(p.protocolVersion);
    const protocolVersion = asked?.shape === "handshake" ? p.protocolVersion : NEWEST_HANDSHAKE;
    return { protocolVersion, capabilities, serverInfo };
  };

  const toolsList: Handler = () => ({
    tools: listTools().map(({ name, description, inputSchema }) => ({
      name,
      description,
      inputSchema,
    })),
  });

  const toolsCall: Handler = async (req, ctx) => {
    const p = req.params;
    if (!isRecord(p)) throw new RpcFail(INVALID_PARAMS, "Invalid params");
    const { name, arguments: rawArgs, _meta: rawMeta } = p;
    if (typeof name !== "string") throw new RpcFail(INVALID_PARAMS, "Invalid params");
    if (rawArgs !== undefined && !isRecord(rawArgs))
      throw new RpcFail(INVALID_PARAMS, "Invalid params");
    if (rawMeta !== undefined && !isRecord(rawMeta))
      throw new RpcFail(INVALID_PARAMS, "Invalid params");
    // §1.6: any name outside the session's registry is `unknown-tool`, never run, and never echoed.
    if (!TOOL_NAME_PATTERN.test(name) || !listTools().some((t) => t.name === name)) {
      return { content: [{ type: "text", text: "unknown-tool: no such tool" }], isError: true };
    }
    let outcome: { text: string; isError: boolean; images: ReturnType<typeof imageBlocks> } | null =
      null;
    try {
      const got: unknown = await registry.call(name, rawArgs ?? {}, {
        signal: ctx.signal,
        meta: rawMeta,
      });
      if (
        isRecord(got) &&
        typeof got.text === "string" &&
        (got.isError === undefined || typeof got.isError === "boolean")
      ) {
        const isError = got.isError === true;
        // An error never carries images; a malformed image fails the whole result (below).
        outcome = { text: got.text, isError, images: isError ? [] : imageBlocks(got.images) };
      }
    } catch {
      // Never surface the cause: it can hold paths, file content or a stack.
    }
    if (outcome === null || outcome.images === null) {
      return { content: [{ type: "text", text: GENERIC_TOOL_FAILURE }], isError: true };
    }
    const content: Record<string, unknown>[] = [
      { type: "text", text: capText(outcome.text, maxResult) },
      ...outcome.images,
    ];
    return outcome.isError ? { content, isError: true } : { content };
  };

  const discover: Handler = () => {
    if (opts.discover !== "answer") throw new RpcFail(METHOD_NOT_FOUND, "Method not found");
    return { supportedVersions: SUPPORTED, capabilities, serverInfo };
  };

  const tables: Record<ProtocolShape, ReadonlyMap<string, Handler>> = {
    handshake: new Map([
      ["initialize", initialize],
      ["ping", ping],
      ["tools/list", toolsList],
      ["tools/call", toolsCall],
    ]),
    stateless: new Map([
      ["ping", ping],
      ["tools/list", toolsList],
      ["tools/call", toolsCall],
    ]),
  };

  function bodyVersion(req: Request): string | undefined {
    if (!isRecord(req.params)) return undefined;
    const meta = req.params._meta;
    const v = isRecord(meta) ? meta[META_VERSION_KEY] : undefined;
    return typeof v === "string" ? v : undefined;
  }

  async function runRequest(
    req: Request,
    header: string | undefined,
    ctx: McpRequestCtx,
  ): Promise<Outcome> {
    const body = bodyVersion(req);
    if (header !== undefined && body !== undefined && header !== body) {
      return {
        status: 400,
        response: errorResponse(
          req.id,
          INVALID_PARAMS,
          "Protocol version differs between header and body",
        ),
      };
    }
    const version = header ?? body;
    if (version !== undefined && !versionInfo(version)) {
      return { status: 400, response: unsupportedVersion(req.id, version) };
    }
    // Answered before the shape check: the CLI's probe carries both versions and expects -32601.
    if (req.method === "server/discover") {
      const result = discover(req, ctx) as Record<string, unknown>;
      return {
        status: 200,
        response: resultResponse(req.id, { resultType: "complete", ...result }),
      };
    }
    const shape =
      version === undefined ? "handshake" : (versionInfo(version)?.shape ?? "handshake");
    if (shape === "stateless" && body === undefined) {
      return {
        status: 400,
        response: errorResponse(req.id, INVALID_PARAMS, "Missing protocol version in params._meta"),
      };
    }
    const handler = tables[shape].get(req.method);
    if (!handler) {
      return { status: 200, response: errorResponse(req.id, METHOD_NOT_FOUND, "Method not found") };
    }
    const result = (await handler(req, ctx)) as Record<string, unknown>;
    return {
      status: 200,
      response: resultResponse(
        req.id,
        shape === "stateless" ? { resultType: "complete", ...result } : result,
      ),
    };
  }

  async function dispatch(message: RpcMessage, ctx: McpRequestCtx): Promise<Outcome> {
    const header = ctx.protocolVersion ?? undefined;
    const id = message.kind === "notification" ? null : message.id;
    if (header !== undefined && !versionInfo(header)) {
      return { status: 400, response: unsupportedVersion(id, header) };
    }
    if (message.kind !== "request") return { status: 202, response: null };
    try {
      return await runRequest(message, header, ctx);
    } catch (e) {
      if (e instanceof RpcFail) {
        return { status: 200, response: errorResponse(message.id, e.code, e.message, e.data) };
      }
      return { status: 200, response: errorResponse(message.id, INTERNAL_ERROR, "Internal error") };
    }
  }

  const reply = (o: Outcome): McpReply =>
    o.response === null ? { status: 202 } : { status: o.status, body: JSON.stringify(o.response) };

  return {
    handle: async (message, ctx) => reply(await dispatch(message, ctx)),

    async handleBody(raw, ctx) {
      const header = ctx.protocolVersion ?? undefined;
      const parsed = parseBody(raw, {
        allowBatch: header !== undefined && versionInfo(header)?.batch === true,
      });
      if (!parsed.ok) return { status: 400, body: JSON.stringify(parsed.error) };

      if (!parsed.batch) {
        const item = parsed.items[0];
        if (item === undefined || !item.ok) {
          return {
            status: 400,
            body: JSON.stringify(
              item?.error ?? errorResponse(null, INVALID_REQUEST, "Invalid Request"),
            ),
          };
        }
        return reply(await dispatch(item.message, ctx));
      }

      // Items run one after another, in order (the CLI serialises calls and so do we).
      const responses: RpcResponse[] = [];
      for (const item of parsed.items) {
        if (!item.ok) {
          responses.push(item.error);
        } else if (item.message.kind === "request" && item.message.method === "initialize") {
          responses.push(
            errorResponse(item.message.id, INVALID_REQUEST, "initialize cannot be batched"),
          );
        } else {
          const { response } = await dispatch(item.message, ctx);
          if (response !== null) responses.push(response);
        }
      }
      return responses.length === 0
        ? { status: 202 }
        : { status: 200, body: JSON.stringify(responses) };
    },
  };
}
