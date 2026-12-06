import http from "node:http";
import net from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MCP_HTTP_LIMITS,
  type McpHttpLimits,
  type McpHttpLogEntry,
  type McpHttpServer,
  type McpHttpSession,
  startMcpHttpServer,
} from "../../src/mcp/http-server";
import { createMcpProtocol, type McpProtocol } from "../../src/mcp/protocol";

const SID = "a1b2c3d4e5f60718293a4b5c6d7e8f90";
const TOKEN = "t".repeat(64);
const PING = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" });

type Handled = { raw: string; protocolVersion?: string | null; signal: AbortSignal };

function fakeProtocol(
  impl?: (raw: string, ctx: Handled) => ReturnType<McpProtocol["handleBody"]>,
): { protocol: Pick<McpProtocol, "handleBody">; calls: Handled[] } {
  const calls: Handled[] = [];
  return {
    calls,
    protocol: {
      handleBody: async (raw, ctx) => {
        const h = { raw, protocolVersion: ctx.protocolVersion, signal: ctx.signal };
        calls.push(h);
        return impl ? impl(raw, h) : { status: 200, body: '{"jsonrpc":"2.0","id":1,"result":{}}' };
      },
    },
  };
}

const servers: McpHttpServer[] = [];
const sockets: net.Socket[] = [];

afterEach(async () => {
  for (const s of sockets.splice(0)) s.destroy();
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

async function start(
  session: McpHttpSession | undefined,
  limits: Partial<McpHttpLimits> = {},
): Promise<{ server: McpHttpServer; log: McpHttpLogEntry[] }> {
  const log: McpHttpLogEntry[] = [];
  const server = await startMcpHttpServer({
    lookup: (sid) => (sid === SID ? session : undefined),
    log: (e) => log.push(e),
    limits,
  });
  servers.push(server);
  return { server, log };
}

type Res = { status: number; headers: http.IncomingHttpHeaders; body: string };

function request(
  port: number,
  opts: { method?: string; path?: string; headers?: Record<string, string>; body?: string },
): Promise<Res> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        method: opts.method ?? "POST",
        path: opts.path ?? `/mcp/${SID}`,
        agent: false,
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${TOKEN}`,
          ...opts.headers,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        );
      },
    );
    req.on("error", reject);
    req.end(opts.body ?? PING);
  });
}

function rawSocket(port: number, host = "127.0.0.1"): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const s = net.connect({ host, port }, () => resolve(s));
    sockets.push(s);
    s.on("error", reject);
  });
}

/** Resolves with everything the server sent once it closes the connection. */
function untilClosed(s: net.Socket): Promise<string> {
  return new Promise((resolve) => {
    let got = "";
    s.on("data", (c: Buffer) => {
      got += c.toString("latin1");
    });
    s.on("error", () => {});
    s.on("close", () => resolve(got));
  });
}

function head(port: number, extra: string[] = [], method = "POST", path = `/mcp/${SID}`) {
  return [
    `${method} ${path} HTTP/1.1`,
    `Host: 127.0.0.1:${port}`,
    "Content-Type: application/json",
    `Authorization: Bearer ${TOKEN}`,
    ...extra,
  ].join("\r\n");
}

describe("loopback MCP HTTP server: binding", () => {
  it("listens on 127.0.0.1 over IPv4 with an OS-chosen port, never 0.0.0.0 or ::", async () => {
    const { server } = await start(undefined);
    expect(server.address).toEqual({ address: "127.0.0.1", family: "IPv4", port: server.port });
    expect(server.port).toBeGreaterThan(0);
    expect(server.url(SID)).toBe(`http://127.0.0.1:${server.port}/mcp/${SID}`);
    await expect(rawSocket(server.port, "::1")).rejects.toThrow();
  });

  it("defaults to the plan's limits", () => {
    expect(MCP_HTTP_LIMITS).toMatchObject({
      maxBodyBytes: 2 * 1024 * 1024,
      headersTimeoutMs: 10_000,
      idleTimeoutMs: 30_000,
      maxSockets: 32,
    });
  });
});

