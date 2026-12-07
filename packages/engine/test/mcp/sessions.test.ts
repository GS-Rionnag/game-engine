/**
 * WO12.W3: per-run MCP sessions — revoke, the per-session FIFO (32 + wait cap, concurrent arrivals serialised),
 * budgets, timeouts that abort the handler, the safe log, and the registry per role.
 */
import { STUDIO_ROLES, type StudioRole } from "@ce/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  defineTool,
  type McpTool,
  QUEUE_WAIT_MS,
  ROLE_TOOLS,
  roleTools,
  TOOL_TIMEOUTS,
} from "../../src/mcp/registry";
import {
  CALL_LIMITS,
  createMcpSessions,
  type McpHost,
  type McpSessions,
  type SafeLogEntry,
  startMcpHost,
} from "../../src/mcp/sessions";
import { memoryProject } from "../fixtures/memory-fs-port";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const port = () => memoryProject().port({ role: "coder" });

type CallResult = { text: string; isError: boolean };

async function call(
  sessions: McpSessions,
  sid: string,
  name: string,
  args: unknown = {},
  signal: AbortSignal = new AbortController().signal,
): Promise<CallResult> {
  const http = sessions.lookup(sid);
  if (!http) throw new Error("no session");
  const reply = await http.protocol.handleBody(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
    { protocolVersion: "2025-11-25", signal },
  );
  const body = JSON.parse(reply.body ?? "{}") as {
    result: { content: { text: string }[]; isError?: boolean };
  };
  return { text: body.result.content[0]?.text ?? "", isError: body.result.isError === true };
}

/** A tool that records how many of its calls overlap, and waits `ms` (honouring its signal). */
function probe(name = "fs_read", buildCheck = false) {
  const state = { running: 0, maxRunning: 0, order: [] as number[] };
  const tool = defineTool({
    name,
    description: "probe",
    input: z.strictObject({ n: z.int(), ms: z.int().default(0) }),
    timeoutMs: TOOL_TIMEOUTS.fs,
    buildCheck,
    async run(i, ctx) {
      state.running++;
      state.maxRunning = Math.max(state.maxRunning, state.running);
      state.order.push(i.n);
      try {
        await new Promise<void>((resolve, reject) => {
          const t = setTimeout(resolve, i.ms);
          ctx.signal.addEventListener("abort", () => {
            clearTimeout(t);
            reject(new Error("aborted"));
          });
        });
        return { text: `done ${i.n}` };
      } finally {
        state.running--;
      }
    },
  });
  return { tool, state };
}

describe("registry", () => {
  it("grants each role exactly its plan §1.6 + R/Q A11 tools", () => {
    const fsAll = ["fs_read", "fs_list", "fs_search", "fs_write", "fs_edit", "fs_delete"];
    const kit = ["kit_list", "kit_read"];
    const world = ["world_search", "world_get"];
    expect(ROLE_TOOLS.coder).toEqual([...fsAll, "build_check", ...kit, ...world]);
    expect(ROLE_TOOLS.builder).toEqual([...fsAll, "build_check", ...kit]);
    for (const r of ["scribe", "artist"] as const) {
      expect(ROLE_TOOLS[r]).toEqual([...fsAll, "build_check", ...kit, ...world]);
    }
    expect(ROLE_TOOLS.sound).toEqual([...fsAll, "build_check", ...kit]);
    expect(ROLE_TOOLS.designer).toEqual([
      "fs_read",
      "fs_list",
      "fs_search",
      "fs_write",
      ...kit,
      ...world,
    ]);
    expect(ROLE_TOOLS.inspector).toEqual([
      "fs_read",
      "fs_list",
      "fs_search",
      "strings_extract",
      ...kit,
      ...world,
    ]);
    expect(ROLE_TOOLS.archivist).toEqual([...kit, ...world]);
    // Q1: testers and critics play through the game_* tools.
    const play = [
      "game_act",
      "game_sequence",
      "game_wait",
      "game_rewind",
      "game_reset",
      "game_look",
      "game_investigate",
    ];
    for (const r of ["tester", "critic"] as const) expect(ROLE_TOOLS[r]).toEqual([...play, ...kit]);
    expect(ROLE_TOOLS.director).toEqual([]);
    expect(Object.keys(ROLE_TOOLS).sort()).toEqual([...STUDIO_ROLES].sort());
  });

  it("lists only registered tools the role is granted", () => {
    const tools = ["fs_read", "fs_write", "strings_extract"].map((n) => probe(n).tool);
    expect(roleTools("designer", tools).defs.map((d) => d.name)).toEqual(["fs_read", "fs_write"]);
    expect(roleTools("inspector", tools).get("fs_write")).toBeUndefined();
    expect(roleTools("coder", tools).get("build_check")).toBeUndefined(); // not registered until T17
    expect(() => roleTools("coder", [probe().tool, probe().tool])).toThrow(/twice/);
  });

  it("refuses bad names and timeouts that would lose to the HTTP backstop", () => {
    const base = { description: "x", input: z.object({}), run: async () => ({ text: "" }) };
    expect(() => defineTool({ ...base, name: "fs.read", timeoutMs: 10 })).toThrow(/name/);
    expect(() => defineTool({ ...base, name: "x", timeoutMs: 140_000 })).toThrow(/backstop/);
    expect(TOOL_TIMEOUTS.build + QUEUE_WAIT_MS).toBeLessThan(165_000);
    const t = defineTool({ ...base, name: "ok_tool", timeoutMs: TOOL_TIMEOUTS.build });
    expect(t.inputSchema.type).toBe("object");
    expect(t.inputSchema.$schema).toBeUndefined();
  });
});

