// A small MCP client over HTTP, speaking the exact handshake the real `claude` 2.1.330 and 2.1.337 speak (Phase W W0 row 1, and
// `test/fixtures/mcp-w0/handshake.json`):
//
//   POST server/discover (MCP-Protocol-Version 2026-07-28, Mcp-Method: server/discover)  → we answer -32601
//   POST initialize (protocolVersion 2025-11-25)                                          → result
//   POST notifications/initialized                                                        → 202
//   GET  Accept: text/event-stream                                                        → 405, tolerated
//   POST tools/list, then tools/call (params._meta: { "claudecode/toolUseId", progressToken })
//
// One POST in, one `application/json` out, serial calls, the bearer token from the `--mcp-config` file's `headers`, no
// `Origin`. Used by fake-claude's bot mode (runtime.mjs); it never touches anything but the URL it is given.

const USER_AGENT = "claude-code/2.1.337 (sdk-cli)";
const DISCOVER_VERSION = "2026-07-28";
const HANDSHAKE_VERSION = "2025-11-25";
const CLIENT_INFO = { name: "claude-code", version: "2.1.337" };

/** A refusal or protocol failure the way the CLI would mark the server `failed`. */
export class McpConnectError extends Error {}

/**
 * Connects: discover → initialize → initialized → (GET, ignored) → tools/list.
 * Resolves `{ tools, callTool, close }`; rejects with `McpConnectError`.
 */
export async function connectMcp({ url, headers = {}, signal }) {
  let id = 0;
  let version;
  const base = () => ({
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "User-Agent": USER_AGENT,
    ...headers,
    ...(version ? { "MCP-Protocol-Version": version } : {}),
  });

  async function post(body, extra = {}, sig = signal) {
    let res;
    try {
      res = await fetch(url, {
        method: "POST",
        headers: { ...base(), ...extra },
        body: JSON.stringify(body),
        ...(sig ? { signal: sig } : {}),
      });
    } catch (e) {
      if (sig?.aborted) throw e;
      throw new McpConnectError(`request failed: ${e?.cause?.code ?? e?.message ?? e}`);
    }
    const text = await res.text();
    return { status: res.status, text };
  }

  const parse = (r, what) => {
    if (r.status !== 200) throw new McpConnectError(`${what}: HTTP ${r.status}`);
    try {
      return JSON.parse(r.text);
    } catch {
      throw new McpConnectError(`${what}: not JSON`);
    }
  };

  // 1. The stateless probe. Our server answers -32601; any other answer is a shape the real CLI was never recorded on.
  const probe = await post(
    {
      jsonrpc: "2.0",
      id: "server-discover-probe-1",
      method: "server/discover",
      params: {
        _meta: {
          "io.modelcontextprotocol/protocolVersion": DISCOVER_VERSION,
          "io.modelcontextprotocol/clientInfo": CLIENT_INFO,
          "io.modelcontextprotocol/clientCapabilities": {
            roots: { listChanged: true },
            elicitation: { form: {}, url: {} },
          },
        },
      },
    },
    { "MCP-Protocol-Version": DISCOVER_VERSION, "Mcp-Method": "server/discover" },
  );
  if (probe.status === 401 || probe.status === 403) {
    // W0 row 5: a refused token ends the attempt after the probe and `initialize`; the CLI marks the server failed.
    await post({
      jsonrpc: "2.0",
      id: 0,
      method: "initialize",
      params: { protocolVersion: HANDSHAKE_VERSION, capabilities: {}, clientInfo: CLIENT_INFO },
    }).catch(() => undefined);
    throw new McpConnectError(`HTTP ${probe.status}`);
  }
  const probed = parse(probe, "server/discover");
  if (probed?.error?.code !== -32601) {
    throw new McpConnectError("server/discover was not answered -32601 (a shape the CLI fallback never saw)");
  }

  // 2. initialize
  const init = parse(
    await post({
      jsonrpc: "2.0",
      id: id++,
      method: "initialize",
      params: {
        protocolVersion: HANDSHAKE_VERSION,
        capabilities: { roots: { listChanged: true }, elicitation: {} },
        clientInfo: CLIENT_INFO,
      },
    }),
    "initialize",
  );
  if (typeof init?.result?.protocolVersion !== "string") {
    throw new McpConnectError("initialize: no protocolVersion");
  }
  version = init.result.protocolVersion;

  // 3. initialized (202), 4. the SSE GET the server may refuse (405 is tolerated)
  const ack = await post({ jsonrpc: "2.0", method: "notifications/initialized" });
  if (ack.status !== 202 && ack.status !== 200) {
    throw new McpConnectError(`notifications/initialized: HTTP ${ack.status}`);
  }
  await fetch(url, { method: "GET", headers: { ...base(), Accept: "text/event-stream" } })
    .then((r) => r.text())
    .catch(() => undefined);

  // 5. tools/list
  const list = parse(await post({ jsonrpc: "2.0", id: id++, method: "tools/list" }), "tools/list");
  const tools = list?.result?.tools;
  if (!Array.isArray(tools)) throw new McpConnectError("tools/list: no tools");

  let toolNo = 0;
  /** One `tools/call`; resolves `{ content, isError }`. A transport or protocol failure is `{ isError, text }` too. */
  async function callTool(name, args, { toolUseId, timeoutMs } = {}) {
    toolNo += 1;
    const sig = timeoutMs
      ? AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(timeoutMs)])
      : signal;
    let r;
    try {
      r = await post(
        {
          jsonrpc: "2.0",
          id: id++,
          method: "tools/call",
          params: {
            name,
            arguments: args,
            _meta: { "claudecode/toolUseId": toolUseId ?? `toolu_fake${toolNo}`, progressToken: toolNo },
          },
        },
        {},
        sig,
      );
    } catch (e) {
      if (signal?.aborted) throw e;
      // The CLI's own timeout message (W0 row 9): no cancellation reaches the server.
      return { isError: true, content: [{ type: "text", text: "The operation timed out." }] };
    }
    let body;
    try {
      body = JSON.parse(r.text);
    } catch {
      body = undefined;
    }
    if (r.status !== 200 || body === undefined) {
      return { isError: true, content: [{ type: "text", text: `MCP error: HTTP ${r.status}` }] };
    }
    if (body.error) {
      return { isError: true, content: [{ type: "text", text: `MCP error ${body.error.code}: ${body.error.message}` }] };
    }
    const result = body.result ?? {};
    return {
      isError: result.isError === true,
      content: Array.isArray(result.content) ? result.content : [],
    };
  }

  return { tools, callTool, close: () => undefined };
}

/** The text of a result's content blocks (an image shows as `[image]`). */
export function contentText(content) {
  return content.map((b) => (b?.type === "text" ? b.text : `[${b?.type ?? "content"}]`)).join("\n");
}
