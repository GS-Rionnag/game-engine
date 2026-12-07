/**
 * R1 executor test harness: a canned provider that behaves like the CLI towards the engine's real MCP sessions (it
 * reports `system/init`, calls tools over JSON-RPC through the session's protocol, honours the abort signal), a
 * workbench with one running order over an in-memory project, and a fixture kit.
 */
import {
  type AgentProvider,
  type AgentRunRequest,
  type AgentRunResult,
  ProviderError,
  type ProviderInit,
  ROLE_WRITE_ROOTS,
  type StudioRole,
} from "@ce/contracts";
import type { LookupCard } from "../../src/burrow/director";
import type { BotRunRequest, OrderRecord, Workbench } from "../../src/burrow/types";
import { createBotExecutor, type ExecutorDeps } from "../../src/executor";
import { loadStudioKit, type StudioKit } from "../../src/kit";
import { createRunContexts, type McpTool, type RunContexts } from "../../src/mcp/registry";
import { createMcpSessions, type McpSessions } from "../../src/mcp/sessions";
import { FS_READ_TOOLS } from "../../src/mcp/tools/fs-read";
import { FS_WRITE_TOOLS } from "../../src/mcp/tools/fs-write";
import { createKitTools } from "../../src/mcp/tools/kit-tools";
import { createWorldTools } from "../../src/mcp/tools/world-tools";
import { loadCatalogue } from "../../src/stages/bots/catalogue";
import { createPromptSource } from "../../src/stages/bots/prompts";
import { FakeClock, makeOrder, makeRunRequest, makeWb } from "../burrow/helpers";
import { approved } from "../burrow/studio-fixtures";
import { type MemoryProject, memoryProject } from "../fixtures/memory-fs-port";
import { defaultRoles, defaultSkills, fixtureKit } from "../kit/fixture-kit";

/** What a scripted run can do while it "runs". */
export interface Cli {
  req: AgentRunRequest<unknown>;
  call(tool: string, args?: unknown): Promise<{ text: string; isError: boolean }>;
  /** Resolves never; rejects `cancelled` once the run's signal aborts. */
  untilAborted(): Promise<never>;
}

export type Script = (cli: Cli) => Promise<unknown>;

export interface CannedOptions {
  /** The init line; default: `ce` connected with exactly the allowed tools + StructuredOutput. */
  init?: (req: AgentRunRequest<unknown>) => ProviderInit | undefined;
  costUsd?: number;
}

/** A provider that runs one script per call (the last one repeats) and records every request. */
class CannedCli implements AgentProvider {
  readonly id = "claude" as const;
  readonly requests: AgentRunRequest<unknown>[] = [];
  constructor(
    private readonly sessions: McpSessions,
    private readonly scripts: Script[],
    private readonly o: CannedOptions = {},
  ) {}
  async detect() {
    return { installed: true };
  }
  async run<T>(req: AgentRunRequest<T>): Promise<AgentRunResult<T>> {
    const r = req as AgentRunRequest<unknown>;
    this.requests.push(r);
    const script = this.scripts[Math.min(this.requests.length - 1, this.scripts.length - 1)];
    if (!script) throw new Error("no script");
    const signal = r.signal ?? new AbortController().signal;
    const cancelled = () => new ProviderError("cancelled", "Run cancelled");
    if (signal.aborted) throw cancelled();
    const init =
      this.o.init !== undefined
        ? this.o.init(r)
        : {
            tools: ["StructuredOutput", ...(r.allowedTools ?? [])],
            skills: [],
            plugins: ["cc-plugin-privacy"],
            nonBuiltinPlugins: [],
            mcpServers: r.mcpConfig ? [{ name: "ce", status: "connected" }] : [],
          };
    r.onSpawn?.(4242, 1);
    if (init) r.onInit?.(init);
    const url = r.mcpConfig?.servers.ce?.url ?? "";
    const sid = url.slice(url.lastIndexOf("/") + 1);
    let id = 0;
    const cli: Cli = {
      req: r,
      call: async (tool, args = {}) => {
        if (signal.aborted) throw cancelled();
        const http = this.sessions.lookup(sid);
        if (!http) throw new Error("401: session closed");
        const reply = await http.protocol.handleBody(
          JSON.stringify({
            jsonrpc: "2.0",
            id: ++id,
            method: "tools/call",
            params: { name: tool, arguments: args },
          }),
          { protocolVersion: "2025-11-25", signal },
        );
        const body = JSON.parse(reply.body ?? "{}") as {
          result?: { content: { text: string }[]; isError?: boolean };
          error?: { message: string };
        };
        if (!body.result) throw new Error(`rpc error: ${body.error?.message}`);
        return { text: body.result.content[0]?.text ?? "", isError: body.result.isError === true };
      },
      untilAborted: () =>
        new Promise<never>((_, reject) => {
          if (signal.aborted) reject(cancelled());
          signal.addEventListener("abort", () => reject(cancelled()), { once: true });
        }),
    };
    const work = script(cli);
    const aborted = cli.untilAborted();
    aborted.catch(() => {});
    const output = await Promise.race([work, aborted]);
    return {
      output: output as T,
      durationMs: 1,
      ...(this.o.costUsd !== undefined ? { costUsd: this.o.costUsd } : {}),
      usage: { cacheReadTokens: 7, cacheCreationTokens: 3 },
    };
  }
}

