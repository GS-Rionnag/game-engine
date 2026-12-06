// The engine's loopback MCP transport (WO12.W2, plan §1.1–1.4). One `node:http` server on 127.0.0.1 with an
// OS-chosen port serves every session at `/mcp/<sid>`. It moves bytes only: sessions, tokens and the protocol
// live behind the injected `lookup` (W3). Security-critical; every request passes these checks in order:
//
//   1. method      POST only. Anything else on an MCP path → 405 (`Allow: POST`); elsewhere → 404.
//   2. Host        exactly `127.0.0.1:<port>` or `localhost:<port>` → else 403 (DNS rebinding).
//   3. Origin      any `Origin` header → 403. Browsers always send one; the CLI never does (W0 row 2).
//   4. path, sid   `/mcp/<sid>` exactly → else 404 (so every `/.well-known/*`, `/authorize`, `/register`
//                  and `/token` is 404: no authorization server for the CLI to discover).
//   5. token       `Bearer <token>`, sha256 of both sides + `timingSafeEqual`. A wrong, missing or revoked
//                  token, or an unknown sid, → 401 with no `WWW-Authenticate` (W0 row 5: the run just fails).
//   6. media type  `application/json` (optionally `; charset=utf-8`) → else 415.
//   7. body        ≤ maxBodyBytes, by Content-Length and again while streaming → else 413, socket destroyed.
//   8. hand-off    `protocol.handleBody(raw, { protocolVersion, signal })`. The signal aborts on the handler
//                  timeout (answered 503), client disconnect, or `close()`.
//
// Logs carry the method, a sid-free path, the status and the duration only: never bodies, tokens or sids.

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import http from "node:http";
import type { AddressInfo, Socket } from "node:net";
import type { McpProtocol } from "./protocol";

/** Never configurable: binding anywhere else would expose the server off the machine. */
const LOOPBACK_HOST = "127.0.0.1";

export const MCP_HTTP_LIMITS = {
  /** §1.4: body cap, counted while streaming. */
  maxBodyBytes: 2 * 1024 * 1024,
  /** §1.4: time to receive the request headers. */
  headersTimeoutMs: 10_000,
  /** §1.4: idle keep-alive connection, and the whole request (headers + body) must arrive within it. */
  idleTimeoutMs: 30_000,
  /**
   * Backstop only: W3 answers a slow call itself (30 s queue wait + build_check's 120 s = 150 s) with a proper
   * tool result. 165 s leaves margin so this raw 503 never beats that answer, and stays under the CLI's
   * MCP_TOOL_TIMEOUT (180 s, §1.7).
   */
  handlerTimeoutMs: 165_000,
  /** §1.4: open sockets; past this the OS-level connection is dropped. */
  maxSockets: 32,
  /** How often Node checks the header and request timeouts. */
  checkIntervalMs: 1_000,
  /** How long `close()` lets aborted handlers answer before destroying their sockets. */
  drainMs: 1_000,
} as const;

export type McpHttpLimits = { [K in keyof typeof MCP_HTTP_LIMITS]: number };

export interface McpHttpSession {
  token: string;
  protocol: Pick<McpProtocol, "handleBody">;
}

type LogPath = "/mcp/:sid" | "/.well-known/*" | "/authorize" | "/register" | "/token" | "other";

export interface McpHttpLogEntry {
  method: string;
  path: LogPath;
  /** 499: the client went away before a response was sent. */
  status: number;
  ms: number;
}

export interface McpHttpServerOptions {
  /** Returns the live session for a sid, or undefined when it is unknown or revoked. */
  lookup: (sid: string) => McpHttpSession | undefined;
  log?: (entry: McpHttpLogEntry) => void;
  limits?: Partial<McpHttpLimits>;
}

export interface McpHttpServer {
  readonly port: number;
  readonly address: { address: string; family: string; port: number };
  url(sid: string): string;
  socketCount(): number;
  /** Stops listening, aborts in-flight handlers, and destroys every socket after `drainMs`. */
  close(): Promise<void>;
}

const MCP_PATH = /^\/mcp\/([A-Za-z0-9_-]{16,128})$/;
const MIN_TOKEN_LENGTH = 32;
const BEARER = /^Bearer +(\S+)$/i;
const JSON_MEDIA = /^application\/json\s*(;\s*charset\s*=\s*"?utf-8"?\s*)?$/i;

const sha256 = (s: string) => createHash("sha256").update(s, "utf8").digest();
/** Compared against when there is no session, so an unknown sid costs the same as a wrong token. */
const DUMMY_DIGEST = sha256(randomBytes(32).toString("hex"));

function tokenMatches(header: string | undefined, session: McpHttpSession | undefined): boolean {
  const given = BEARER.exec(header ?? "")?.[1] ?? "";
  const expected = session?.token ?? "";
  const ok = timingSafeEqual(
    sha256(given),
    expected.length >= MIN_TOKEN_LENGTH ? sha256(expected) : DUMMY_DIGEST,
  );
  return ok && session !== undefined && expected.length >= MIN_TOKEN_LENGTH;
}

function logPath(url: string): LogPath {
  const path = url.split("?")[0] ?? "";
  if (path.startsWith("/mcp/")) return "/mcp/:sid";
  if (path.startsWith("/.well-known/")) return "/.well-known/*";
  if (path === "/authorize" || path === "/register" || path === "/token") return path;
  return "other";
}

const BASE_HEADERS = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

/** An empty refusal that also ends the connection, so no unread body is drained on our time. */
function refuse(res: http.ServerResponse, status: number, extra: Record<string, string> = {}) {
  if (res.headersSent || res.destroyed) return;
  res.writeHead(status, { ...BASE_HEADERS, ...extra, Connection: "close", "Content-Length": "0" });
  res.end();
}