describe("loopback MCP HTTP server: authorization", () => {
  it("hands a valid request to the protocol with its version header and a live signal", async () => {
    const fake = fakeProtocol();
    const { server } = await start({ token: TOKEN, protocol: fake.protocol });
    const res = await request(server.port, { headers: { "mcp-protocol-version": "2025-11-25" } });
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toBe("application/json");
    expect(JSON.parse(res.body)).toEqual({ jsonrpc: "2.0", id: 1, result: {} });
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]?.raw).toBe(PING);
    expect(fake.calls[0]?.protocolVersion).toBe("2025-11-25");
    expect(fake.calls[0]?.signal.aborted).toBe(false);
  });

  it.each([
    ["a wrong token", { authorization: `Bearer ${"x".repeat(64)}` }],
    ["a token prefix", { authorization: `Bearer ${TOKEN.slice(0, 32)}` }],
    ["another scheme", { authorization: `Basic ${TOKEN}` }],
    ["no header", { authorization: "" }],
  ])("answers %s with 401 and no WWW-Authenticate", async (_name, headers) => {
    const fake = fakeProtocol();
    const { server } = await start({ token: TOKEN, protocol: fake.protocol });
    const res = await request(server.port, { headers });
    expect(res.status).toBe(401);
    expect(res.headers["www-authenticate"]).toBeUndefined();
    expect(res.body).toBe("");
    expect(fake.calls).toHaveLength(0);
  });

  it("answers an unknown or revoked session with 401, the same as a wrong token", async () => {
    const { server } = await start(undefined);
    const res = await request(server.port, {});
    expect(res.status).toBe(401);
    expect(res.headers["www-authenticate"]).toBeUndefined();
  });

  it("never accepts a session whose token is empty or short, even with no Authorization", async () => {
    for (const token of ["", "short"]) {
      const fake = fakeProtocol();
      const { server } = await start({ token, protocol: fake.protocol });
      for (const authorization of ["", `Bearer ${token}`]) {
        const res = await request(server.port, { headers: { authorization } });
        expect(res.status).toBe(401);
      }
      expect(fake.calls).toHaveLength(0);
    }
  });

  it.each([
    "/.well-known/oauth-protected-resource",
    `/.well-known/oauth-protected-resource/mcp/${SID}`,
    "/.well-known/oauth-authorization-server",
    "/.well-known/openid-configuration",
    "/authorize",
    "/register",
    "/token",
    "/",
    "/mcp",
    `/mcp/${SID}/extra`,
    `/mcp/${SID}?x=1`,
  ])("answers %s with 404 for GET and POST", async (path) => {
    const fake = fakeProtocol();
    const { server } = await start({ token: TOKEN, protocol: fake.protocol });
    for (const method of ["GET", "POST"]) {
      const res = await request(server.port, { method, path, body: method === "GET" ? "" : PING });
      expect(res.status, `${method} ${path}`).toBe(404);
      expect(res.headers["www-authenticate"]).toBeUndefined();
    }
    expect(fake.calls).toHaveLength(0);
  });
});

describe("loopback MCP HTTP server: browser and rebinding defence", () => {
  it.each(["http://evil.com", "null", `http://127.0.0.1:1`])(
    "refuses Origin %s with 403 even with a valid token",
    async (origin) => {
      const fake = fakeProtocol();
      const { server } = await start({ token: TOKEN, protocol: fake.protocol });
      const res = await request(server.port, { headers: { origin } });
      expect(res.status).toBe(403);
      expect(fake.calls).toHaveLength(0);
    },
  );

  it("refuses a Host that is not 127.0.0.1 or localhost on this port with 403", async () => {
    const fake = fakeProtocol();
    const { server } = await start({ token: TOKEN, protocol: fake.protocol });
    const p = server.port;
    for (const host of [
      `evil.com:${p}`,
      `127.0.0.1:${p + 1}`,
      "127.0.0.1",
      `localhost:${p}.evil.com`,
      `[::1]:${p}`,
      `0.0.0.0:${p}`,
    ]) {
      const res = await request(p, { headers: { host } });
      expect(res.status, host).toBe(403);
    }
    expect(fake.calls).toHaveLength(0);
    expect((await request(p, { headers: { host: `localhost:${p}` } })).status).toBe(200);
    expect((await request(p, { headers: { host: `LOCALHOST:${p}` } })).status).toBe(200);
  });
});