describe("sessions", () => {
  let sessions: McpSessions;
  const log: SafeLogEntry[] = [];
  const make = (tools: McpTool[], limits: Partial<typeof CALL_LIMITS> = {}) => {
    log.length = 0;
    sessions = createMcpSessions({
      url: (sid) => `http://127.0.0.1:1/mcp/${sid}`,
      tools,
      log: (e) => log.push(e),
      limits,
    });
    return sessions;
  };
  afterEach(() => sessions?.closeAll());

  it("opens with a 128-bit sid and 256-bit token and points the run at itself", () => {
    const s = make([probe().tool]).open({ runId: "r1", role: "coder", port: port() });
    expect(s.sid).toMatch(/^[0-9a-f]{32}$/);
    const opts = s.runOptions();
    const server = opts.mcpConfig?.servers.ce;
    expect(server?.url).toBe(`http://127.0.0.1:1/mcp/${s.sid}`);
    const token = server?.headers?.Authorization?.replace(/^Bearer /, "") ?? "";
    expect(Buffer.from(token, "base64url")).toHaveLength(32);
    expect(sessions.lookup(s.sid)?.token).toBe(token);
    expect(opts).toMatchObject({
      strictMcpConfig: true,
      permissionMode: "dontAsk",
      allowedTools: ["mcp__ce__fs_read"],
      tools: [],
      env: { MCP_TIMEOUT: "10000", MCP_TOOL_TIMEOUT: "180000" },
    });
    expect(() =>
      sessions.open({
        runId: "r2",
        role: "director" as StudioRole,
        port: memoryProject().port({ role: "director" }),
      }),
    ).toThrow(/no MCP tools/);
  });

  it("refuses a port of another role or order", () => {
    make([probe().tool]);
    const coderPort = port();
    expect(() => sessions.open({ runId: "r", role: "designer", port: coderPort })).toThrow(
      /designer session needs a designer port, not a coder one/,
    );
    expect(() =>
      sessions.open({ runId: "r", role: "coder", port: coderPort, orderId: "o-other" }),
    ).toThrow(/another order/);
    expect(
      sessions.open({ runId: "r", role: "coder", port: coderPort, orderId: coderPort.orderId })
        .role,
    ).toBe("coder");
  });

  it("revokes on close and logs an unused session", async () => {
    const s = make([probe().tool]).open({ runId: "r1", role: "coder", port: port() });
    s.close();
    expect(sessions.lookup(s.sid)).toBeUndefined();
    expect(s.closed).toBe(true);
    expect(log.at(-1)).toEqual({
      sid: s.sid.slice(0, 8),
      method: "session/close",
      code: "mcp.unused",
    });
  });

  it("serialises concurrent arrivals in FIFO order", async () => {
    const { tool, state } = probe();
    const s = make([tool]).open({ runId: "r", role: "coder", port: port() });
    const results = await Promise.all(
      [1, 2, 3, 4, 5].map((n) => call(sessions, s.sid, "fs_read", { n, ms: 10 })),
    );
    expect(results.map((r) => r.text)).toEqual(["done 1", "done 2", "done 3", "done 4", "done 5"]);
    expect(state.maxRunning).toBe(1);
    expect(state.order).toEqual([1, 2, 3, 4, 5]);
    expect(s.requests()).toBe(5);
  });

  it("answers busy past 32 waiting calls, and after the queue wait cap", async () => {
    const { tool } = probe();
    const s = make([tool], { queueWaitMs: 5_000 }).open({
      runId: "r",
      role: "coder",
      port: port(),
    });
    const first = call(sessions, s.sid, "fs_read", { n: 0, ms: 150 });
    await sleep(5);
    const queued = Array.from({ length: 32 }, (_, i) =>
      call(sessions, s.sid, "fs_read", { n: i + 1 }),
    );
    const over = await call(sessions, s.sid, "fs_read", { n: 99 });
    expect(over).toEqual({ text: expect.stringMatching(/^busy: /), isError: true });
    expect((await first).text).toBe("done 0");
    expect((await Promise.all(queued)).every((r) => !r.isError)).toBe(true);

    const t = make([probe().tool], { queueWaitMs: 40 }).open({
      runId: "r",
      role: "coder",
      port: port(),
    });
    const slow = call(sessions, t.sid, "fs_read", { n: 1, ms: 200 });
    await sleep(5);
    const waited = await call(sessions, t.sid, "fs_read", { n: 2 });
    expect(waited.text).toMatch(/^busy: Waited/);
    expect((await slow).text).toBe("done 1");
    expect((await call(sessions, t.sid, "fs_read", { n: 3 })).text).toBe("done 3");
  });

  it("enforces the call budget and the build_check budget", async () => {
    const s = make([probe().tool, probe("build_check", true).tool], { buildChecks: 2 }).open({
      runId: "r",
      role: "coder",
      port: port(),
      callBudget: 4,
    });
    expect((await call(sessions, s.sid, "build_check", { n: 1 })).isError).toBe(false);
    expect((await call(sessions, s.sid, "build_check", { n: 2 })).isError).toBe(false);
    expect((await call(sessions, s.sid, "build_check", { n: 3 })).text).toMatch(
      /^budget: .*2 of its build checks/,
    );
    expect((await call(sessions, s.sid, "fs_read", { n: 4 })).isError).toBe(false);
    expect((await call(sessions, s.sid, "fs_read", { n: 5 })).isError).toBe(false);
    expect((await call(sessions, s.sid, "fs_read", { n: 6 })).text).toMatch(/^budget: .*4 of/);
    expect(CALL_LIMITS).toMatchObject({ queue: 32, calls: 600, buildChecks: 30 });
  });

  it("times a call out by aborting its handler, and waits for a handler that ignores the signal", async () => {
    const aborted: string[] = [];
    const honours = defineTool({
      name: "fs_read",
      description: "",
      input: z.object({}),
      timeoutMs: 30,
      run: (_i, ctx) =>
        new Promise((_r, reject) =>
          ctx.signal.addEventListener("abort", () => {
            aborted.push("fs_read");
            reject(new Error("aborted"));
          }),
        ),
    });
    let finishStubborn = () => {};
    const stubborn = defineTool({
      name: "fs_list",
      description: "",
      input: z.object({}),
      timeoutMs: 30,
      run: () =>
        new Promise((r) => {
          finishStubborn = () => r({ text: "late" });
        }),
    });
    const { tool, state } = probe("fs_search");
    const s = make([honours, stubborn, tool]).open({ runId: "r", role: "coder", port: port() });
    expect(await call(sessions, s.sid, "fs_read")).toEqual({
      text: "timeout: fs_read took longer than 0.03 s",
      isError: true,
    });
    expect(aborted).toEqual(["fs_read"]);

    expect(s.wedged).toBe(false); // the honouring handler settled
    expect((await call(sessions, s.sid, "fs_list")).text).toMatch(/^timeout: /);
    expect(s.wedged).toBe(true);
    const next = call(sessions, s.sid, "fs_search", { n: 7 });
    await sleep(30);
    expect(state.order).toEqual([]); // the stubborn handler has not settled yet
    finishStubborn();
    expect((await next).text).toBe("done 7");
    expect(s.wedged).toBe(false);
  });

  it("close aborts the running call and the queued ones", async () => {
    const { tool } = probe();
    const s = make([tool]).open({ runId: "r", role: "coder", port: port() });
    const running = call(sessions, s.sid, "fs_read", { n: 1, ms: 5_000 });
    const queued = call(sessions, s.sid, "fs_read", { n: 2 });
    await sleep(5);
    s.close();
    expect((await running).text).toMatch(/^busy: .*closed/);
    expect((await queued).text).toMatch(/^busy: .*closed/);
    expect(log).toContainEqual(expect.objectContaining({ method: "session/close", code: "ok" }));
  });

  it("maps bad input, refusals, stale and throws to coded tool errors without leaking", async () => {
    const leaky = defineTool({
      name: "fs_write",
      description: "",
      input: z.strictObject({ path: z.string(), content: z.string() }),
      timeoutMs: 100,
      run: async (i) => {
        if (i.content === "stale") return { error: "stale", message: "Files changed: a.ts" };
        throw new Error(`boom ${i.content}`);
      },
    });
    const s = make([leaky]).open({ runId: "r", role: "coder", port: port() });
    const bad = await call(sessions, s.sid, "fs_write", { path: 7, content: "SECRET-1" });
    expect(bad.text).toMatch(/^invalid-input: path: /);
    expect(bad.text).not.toContain("SECRET");
    const thrown = await call(sessions, s.sid, "fs_write", {
      path: "src/a.ts",
      content: "SECRET-2",
    });
    expect(thrown).toEqual({ text: "internal: The tool failed.", isError: true });
    expect(s.stale).toBe(false);
    await call(sessions, s.sid, "fs_write", { path: "src/a.ts", content: "stale" });
    expect(s.stale).toBe(true);
    expect((await call(sessions, s.sid, "fs_delete")).text).toBe("unknown-tool: no such tool");
  });
});