class BodyTooLarge extends Error {}

function readBody(req: http.IncomingMessage, max: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const fail = (e: Error) => {
      req.removeAllListeners("data");
      reject(e);
    };
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > max) return fail(new BodyTooLarge());
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks, size).toString("utf8")));
    req.on("error", fail);
    req.on("close", () => {
      if (!req.complete) fail(new Error("request aborted"));
    });
  });
}

export async function startMcpHttpServer(opts: McpHttpServerOptions): Promise<McpHttpServer> {
  const limits: McpHttpLimits = { ...MCP_HTTP_LIMITS, ...opts.limits };
  const sockets = new Set<Socket>();
  const inflight = new Set<AbortController>();
  let port = 0;

  const log = (e: McpHttpLogEntry) => {
    try {
      opts.log?.(e);
    } catch {
      // A logger failure must never affect a request.
    }
  };

  async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = req.url ?? "";
    const sid = MCP_PATH.exec(url)?.[1];

    // 1. method
    if (req.method !== "POST") {
      return sid === undefined ? refuse(res, 404) : refuse(res, 405, { Allow: "POST" });
    }
    // 2. Host
    const host = (req.headers.host ?? "").toLowerCase();
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return refuse(res, 403);
    // 3. Origin
    if (req.headers.origin !== undefined) return refuse(res, 403);
    // 4. path and sid
    if (sid === undefined) return refuse(res, 404);
    // 5. Authorization
    const session = opts.lookup(sid);
    if (!tokenMatches(req.headers.authorization, session) || session === undefined) {
      return refuse(res, 401);
    }
    // 6. Content-Type
    if (!JSON_MEDIA.test(req.headers["content-type"] ?? "")) return refuse(res, 415);
    // 7. body cap: the declared length first, then every streamed byte
    const declared = Number(req.headers["content-length"] ?? 0);
    if (declared > limits.maxBodyBytes) return tooLarge(req, res);

    const ac = new AbortController();
    inflight.add(ac);
    let timer: NodeJS.Timeout | undefined;
    res.on("close", () => {
      // Cleared here too: a handler that ignores its signal must not keep a timer (or the process) alive.
      clearTimeout(timer);
      if (!res.writableFinished) ac.abort(new Error("client disconnected"));
      inflight.delete(ac);
    });
    let raw: string;
    try {
      raw = await readBody(req, limits.maxBodyBytes);
    } catch (e) {
      if (e instanceof BodyTooLarge) return tooLarge(req, res);
      return; // the client went away mid-body
    }

    // 8. hand-off, raced against the handler timeout
    const version = req.headers["mcp-protocol-version"];
    timer = setTimeout(() => {
      ac.abort(new Error("handler timeout"));
      refuse(res, 503);
    }, limits.handlerTimeoutMs);
    timer.unref();
    try {
      const reply = await session.protocol.handleBody(raw, {
        protocolVersion: typeof version === "string" ? version : null,
        signal: ac.signal,
      });
      if (ac.signal.aborted || res.headersSent || res.destroyed) return;
      if (reply.body === undefined) {
        res.writeHead(reply.status, { ...BASE_HEADERS, "Content-Length": "0" });
        res.end();
      } else {
        res.writeHead(reply.status, {
          ...BASE_HEADERS,
          "Content-Type": "application/json",
          "Content-Length": String(Buffer.byteLength(reply.body)),
        });
        res.end(reply.body);
      }
    } catch {
      refuse(res, 500);
    } finally {
      clearTimeout(timer);
    }
  }

  function tooLarge(req: http.IncomingMessage, res: http.ServerResponse): void {
    req.pause();
    if (res.headersSent || res.destroyed) {
      req.socket.destroy();
      return;
    }
    res.writeHead(413, { ...BASE_HEADERS, Connection: "close", "Content-Length": "0" });
    res.end(() => req.socket.destroy());
  }

  const server = http.createServer(
    {
      headersTimeout: limits.headersTimeoutMs,
      requestTimeout: limits.idleTimeoutMs,
      keepAliveTimeout: limits.idleTimeoutMs,
      connectionsCheckingInterval: limits.checkIntervalMs,
      requireHostHeader: true,
    },
    (req, res) => {
      const started = performance.now();
      const method = req.method ?? "";
      const path = logPath(req.url ?? "");
      res.on("close", () =>
        log({
          method,
          path,
          status: res.headersSent ? res.statusCode : 499,
          ms: Math.round(performance.now() - started),
        }),
      );
      handle(req, res).catch(() => refuse(res, 500));
    },
  );
  server.timeout = 0; // a socket may sit quietly while a long handler runs; the timeouts above bound the rest
  server.maxConnections = limits.maxSockets;
  server.on("connection", (socket: Socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  server.on("clientError", (_err, socket: Socket) => socket.destroy());

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen({ host: LOOPBACK_HOST, port: 0, exclusive: true }, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const addr = server.address() as AddressInfo;
  if (addr.address !== LOOPBACK_HOST || addr.family !== "IPv4") {
    server.close();
    throw new Error("MCP server did not bind to the IPv4 loopback address");
  }
  port = addr.port;

  let closing: Promise<void> | undefined;
  return {
    port,
    address: { address: addr.address, family: addr.family, port },
    url: (sid) => `http://${LOOPBACK_HOST}:${port}/mcp/${sid}`,
    socketCount: () => sockets.size,
    close() {
      closing ??= new Promise<void>((resolve) => {
        const force = setTimeout(() => {
          for (const s of sockets) s.destroy();
        }, limits.drainMs);
        server.close(() => {
          clearTimeout(force);
          resolve();
        });
        for (const ac of inflight) ac.abort(new Error("server closing"));
        server.closeIdleConnections();
      });
      return closing;
    },
  };
}