describe("loopback MCP HTTP server: methods, media type and body", () => {
  it("answers GET (the CLI's SSE probe) and DELETE with 405 and Allow: POST", async () => {
    const fake = fakeProtocol();
    const { server } = await start({ token: TOKEN, protocol: fake.protocol });
    const get = await request(server.port, {
      method: "GET",
      headers: { accept: "text/event-stream" },
      body: "",
    });
    expect(get.status).toBe(405);
    expect(get.headers.allow).toBe("POST");
    expect((await request(server.port, { method: "DELETE", body: "" })).status).toBe(405);
    expect(fake.calls).toHaveLength(0);
  });

  it("requires Content-Type application/json (415 otherwise)", async () => {
    const fake = fakeProtocol();
    const { server } = await start({ token: TOKEN, protocol: fake.protocol });
    for (const ct of ["text/plain", "application/jsonx", "multipart/form-data", ""]) {
      const res = await request(server.port, { headers: { "content-type": ct } });
      expect(res.status, ct).toBe(415);
    }
    expect(fake.calls).toHaveLength(0);
    const ok = await request(server.port, {
      headers: { "content-type": "application/json; charset=utf-8" },
    });
    expect(ok.status).toBe(200);
  });

  it("answers a notification with 202 and no body through the real protocol", async () => {
    const protocol = createMcpProtocol({
      serverInfo: { name: "ce", version: "0" },
      registry: { list: () => [], call: async () => ({ text: "" }) },
    });
    const { server } = await start({ token: TOKEN, protocol });
    const res = await request(server.port, {
      headers: { "mcp-protocol-version": "2025-11-25" },
      body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    });
    expect(res.status).toBe(202);
    expect(res.body).toBe("");
  });

  it("refuses a declared Content-Length over the cap with 413 and closes the socket", async () => {
    const fake = fakeProtocol();
    const { server } = await start({ token: TOKEN, protocol: fake.protocol }, { maxBodyBytes: 64 });
    const s = await rawSocket(server.port);
    const closed = untilClosed(s);
    s.write(`${head(server.port, ["Content-Length: 65"])}\r\n\r\n`);
    expect(await closed).toMatch(/^HTTP\/1\.1 413 /);
    expect(fake.calls).toHaveLength(0);
  });

  it("counts a chunked body while streaming: 413 and the socket closed past the cap", async () => {
    const fake = fakeProtocol();
    const { server } = await start({ token: TOKEN, protocol: fake.protocol }, { maxBodyBytes: 64 });
    const s = await rawSocket(server.port);
    const closed = untilClosed(s);
    s.write(`${head(server.port, ["Transfer-Encoding: chunked"])}\r\n\r\n`);
    s.write(`28\r\n${"a".repeat(40)}\r\n`);
    s.write(`28\r\n${"b".repeat(40)}\r\n`);
    expect(await closed).toMatch(/^HTTP\/1\.1 413 /);
    expect(fake.calls).toHaveLength(0);
  });

  it("accepts a body exactly at the cap", async () => {
    const fake = fakeProtocol();
    const { server } = await start({ token: TOKEN, protocol: fake.protocol }, { maxBodyBytes: 64 });
    const body = `{"jsonrpc":"2.0","id":1,"method":"ping","x":"${"a".repeat(64 - 47)}"}`;
    expect(Buffer.byteLength(body)).toBe(64);
    expect((await request(server.port, { body })).status).toBe(200);
  });
});

