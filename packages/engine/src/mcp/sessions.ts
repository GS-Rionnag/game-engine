/**
 * MCP sessions (WO12.W3, Phase W §1.4, §1.7, §1.9, §1.10). Each bot run gets a session: a 128-bit sid in the URL, a
 * 256-bit bearer token, its role's tools and one FsPort. W2's HTTP server finds it through `lookup`.
 *
 * - **One call at a time, in arrival order.** A per-session FIFO holds ≤ 32 waiting calls; past that, or after 30 s
 *   waiting, a call is answered `busy`. The CLI already serialises (W0 row 4); this is the guard, and it is what keeps
 *   FsPort calls from overlapping. The next call starts only when the previous handler has really settled, even if it
 *   ignored its signal and was already answered `timeout`.
 * - **Budget.** 600 calls per session, ≤ 30 of them `build_check`; a call past either is answered `budget`.
 * - **Timeouts.** Each tool's own (fs 10 s, strings 60 s, build 120 s) aborts the handler's signal and answers
 *   `timeout`; so do the client going away and the session closing.
 * - **Close** revokes the token (later requests get 401) and aborts in-flight and queued calls. A session closed with
 *   zero requests is logged as `mcp.unused`.
 * - **Safe log.** Only the sid prefix, method, tool, a valid project path, byte counts, ms and the result code; never
 *   arguments, content, tokens or error text.
 * - **Wedged.** A handler that ignored its abort and still runs past its timeout holds the queue; `wedged` says so,
 *   and Phase R should then close the run.
 *
 * **Caller contract (Phase R).** One session per run, opened over that run's order's port (`open` asserts the port's
 * role and order match the spec), and closed when the order leaves `running`, whatever the outcome.
 */
import { randomBytes } from "node:crypto";
import { type AgentRunRequest, ProjectPath, type StudioRole } from "@ce/contracts";
import type { FsPort } from "../project/fs-port";
import { type McpHttpServer, type McpHttpSession, startMcpHttpServer } from "./http-server";
import { createMcpProtocol, type ToolCallOutcome, type ToolRegistry } from "./protocol";
import {
  MCP_SERVER_NAME,
  type McpTool,
  QUEUE_WAIT_MS,
  roleTools,
  type ToolErrorCode,
  type ToolOutput,
  toolPermission,
} from "./registry";

/** Per-session call limits (§1.4). */
export const CALL_LIMITS = { queue: 32, queueWaitMs: QUEUE_WAIT_MS, calls: 600, buildChecks: 30 };
/** @public */
export type CallLimits = typeof CALL_LIMITS;

/**
 * The CLI env for a run (§1.7). `MCP_TIMEOUT` bounds startup only. The CLI's default tool timeout is 60 s (W0 row 9),
 * so `MCP_TOOL_TIMEOUT` is mandatory: above `build_check`'s 120 s plus the queue wait. Unverified until one run
 * confirms it (W0 "not covered").
 */
const MCP_RUN_ENV = { MCP_TIMEOUT: "10000", MCP_TOOL_TIMEOUT: "180000" } as const;

/** One safe log line. `sid` is an 8-character prefix. @public */
export interface SafeLogEntry {
  sid: string;
  method: "session/open" | "session/close" | "tools/call";
  tool?: string;
  path?: string;
  bytes?: number;
  ms?: number;
  code?: string;
}
/** @public */
export type SafeLog = (e: SafeLogEntry) => void;

type RunOptions = Pick<
  AgentRunRequest<unknown>,
  "mcpConfig" | "strictMcpConfig" | "allowedTools" | "permissionMode" | "env" | "tools"
>;

/** One bot run's MCP session. @public */
export interface McpSession {
  readonly sid: string;
  readonly runId: string;
  readonly role: StudioRole;
  /** A tool answered `stale`: the order read files that changed since; Phase R may stop the run early. */
  readonly stale: boolean;
  readonly closed: boolean;
  /** A handler ignored its abort and is still running past its timeout: later calls can only wait. Close the run. */
  readonly wedged: boolean;
  /** HTTP requests this session has served. */
  requests(): number;
  /** `mcp__ce__<tool>` for every tool the session lists. */
  toolPermissions(): string[];
  /** The partial `AgentRunRequest` that points a run at this session (§1.7). */
  runOptions(): RunOptions;
  close(): void;
}

/** @public */
export interface McpSessionSpec {
  runId: string;
  role: StudioRole;
  /** The running order's port; its `role` must equal `role`. */
  port: FsPort;
  /** The order the run works on; when given, it must equal the port's. */
  orderId?: string;
  /** Overrides `CALL_LIMITS.calls`. */
  callBudget?: number;
}

export interface McpSessions {
  open(spec: McpSessionSpec): McpSession;
  /** For the HTTP server: the live session for a sid, or undefined (unknown or revoked → 401). */
  lookup(sid: string): McpHttpSession | undefined;
  /** Closes every session (host shutdown). */
  closeAll(): void;
}