const CARDS: LookupCard[] = [
  {
    slug: "lamp-keeper",
    name: "The Lamp Keeper",
    type: "character",
    summary: "Keeps the bridge lit.",
  },
  { slug: "old-bridge", name: "Old Bridge", type: "landmark", summary: "Stone and moss." },
  { slug: "odd-thing", name: "Odd", type: "not-a-type" },
];

const world = {
  worldSummary: "A small world.",
  bySlug: (s: string) => CARDS.find((c) => c.slug === s),
  search: (q: string, limit: number) => CARDS.filter((c) => c.slug.includes(q)).slice(0, limit),
};

let kitPromise: Promise<StudioKit> | undefined;
/** One fixture kit for the whole file (its folder lives in the OS temp dir). */
function testKit(): Promise<StudioKit> {
  kitPromise ??= (async () => {
    const k = fixtureKit(defaultSkills());
    return loadStudioKit(k.dir, k.lock, defaultRoles());
  })();
  return kitPromise;
}

export interface Harness {
  project: MemoryProject;
  sessions: McpSessions;
  provider: CannedCli;
  clock: FakeClock;
  deps: ExecutorDeps;
  order: OrderRecord;
  wb(): Workbench;
  request(over?: Partial<Omit<BotRunRequest, "order">>): BotRunRequest;
  run(
    over?: Partial<Omit<BotRunRequest, "order">>,
  ): ReturnType<ReturnType<typeof createBotExecutor>["run"]>;
}

/** One running `role` order over `seed`, its leases held, run by `scripts`. */
export async function harness(o: {
  role: Exclude<StudioRole, "director">;
  scripts: Script[];
  seed?: Record<string, string>;
  order?: Partial<OrderRecord>;
  wb?: Partial<Workbench>;
  canned?: CannedOptions;
  /** The session's tools (a function gets the harness's run contexts, e.g. for `createPlayTools`). */
  tools?: McpTool[] | ((contexts: RunContexts) => McpTool[]);
}): Promise<Harness> {
  const project = memoryProject(o.seed ?? { "src/main.ts": "export const main = 1;\n" });
  const writes = [...ROLE_WRITE_ROOTS[o.role]].filter(
    (g) => g !== "src/text/**" || o.role === "scribe",
  );
  const order = makeOrder({
    id: "o-1",
    botType: o.role,
    botId: `${o.role}-1`,
    state: "running",
    attempt: 1,
    ...(writes.length > 0 ? { writes } : {}),
    ...o.order,
  });
  const base = makeWb({
    orders: { [order.id]: order },
    leases: { held: (order.writes ?? []).map((glob) => ({ glob, order: order.id })) },
    brief: { records: [approved], approved: 1, nextVersion: 2 },
    ...o.wb,
  });
  const wb = (): Workbench => ({ ...base, files: project.files(), version: project.version() });
  const contexts = createRunContexts();
  const sessions = createMcpSessions({
    url: (sid) => `http://127.0.0.1:1/mcp/${sid}`,
    tools:
      typeof o.tools === "function"
        ? o.tools(contexts)
        : (o.tools ?? [
            ...FS_READ_TOOLS,
            ...FS_WRITE_TOOLS,
            ...createKitTools(contexts),
            ...createWorldTools(contexts),
          ]),
  });
  const provider = new CannedCli(sessions, o.scripts, o.canned);
  const clock = new FakeClock();
  const catalogue = loadCatalogue();
  const deps: ExecutorDeps = {
    provider,
    catalogue,
    prompts: createPromptSource(catalogue),
    kit: await testKit(),
    sessions,
    contexts,
    store: { wb, blobs: project.blobs },
    dataset: world,
    clock,
  };
  const executor = createBotExecutor(deps);
  const request = (over = {}) => makeRunRequest(order, over);
  return {
    project,
    sessions,
    provider,
    clock,
    deps,
    order,
    wb,
    request,
    run: (over = {}) => executor.run(request(over)),
  };
}