describe("loopback MCP HTTP server: timeouts, sockets and shutdown", () => {
  const fast: Partial<McpHttpLimits> = {
    headersTimeoutMs: 150,
    idleTimeoutMs: 200,
    checkIntervalMs: 25,
  };

  it("closes a connection whose headers never finish", async () => {
    const { server } = await start(undefined, fast);
    const s = await rawSocket(server.port);
    const closed = untilClosed(s);
    s.write(`POST /mcp/${SID} HTTP/1.1\r\nHost: 127.0.0.1:${server.port}\r\n`);
    await closed;
    expect(s.destroyed).toBe(true);
  });

  it("closes a connection whose body stalls", async () => {
    const fake = fakeProtocol();
    const { server } = await start({ token: TOKEN, protocol: fake.protocol }, fast);
    const s = await rawSocket(server.port);
    const closed = untilClosed(s);
    s.write(`${head(server.port, ["Content-Length: 50"])}\r\n\r\n{"jsonrpc"`);
    await closed;
    expect(fake.calls).toHaveLength(0);
  });

  it("closes an idle keep-alive connection after a request", async () => {
    const fake = fakeProtocol();
    const { server } = await start({ token: TOKEN, protocol: fake.protocol }, fast);
    const s = await rawSocket(server.port);
    const closed = untilClosed(s);
    s.write(`${head(server.port, [`Content-Length: ${PING.length}`])}\r\n\r\n${PING}`);
    expect(await closed).toMatch(/^HTTP\/1\.1 200 /);
  });

  it("keeps a connection whose handler runs longer than the idle timeout", async () => {
    const fake = fakeProtocol(async () => {
      await new Promise((r) => setTimeout(r, 400));
      return { status: 200, body: "{}" };
    });
    const { server } = await start({ token: TOKEN, protocol: fake.protocol }, fast);
    expect((await request(server.port, {})).status).toBe(200);
  });

  it("aborts the handler's signal and answers 503 when the handler outlives its timeout", async () => {
    let seen: AbortSignal | undefined;
    const fake = fakeProtocol(
      (_raw, ctx) =>
        new Promise((resolve) => {
          seen = ctx.signal;
          ctx.signal.addEventListener("abort", () => resolve({ status: 200, body: "{}" }));
        }),
    );
    const { server } = await start(
      { token: TOKEN, protocol: fake.protocol },
      { handlerTimeoutMs: 100 },
    );
    const res = await request(server.port, {});
    expect(res.status).toBe(503);
    expect(seen?.aborted).toBe(true);
  });

  it("aborts the handler's signal when the client disconnects", async () => {
    let resolveSeen: (s: AbortSignal) => void = () => {};
    const seen = new Promise<AbortSignal>((r) => {
      resolveSeen = r;
    });
    const fake = fakeProtocol(
      (_raw, ctx) =>
        new Promise((resolve) => {
          resolveSeen(ctx.signal);
          ctx.signal.addEventListener("abort", () => resolve({ status: 200, body: "{}" }));
        }),
    );
    const { server, log } = await start({ token: TOKEN, protocol: fake.protocol });
    const s = await rawSocket(server.port);
    s.write(`${head(server.port, [`Content-Length: ${PING.length}`])}\r\n\r\n${PING}`);
    const signal = await seen;
    expect(signal.aborted).toBe(false);
    const aborted = new Promise((r) => signal.addEventListener("abort", r));
    s.destroy();
    await aborted;
    expect(signal.aborted).toBe(true);
    await expect.poll(() => log.length).toBe(1);
  });

  it("refuses sockets past the cap", async () => {
    const { server } = await start(undefined, { maxSockets: 3 });
    const held = await Promise.all([1, 2, 3].map(() => rawSocket(server.port)));
    await expect.poll(() => server.socketCount()).toBe(3);
    const extra = await rawSocket(server.port);
    expect(await untilClosed(extra)).toBe("");
    expect(held.every((h) => !h.destroyed)).toBe(true);
  });

  it("close() aborts in-flight handlers, destroys sockets and stops listening", async () => {
    let resolveSeen: (s: AbortSignal) => void = () => {};
    const seen = new Promise<AbortSignal>((r) => {
      resolveSeen = r;
    });
    const fake = fakeProtocol((_raw, ctx) => {
      resolveSeen(ctx.signal);
      return new Promise(() => {}); // never settles: close() must not wait for it forever
    });
    const { server } = await start({ token: TOKEN, protocol: fake.protocol }, { drainMs: 50 });
    const idle = await rawSocket(server.port);
    const idleClosed = untilClosed(idle);
    const busy = await rawSocket(server.port);
    const busyClosed = untilClosed(busy);
    busy.write(`${head(server.port, [`Content-Length: ${PING.length}`])}\r\n\r\n${PING}`);
    const signal = await seen;
    await server.close();
    expect(signal.aborted).toBe(true);
    await idleClosed;
    await busyClosed;
    await expect(rawSocket(server.port)).rejects.toThrow();
  });

  it("never lets the handler timer hold the event loop, even if a handler ignores its abort", async () => {
    // A distinctive delay picks out the handler's backstop timer among Node's and Vitest's own.
    const HANDLER_MS = 987_654;
    const realSetTimeout = globalThis.setTimeout;
    const handlerTimers: NodeJS.Timeout[] = [];
    const setSpy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
      fn: () => void,
      ms?: number,
    ) => {
      const t = realSetTimeout(fn, ms);
      if (ms === HANDLER_MS) handlerTimers.push(t);
      return t;
    }) as typeof setTimeout);
    const clearSpy = vi.spyOn(globalThis, "clearTimeout");
    try {
      let resolveSeen: () => void = () => {};
      const seen = new Promise<void>((r) => {
        resolveSeen = r;
      });
      const fake = fakeProtocol(() => {
        resolveSeen();
        return new Promise(() => {}); // ignores the signal and never settles
      });
      const { server } = await start(
        { token: TOKEN, protocol: fake.protocol },
        { drainMs: 50, handlerTimeoutMs: HANDLER_MS },
      );
      const busy = await rawSocket(server.port);
      const busyClosed = untilClosed(busy);
      busy.write(`${head(server.port, [`Content-Length: ${PING.length}`])}\r\n\r\n${PING}`);
      await seen;
      expect(handlerTimers).toHaveLength(1);
      const timer = handlerTimers[0] as NodeJS.Timeout;
      expect(timer.hasRef()).toBe(false); // unref'd: never keeps the process alive
      const cleared = () => clearSpy.mock.calls.some(([t]) => t === timer);
      expect(cleared()).toBe(false);
      await server.close();
      await busyClosed;
      await expect.poll(cleared).toBe(true); // and cleared once the response closes (next tick)
    } finally {
      setSpy.mockRestore();
      clearSpy.mockRestore();
    }
  });
});