describe("over real HTTP", () => {
  let host: McpHost | undefined;
  afterEach(async () => host?.close());

  const post = async (url: string, token: string, body: unknown) =>
    fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "MCP-Protocol-Version": "2025-11-25",
      },
      body: JSON.stringify(body),
    });

  it("serves a session, never logs the content, and 401s once revoked", async () => {
    const log: SafeLogEntry[] = [];
    const echo = defineTool({
      name: "fs_write",
      description: "echo",
      input: z.strictObject({ path: z.string(), content: z.string() }),
      timeoutMs: 1_000,
      run: async (i) => ({ text: `wrote ${i.path}` }),
    });
    host = await startMcpHost({ tools: [echo], log: (e) => log.push(e) });
    const s = host.sessions.open({ runId: "r", role: "coder", port: port() });
    const server = s.runOptions().mcpConfig?.servers.ce;
    const url = server?.url ?? "";
    const token = server?.headers?.Authorization?.slice("Bearer ".length) ?? "";
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp\/[0-9a-f]{32}$/);

    const canary = "CANARY-7f3a91";
    const res = await post(url, token, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "fs_write", arguments: { path: "src/a.ts", content: canary } },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ result: { content: [{ text: "wrote src/a.ts" }] } });
    expect(log).toContainEqual(
      expect.objectContaining({
        method: "tools/call",
        tool: "fs_write",
        path: "src/a.ts",
        code: "ok",
      }),
    );
    const logged = JSON.stringify(log);
    expect(logged).not.toContain(canary);
    expect(logged).not.toContain(token);
    expect(logged).not.toContain(s.sid);

    s.close();
    const after = await post(url, token, { jsonrpc: "2.0", id: 2, method: "ping" });
    expect(after.status).toBe(401);
    expect(after.headers.get("www-authenticate")).toBeNull();
  });
});