export interface McpSessionsOptions {
  /** The session URL for a sid (W2's `server.url`, always 127.0.0.1). */
  url(sid: string): string;
  tools: readonly McpTool[];
  log?: SafeLog;
  limits?: Partial<CallLimits>;
  serverInfo?: { name: string; version: string };
}

const SERVER_INFO = { name: "character-engine", version: "1" };
const encoder = new TextEncoder();

class Turn {
  constructor(readonly why: "busy" | "aborted" | "closed") {}
}

export function createMcpSessions(o: McpSessionsOptions): McpSessions {
  const limits: CallLimits = { ...CALL_LIMITS, ...o.limits };
  const live = new Map<string, { token: string; session: McpSession; http: McpHttpSession }>();

  const log = (e: SafeLogEntry) => {
    try {
      o.log?.(e);
    } catch {
      // A logger failure must never affect a call.
    }
  };

  function open(spec: McpSessionSpec): McpSession {
    if (spec.port.role !== spec.role) {
      throw new Error(
        `a ${spec.role} session needs a ${spec.role} port, not a ${spec.port.role} one`,
      );
    }
    if (spec.orderId !== undefined && spec.port.orderId !== spec.orderId) {
      throw new Error("the port belongs to another order");
    }
    const rt = roleTools(spec.role, o.tools);
    if (rt.tools.length === 0) throw new Error(`the ${spec.role} role has no MCP tools`);
    let sid = randomBytes(16).toString("hex");
    while (live.has(sid)) sid = randomBytes(16).toString("hex");
    const token = randomBytes(32).toString("base64url");
    const tag = sid.slice(0, 8);
    const budget = spec.callBudget ?? limits.calls;
    const closing = new AbortController();

    let requests = 0;
    let calls = 0;
    let buildChecks = 0;
    let waiting = 0;
    let stale = false;
    let closed = false;
    /** The call answered on abort whose handler had not settled yet; wedged while it still runs. */
    let stuck: { settled: boolean } | null = null;
    /** Resolves when the last admitted call's handler has settled. */
    let tail: Promise<void> = Promise.resolve();

    /** Waits for this call's turn: the previous call settled. Never rejects. */
    function waitTurn(prev: Promise<void>, signal: AbortSignal): Promise<Turn | null> {
      return new Promise((resolve) => {
        const done = (v: Turn | null) => {
          clearTimeout(timer);
          signal.removeEventListener("abort", onAbort);
          closing.signal.removeEventListener("abort", onClose);
          resolve(v);
        };
        const onAbort = () => done(new Turn("aborted"));
        const onClose = () => done(new Turn("closed"));
        const timer = setTimeout(() => done(new Turn("busy")), limits.queueWaitMs);
        signal.addEventListener("abort", onAbort, { once: true });
        closing.signal.addEventListener("abort", onClose, { once: true });
        if (signal.aborted) return onAbort();
        if (closing.signal.aborted) return onClose();
        prev.then(() => done(null));
      });
    }

    async function runTool(tool: McpTool, input: unknown, signal: AbortSignal) {
      const timeout = new AbortController();
      const timer = setTimeout(() => timeout.abort(new Error("tool timeout")), tool.timeoutMs);
      const all = AbortSignal.any([signal, timeout.signal, closing.signal]);
      const work = (async () => tool.run(input, { port: spec.port, signal: all }))();
      const state = { settled: false };
      const settled = work.then(
        (r): ToolOutput => r,
        (): ToolOutput => ({ error: "internal", message: "The tool failed." }),
      );
      settled.then(() => {
        state.settled = true;
      });
      const aborted = new Promise<ToolOutput>((resolve) => {
        const answer = () =>
          resolve(
            closing.signal.aborted
              ? { error: "busy", message: "This run's tool session has closed" }
              : {
                  error: "timeout",
                  message: `${tool.name} took longer than ${tool.timeoutMs / 1000} s`,
                },
          );
        if (all.aborted) answer();
        else all.addEventListener("abort", answer, { once: true });
      });
      aborted.then(() => {
        if (!state.settled) stuck = state;
      });
      try {
        return { out: await Promise.race([settled, aborted]), done: settled };
      } finally {
        settled.finally(() => clearTimeout(timer));
      }
    }

    function answer(
      tool: string,
      args: unknown,
      started: number,
      out: ToolOutput,
      logCode?: string,
    ): ToolCallOutcome {
      const result: ToolCallOutcome =
        "error" in out
          ? { text: `${out.error}: ${out.message}`, isError: true }
          : out.images !== undefined && out.images.length > 0
            ? { text: out.text, images: out.images }
            : { text: out.text };
      if ("error" in out && out.error === "stale") stale = true;
      const path = safePath(args);
      let imageBytes = 0;
      for (const im of result.images ?? []) imageBytes += im.data.length;
      log({
        sid: tag,
        method: "tools/call",
        tool,
        ...(path !== undefined ? { path } : {}),
        bytes: encoder.encode(result.text).length + imageBytes,
        ms: Math.round(performance.now() - started),
        code: logCode ?? ("error" in out ? out.error : "ok"),
      });
      return result;
    }

    const refusal = (error: ToolErrorCode, message: string): ToolOutput => ({ error, message });

    const registry: ToolRegistry = {
      list: () => rt.defs,
      async call(name, args, ctx) {
        const started = performance.now();
        const tool = rt.get(name);
        if (!tool) return answer(name, undefined, started, refusal("unknown-tool", "No such tool"));
        if (closed) {
          return answer(name, args, started, refusal("busy", "This run's tool session has closed"));
        }
        if (waiting >= limits.queue) {
          return answer(name, args, started, refusal("busy", "Too many tool calls are waiting"));
        }
        if (calls >= budget) {
          return answer(
            name,
            args,
            started,
            refusal("budget", `This run has used all ${budget} of its tool calls`),
          );
        }
        if (tool.buildCheck && buildChecks >= limits.buildChecks) {
          return answer(
            name,
            args,
            started,
            refusal("budget", `This run has used all ${limits.buildChecks} of its build checks`),
          );
        }
        calls++;
        if (tool.buildCheck) buildChecks++;

        const prev = tail;
        let release = () => {};
        const mine = new Promise<void>((r) => {
          release = r;
        });
        tail = mine;
        waiting++;
        const turn = await waitTurn(prev, ctx.signal);
        waiting--;
        if (turn !== null) {
          prev.then(release); // never ran: hand the turn on as soon as it would have come
          const out =
            turn.why === "busy"
              ? refusal("busy", `Waited ${limits.queueWaitMs / 1000} s for an earlier tool call`)
              : turn.why === "closed"
                ? refusal("busy", "This run's tool session has closed")
                : refusal("timeout", "The call was cancelled");
          return answer(name, args, started, out, turn.why === "aborted" ? "aborted" : undefined);
        }

        const parsed = tool.parse(args);
        if (!parsed.ok) {
          release();
          return answer(name, args, started, refusal("invalid-input", parsed.message));
        }
        const { out, done } = await runTool(tool, parsed.value, ctx.signal);
        done.then(release);
        return answer(name, args, started, out, ctx.signal.aborted ? "aborted" : undefined);
      },
    };

    const protocol = createMcpProtocol({ serverInfo: o.serverInfo ?? SERVER_INFO, registry });
    const http: McpHttpSession = {
      token,
      protocol: {
        handleBody: (raw, ctx) => {
          requests++;
          return protocol.handleBody(raw, ctx);
        },
      },
    };

    const session: McpSession = {
      sid,
      runId: spec.runId,
      role: spec.role,
      get stale() {
        return stale;
      },
      get closed() {
        return closed;
      },
      get wedged() {
        return stuck !== null && !stuck.settled;
      },
      requests: () => requests,
      toolPermissions: () => rt.tools.map((t) => toolPermission(t.name)),
      runOptions: () => ({
        mcpConfig: {
          servers: {
            [MCP_SERVER_NAME]: {
              type: "http",
              url: o.url(sid),
              headers: { Authorization: `Bearer ${token}` },
            },
          },
        },
        strictMcpConfig: true,
        permissionMode: "dontAsk",
        allowedTools: rt.tools.map((t) => toolPermission(t.name)),
        // `--tools ""`: no built-ins, so no ToolSearch deferral and no Bash/WebFetch (W0 rows 6, 8).
        tools: [],
        env: { ...MCP_RUN_ENV },
      }),
      close() {
        if (closed) return;
        closed = true;
        live.delete(sid);
        closing.abort(new Error("session closed"));
        log({
          sid: tag,
          method: "session/close",
          code: requests === 0 ? "mcp.unused" : "ok",
        });
      },
    };
    live.set(sid, { token, session, http });
    log({ sid: tag, method: "session/open", code: "ok" });
    return session;
  }

  return {
    open,
    lookup: (sid) => live.get(sid)?.http,
    closeAll() {
      for (const { session } of [...live.values()]) session.close();
    },
  };
}

/** A path argument worth logging: a valid project path, nothing else. */
function safePath(args: unknown): string | undefined {
  if (typeof args !== "object" || args === null) return undefined;
  const p = (args as Record<string, unknown>).path;
  return typeof p === "string" && ProjectPath.safeParse(p).success ? p : undefined;
}

/** The engine host's MCP server: one loopback HTTP server, its sessions, and one `close` for shutdown. */
export interface McpHost {
  readonly server: McpHttpServer;
  readonly sessions: McpSessions;
  close(): Promise<void>;
}

export async function startMcpHost(
  o: Omit<McpSessionsOptions, "url"> & {
    httpLimits?: Parameters<typeof startMcpHttpServer>[0]["limits"];
  },
): Promise<McpHost> {
  let server: McpHttpServer | undefined;
  const sessions = createMcpSessions({
    ...o,
    url: (sid) => {
      if (!server) throw new Error("the MCP server is not listening yet");
      return server.url(sid);
    },
  });
  server = await startMcpHttpServer({
    lookup: sessions.lookup,
    ...(o.httpLimits !== undefined ? { limits: o.httpLimits } : {}),
  });
  const s = server;
  return {
    server: s,
    sessions,
    async close() {
      sessions.closeAll();
      await s.close();
    },
  };
}
