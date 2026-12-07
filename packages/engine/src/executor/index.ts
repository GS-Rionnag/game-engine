/**
 * The bot executor (R1, R/Q plan A1–A11): one `BotExecutor` for every maker order. Director turns never come here
 * (`createDirectorRunner`).
 *
 * **Routing (A1).**
 * - archivist: an order with dataset refs → the code path (lore cards from the lookup, no LLM); with none (a
 *   free-text query) → one Haiku run on the generic runner with the `world_*` tools.
 * - tester and critic: the generic runner until Q2 adds their own runners (`ROUTES`; the play tools are Q1's).
 * - designer, coder, artist, sound, scribe, builder, inspector → the generic runner (`llm-run.ts`).
 *
 * **Profile (A4).** Every role uses tools and the MCP server. `profile(type)` sees only the type, so the archivist
 * (whose code path uses neither) and the critic (whose vote/cross/judge variants use neither) still answer
 * `{true, true}`: the conservative answer (the longer watchdog idle, MCP memory counted). Telling them apart needs
 * the order, which the frozen `profile?(type)` does not get.
 *
 * Composition (the studio host, R2): register `createKitTools(contexts)` and `createWorldTools(contexts)` with the
 * MCP sessions, and pass the same `contexts` here; the executor binds each run's kit view and world to its port.
 */
import type { AgentProvider, MakerBotType } from "@ce/contracts";
import type { BotExecutor, BotRunOutcome, BotRunRequest, Clock, Workbench } from "../burrow/types";
import type { StudioKit } from "../kit";
import type { RunContexts, WorldLookup } from "../mcp/registry";
import type { McpSessions } from "../mcp/sessions";
import type { PortBlobs } from "../project/fs-port";
import { type Catalogue, entryOf, resolveRun } from "../stages/bots/catalogue";
import type { PromptSource } from "../stages/bots/prompts";
import { isCodeArchivist, runCodeArchivist } from "./archivist";
import { runLlmBot } from "./llm-run";

export { createDirectorRunner } from "./director";

export interface ExecutorDeps {
  provider: AgentProvider;
  catalogue: Catalogue;
  prompts: PromptSource;
  kit: StudioKit;
  sessions: McpSessions;
  /** The per-run tool context the kit and world tools read (the same object they were created with). */
  contexts: RunContexts;
  store: { wb(): Workbench; blobs: PortBlobs };
  dataset: WorldLookup & { worldSummary: string };
  clock: Clock;
}

/** How a role's orders run. Q2 replaces the tester's and critic's routes with their own runners. */
type Route = "code-archivist" | "llm";

const routeOf = (o: BotRunRequest["order"]): Route =>
  o.botType === "archivist" && isCodeArchivist(o) ? "code-archivist" : "llm";

const PROFILE = { usesTools: true, usesMcp: true } as const;

export function createBotExecutor(d: ExecutorDeps): BotExecutor {
  return {
    async run(req): Promise<BotRunOutcome> {
      const o = req.order;
      if (routeOf(o) === "code-archivist") return runCodeArchivist(o, d.dataset);
      const run = resolveRun(entryOf(d.catalogue, o.botType));
      return runLlmBot(d, req, run);
    },
    profile: (_type: MakerBotType) => PROFILE,
  };
}
