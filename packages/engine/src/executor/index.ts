/**
 * The bot executor (R1, R/Q plan A1–A11): one `BotExecutor` for every maker order. Director turns never come here
 * (`createDirectorRunner`).
 *
 * **Routing (A1).**
 * - archivist: an order with dataset refs → the code path (lore cards from the lookup, no LLM); with none (a
 *   free-text query) → one Haiku run on the generic runner with the `world_*` tools.
 * - tester and critic: their own runners (Q2) when the host has a play server (`play`): the tester plays one session
 *   (a second, independent one to confirm `unwinnable`), the critic runs the panel (`tester.ts`, `critics.ts`).
 *   Without `play` they fall back to the generic runner (their `game_*` tools then answer `no-session`).
 * - designer, coder, artist, sound, scribe, builder, inspector → the generic runner (`llm-run.ts`).
 *
 * **Profile (A4).** Every role uses tools and the MCP server. `profile(type)` sees only the type, so the archivist
 * (whose code path uses neither) and the critic (whose vote/cross/judge variants use neither) still answer
 * `{true, true}`: the conservative answer (the longer watchdog idle, MCP memory counted). Telling them apart needs
 * the order, which the frozen `profile?(type)` does not get.
 *
 * Composition (the studio host, R2/Q2): register `createKitTools(contexts)`, `createWorldTools(contexts)` and
 * `createPlayTools(contexts)` with the MCP sessions, and pass the same `contexts` here; the executor binds each run's
 * kit view, world and play session to its port.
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
import { runCritics } from "./critics";
import { runLlmBot } from "./llm-run";
import { type PlayService, runTester } from "./tester";

export { createDirectorRunner } from "./director";
export type { PlayService } from "./tester";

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
  /** The play server (Q2): testers and critics play through it. Absent → they run on the generic runner. */
  play?: PlayService;
}

/** How a role's orders run. */
type Route = "code-archivist" | "tester" | "critic" | "llm";

const routeOf = (o: BotRunRequest["order"], play: boolean): Route =>
  o.botType === "archivist" && isCodeArchivist(o)
    ? "code-archivist"
    : play && (o.botType === "tester" || o.botType === "critic")
      ? o.botType
      : "llm";

const PROFILE = { usesTools: true, usesMcp: true } as const;

export function createBotExecutor(d: ExecutorDeps): BotExecutor {
  return {
    async run(req): Promise<BotRunOutcome> {
      const o = req.order;
      const route = routeOf(o, d.play !== undefined);
      if (route === "code-archivist") return runCodeArchivist(o, d.dataset);
      const run = resolveRun(entryOf(d.catalogue, o.botType));
      if (route === "tester" && d.play) return runTester({ ...d, play: d.play }, req, run);
      if (route === "critic" && d.play) return runCritics({ ...d, play: d.play }, req, run);
      return runLlmBot(d, req, run);
    },
    profile: (_type: MakerBotType) => PROFILE,
  };
}