describe("loopback MCP HTTP server: logging", () => {
  it("logs method, a sid-free path, status and duration, never tokens, sids or bodies", async () => {
    const fake = fakeProtocol(async () => ({ status: 200, body: '{"secret":"canary-body-out"}' }));
    const { server, log } = await start({ token: TOKEN, protocol: fake.protocol });
    await request(server.port, { body: '{"jsonrpc":"2.0","id":1,"method":"canary-body-in"}' });
    await request(server.port, { headers: { authorization: "Bearer canary-token" } });
    await request(server.port, { method: "GET", path: "/.well-known/canary-path", body: "" });
    await expect.poll(() => log.length).toBe(3);
    expect(log.map(({ method, path, status }) => ({ method, path, status }))).toEqual([
      { method: "POST", path: "/mcp/:sid", status: 200 },
      { method: "POST", path: "/mcp/:sid", status: 401 },
      { method: "GET", path: "/.well-known/*", status: 404 },
    ]);
    for (const e of log) {
      expect(Object.keys(e).sort()).toEqual(["method", "ms", "path", "status"]);
      expect(e.ms).toBeGreaterThanOrEqual(0);
    }
    const all = JSON.stringify(log);
    for (const secret of [SID, TOKEN, "canary"]) expect(all).not.toContain(secret);
  });
});
