/**
 * The MCP tool registry (WO12.W3, Phase W §1.5–1.6). A tool is a zod input schema, a server-side timeout and a
 * `run` that answers text or a coded refusal. `ROLE_TOOLS` decides which tools a role's session lists and runs; any
 * other name is `unknown-tool` (the protocol layer refuses it before a session ever sees it).
 *
 * Timeouts (§1.4): fs 10 s, `strings_extract` 60 s, `build_check` 120 s. Each one plus the 30 s queue wait stays under
 * the HTTP layer's 165 s backstop (W2), so the CLI always gets a proper `isError` timeout, never a raw 503.
 */
import type { StudioRole } from "@ce/contracts";
import { z } from "zod";
import type { FsPort, FsPortCode } from "../project/fs-port";
import { MCP_HTTP_LIMITS } from "./http-server";
import { TOOL_NAME_PATTERN, type ToolDef } from "./protocol";

/** The server's name in the CLI's MCP config, so a permission is `mcp__ce__<tool>`. */
export const MCP_SERVER_NAME = "ce";

/** Server-side timeouts by tool kind (§1.4). Each aborts the handler's signal. */
export const TOOL_TIMEOUTS = { fs: 10_000, strings: 60_000, build: 120_000 } as const;

/** How long a call may wait in its session's queue before it is answered `busy` (§1.4). */
export const QUEUE_WAIT_MS = 30_000;

/** Every code a tool result can carry (§2). @public */
export type ToolErrorCode =
  | FsPortCode
  | "unknown-tool"
  | "timeout"
  | "budget"
  | "busy"
  | "internal";

/** What a tool answers: text for the model, or a refusal it should read. */
export type ToolOutput = { text: string } | { error: ToolErrorCode; message: string };

/** What a tool runs against. `signal` aborts on the tool timeout, the client going away or the session closing. */
export interface ToolCtx {
  port: FsPort;
  signal: AbortSignal;
}

/** A registered tool; `input` is checked before `run` sees anything. */
export interface McpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  timeoutMs: number;
  /** Counts against the session's `build_check` budget. */
  buildCheck: boolean;
  parse(args: unknown): { ok: true; value: unknown } | { ok: false; message: string };
  run(input: unknown, ctx: ToolCtx): Promise<ToolOutput>;
}

/** Defines a tool. Throws on a bad name, or a timeout that would let the HTTP backstop answer first. */
export function defineTool<I>(t: {
  name: string;
  description: string;
  input: z.ZodType<I>;
  timeoutMs: number;
  buildCheck?: boolean;
  run(input: I, ctx: ToolCtx): Promise<ToolOutput>;
}): McpTool {
  if (!TOOL_NAME_PATTERN.test(t.name)) throw new Error(`invalid tool name "${t.name}"`);
  if (t.timeoutMs <= 0 || t.timeoutMs + QUEUE_WAIT_MS >= MCP_HTTP_LIMITS.handlerTimeoutMs) {
    throw new Error(`tool ${t.name}: timeout must leave room under the HTTP backstop`);
  }
  const schema = z.toJSONSchema(t.input, { io: "input" }) as Record<string, unknown>;
  delete schema.$schema;
  return {
    name: t.name,
    description: t.description,
    inputSchema: schema,
    timeoutMs: t.timeoutMs,
    buildCheck: t.buildCheck ?? false,
    parse(args) {
      const r = t.input.safeParse(args);
      if (r.success) return { ok: true, value: r.data };
      // Field paths and zod's messages only: never the given values.
      const issues = r.error.issues
        .slice(0, 3)
        .map((i) => `${i.path.length > 0 ? i.path.join(".") : "input"}: ${i.message}`);
      return { ok: false, message: issues.join("; ").slice(0, 300) };
    },
    run: (input, ctx) => t.run(input as I, ctx),
  };
}

const FS_READ = ["fs_read", "fs_list", "fs_search"] as const;
const FS_ALL = [...FS_READ, "fs_write", "fs_edit", "fs_delete"] as const;

/**
 * Which tools each role's session lists (§1.6). The designer's roots allow only `design.md`, so it has no edit or
 * delete; media tools arrive in R/P, `world_*` in R, the play server in Q.
 */
export const ROLE_TOOLS: Readonly<Record<StudioRole, readonly string[]>> = {
  coder: [...FS_ALL, "build_check"],
  builder: [...FS_ALL, "build_check"],
  scribe: FS_ALL,
  artist: FS_ALL,
  sound: FS_ALL,
  designer: [...FS_READ, "fs_write"],
  inspector: [...FS_READ, "strings_extract"],
  director: [],
  archivist: [],
  tester: [],
  critic: [],
};

/** The CLI permission for a tool on the `ce` server. */
export const toolPermission = (name: string): string => `mcp__${MCP_SERVER_NAME}__${name}`;

/** One role's tools: the registered tools `ROLE_TOOLS` grants it, in `ROLE_TOOLS` order. */
export interface RoleTools {
  readonly role: StudioRole;
  readonly tools: readonly McpTool[];
  readonly defs: readonly ToolDef[];
  get(name: string): McpTool | undefined;
}

/** The role's tools among `all`. A granted tool that is not registered yet (e.g. `build_check` before T17) is left out. */
export function roleTools(role: StudioRole, all: readonly McpTool[]): RoleTools {
  const byName = new Map<string, McpTool>();
  for (const t of all) {
    if (byName.has(t.name)) throw new Error(`tool ${t.name} is registered twice`);
    byName.set(t.name, t);
  }
  const tools = ROLE_TOOLS[role].flatMap((n) => byName.get(n) ?? []);
  const own = new Map(tools.map((t) => [t.name, t]));
  return {
    role,
    tools,
    defs: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
    get: (name) => own.get(name),
  };
}
