/**
 * The Director runner (R1, R/Q plan A8): one Director turn is one CLI run with `--json-schema DirectorTurn`, no
 * built-in tools and **no MCP** (lookups stay engine-side, B4-1). The system prompt is `director.md` plus the
 * summary's static prefix (the rules, the playbook and the world map), so it is the same for every turn of a build;
 * stdin is the marker, then the ledger and the delta. A stable cwd (`workKey: "bot-director"`) keeps the cache.
 *
 * Like a bot run, the CLI's `system/init` is checked (`checkNoToolInit`: no MCP server, no tool but
 * `StructuredOutput`, no skill, slash command or non-builtin plugin); a failure aborts the turn as a crash, and so
 * does a run that never reports init. `pids` lets the composition record the child in the PID ledger (and drop it
 * when the turn ends), as the engine loop does for bot runs.
 */
import { type AgentProvider, DirectorTurn, ProviderError } from "@ce/contracts";
import { runOnShare } from "../burrow/budgets";
import type { DirectorRunner, DirectorSummary, RunBudget } from "../burrow/types";
import { checkNoToolInit } from "../mcp/init-check";
import { type Catalogue, entryOf, resolveRun } from "../stages/bots/catalogue";
import type { PromptSource } from "../stages/bots/prompts";
import { botMarker, neutralize } from "./stdin";

/** The PID ledger hooks of a Director run. */
export interface DirectorPids {
  record(pid: number, spawnedAt: number): void;
  remove(pid: number): void;
}

export function createDirectorRunner(d: {
  provider: AgentProvider;
  catalogue: Catalogue;
  prompts: PromptSource;
  pids?: DirectorPids;
}): DirectorRunner {
  const run = resolveRun(entryOf(d.catalogue, "director"));
  if (run.tools !== "" || run.mcp.length > 0) throw new Error("the Director runs with no tools");
  const runner = async (s: DirectorSummary, signal: AbortSignal, budget?: RunBudget) => {
    const ctl = new AbortController();
    const onOuter = () => ctl.abort(signal.reason);
    if (signal.aborted) onOuter();
    else signal.addEventListener("abort", onOuter, { once: true });
    let initFailure: string | undefined;
    let sawInit = false;
    let pid: number | undefined;
    const crash = (why: string) =>
      new ProviderError("exited", `Director startup check failed: ${why}`);
    try {
      // On a share of the turn's budget (Z-fix3): settled with its cost by the one rule, cut-off runs included.
      const r = await runOnShare(budget, run.maxBudgetUsd, (limitUsd) =>
        d.provider.run({
          stage: "bot",
          systemPrompt: `${d.prompts.get("director").trimEnd()}\n\n${s.static}`,
          prompt: [botMarker("director"), neutralize(s.ledger), neutralize(s.delta)].join("\n\n"),
          workKey: "bot-director",
          output: DirectorTurn,
          model: run.model,
          tools: [],
          settingSources: "",
          strictMcpConfig: true,
          maxTurns: run.maxTurns,
          maxBudgetUsd: limitUsd,
          timeoutMs: run.timeoutMs,
          signal: ctl.signal,
          onSpawn: (p, startedAt) => {
            pid = p;
            d.pids?.record(p, startedAt);
          },
          onInit: (init) => {
            sawInit = true;
            const c = checkNoToolInit(init);
            if (!c.ok && initFailure === undefined) {
              initFailure = c.reason;
              ctl.abort(new Error("init"));
            }
          },
        }),
      );
      if (initFailure !== undefined) throw crash(initFailure);
      if (!sawInit) throw crash("the run reported no system/init");
      return r.output;
    } catch (e) {
      if (initFailure !== undefined) throw crash(initFailure);
      throw e;
    } finally {
      signal.removeEventListener("abort", onOuter);
      if (pid !== undefined) d.pids?.remove(pid);
    }
  };
  // The engine reserves this much of the hard cap before each turn (Z-fix2).
  return Object.assign(runner, { budgetUsd: run.maxBudgetUsd });
}
