/**
 * The generic LLM runner (R1, R/Q plan A2, A5–A7): one bot run of a role that works through the `ce` MCP server.
 *
 * **Session binding, in order (A5):**
 * 1. `openStorePort` over the running order, its kit view and world bound to that port (`RunContexts`), then
 *    `sessions.open`.
 * 2. `provider.run` with the session's run options. `onInit` runs `checkMcpInit` and requires `ce` exactly
 *    `connected`; on a failure the run is aborted and rejects with `ProviderError("exited")` (a crash retry). A run
 *    that never reports `system/init` fails the same way (fail closed).
 * 3. `session.close()` in `finally` (the loop aborts runs whose order left `running`, so that closes them too).
 * 4. A 2 s monitor: a `wedged` session aborts the run as a crash; a `stale` one stops it early and returns `done`
 *    with the overlay's writes and reads and `staleStopReport()`, so the commit reducer journals `order.rerun`.
 *
 * **Flags (A2).** Every run: `--tools ""` (asserted here), no plugin, strict MCP, `dontAsk`, `--allowedTools` = the
 * session's tools, `--setting-sources ""`, the role's `--json-schema`; the provider adds the slash-command and
 * dynamic-prompt flags (`S1_CLI_SETTINGS`). `workKey: "bot-<role>"` with no files keeps one cwd per role, so the
 * cached prefix (prompt + core skills) holds (A6).
 *
 * **One in-session retry, only for a bad report (A7).** After a `done` run the report is dry-run through `toRecords`
 * and the follow-up actions (`design.set` physics…) on a scratch reduce of the live workbench. A retry happens only
 * when that dry run is `invalid`, or when the CLI ended `success` without a valid structured output (its own schema
 * retries ran out). It never happens after max-turns, max-budget, a stale stop, a wedged session, an abort, an MCP
 * init failure or a crash. The retry runs once more on the same port (the overlay is kept) in a new session, with a
 * `RETRY` section; a second failure returns the raw outcome (the loop's `order.retry {schema}` stays the backstop).
 */
import {
  type AgentRunRequest,
  type AgentRunResult,
  ProviderError,
  type ProviderEvent,
  type ProviderInit,
  StudioRole,
} from "@ce/contracts";
import type { z } from "zod";
import { approvedBrief } from "../burrow/brief-gate";
import { runOnShare } from "../burrow/budgets";
import { MIN_RUN_BUDGET_USD } from "../burrow/constants";
import { reduce } from "../burrow/state";
import type { BotRunOutcome, BotRunRequest, BurrowAction, Clock, Workbench } from "../burrow/types";
import type { StudioKit } from "../kit";
import { BOT_ALLOWED_BUILTINS, checkMcpInit } from "../mcp/init-check";
import type { RunContexts, WorldLookup } from "../mcp/registry";
import type { McpSessions } from "../mcp/sessions";
import type { PlaySession } from "../play";
import { renderBriefMd } from "../project/engine-files";
import type { PortBlobs } from "../project/fs-port";
import { openStorePort } from "../project/store-port";
import { CLI_RUN_SETTINGS } from "../providers/claude/args";
import { SCHEMA_FAILURE } from "../providers/claude/stream";
import type { BotRun } from "../stages/bots/catalogue";
import { CATALOGUE_SCHEMAS } from "../stages/bots/catalogue";
import type { PromptSource } from "../stages/bots/prompts";
import { REPORT_ROLES, type ReportRole } from "../stages/bots/role-schemas";
import { staleStopReport, toRecords } from "../stages/bots/to-records";
import { buildStdin, type StdinInput } from "./stdin";

/** Below this much budget left, a bad report is not retried (the retry could not finish anyway). */
const MIN_RETRY_BUDGET_USD = MIN_RUN_BUDGET_USD;

type McpConfig = NonNullable<AgentRunRequest<unknown>["mcpConfig"]>;

/** How often the monitor checks the session for `wedged` and `stale` (A5). */
const MONITOR_MS = 2_000;

/** What the runner needs from the executor's deps. */
export interface LlmRunDeps {
  provider: import("@ce/contracts").AgentProvider;
  prompts: PromptSource;
  kit: StudioKit;
  sessions: McpSessions;
  contexts: RunContexts;
  store: { wb(): Workbench; blobs: PortBlobs };
  dataset: WorldLookup;
  clock: Clock;
}

type Done = Extract<BotRunOutcome, { kind: "done" }>;

/** One CLI attempt's result. */
type Attempt =
  | { kind: "ok"; output: unknown; costUsd: number }
  | { kind: "stale"; costUsd: number }
  | { kind: "schema"; issues: string[]; error: ProviderError; costUsd: number };

const isReportRole = (t: string): t is ReportRole =>
  (REPORT_ROLES as readonly string[]).includes(t);

const clip = (s: string, n: number): string => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length <= n ? t : `${t.slice(0, n - 1)}…`;
};

const SCHEMA_MESSAGES: ReadonlySet<string> = new Set(Object.values(SCHEMA_FAILURE));

/**
 * The run ended without a valid structured output (A7, S1 rows 5a/5c): `success` with no `structured_output`, the
 * CLI's `error_max_structured_output_retries`, or an output the zod schema refused. Never `error_max_turns` (that is
 * `exited`), a budget stop, a crash or an abort.
 */
function isSchemaFailure(e: unknown): e is ProviderError {
  return e instanceof ProviderError && e.kind === "bad-output" && SCHEMA_MESSAGES.has(e.message);
}

const abortError = (): Error => Object.assign(new Error("aborted"), { name: "AbortError" });

/**
 * Why the report's records would not apply, or null: `toRecords` invalid, or a follow-up (`design.set`…) the reducer
 * would refuse once the completion applied (the loop's own check, on a scratch reduce). Declines are not failures.
 */
function dryRunReport(wb: Workbench, role: ReportRole, done: Done, orderId: string): string | null {
  const r = toRecords({
    role,
    orderId,
    report: done.report,
    ...(done.writes !== undefined ? { writes: done.writes } : {}),
    ...(done.reads !== undefined ? { reads: done.reads } : {}),
    costUsd: done.costUsd,
  });
  if (r.kind === "invalid") return r.reason;
  if (r.kind === "declined") return null;
  const [head, ...rest] = r.actions;
  if (head === undefined || rest.length === 0 || head.t !== "order.complete") return null;
  let cur: Workbench;
  try {
    cur = reduce(wb, head).wb;
  } catch {
    return null; // the real commit decides (a stale read set reruns)
  }
  if (cur.orders[head.orderId]?.state !== "completed") return null;
  for (const a of rest as BurrowAction[]) {
    try {
      cur = reduce(cur, a).wb;
    } catch (e) {
      return `${a.t}: ${clip(e instanceof Error ? e.message : String(e), 300)}`;
    }
  }
  return null;
}

/** The session's MCP config with the CLI's per-server tool timeout on every server (S1 row 3). */
function withTimeout(c: McpConfig): McpConfig {
  return {
    servers: Object.fromEntries(
      Object.entries(c.servers).map(([k, v]) => [
        k,
        { ...v, timeout: CLI_RUN_SETTINGS.mcpServerTimeoutMs },
      ]),
    ),
  };
}

/** The system prompt: the role prompt, then its core skills (byte-identical for a role in a build). */
function systemPromptOf(prompt: string, core: string): string {
  return core === "" ? prompt : `${prompt.trimEnd()}\n\n${core}`;
}

/** The stdin input for an order, from the live workbench (A6). */
async function stdinInput(
  d: LlmRunDeps,
  req: BotRunRequest,
  variant: string | undefined,
): Promise<StdinInput> {
  const wb = d.store.wb();
  const o = req.order;
  const moduleId = o.module ?? o.spec.module;
  const module =
    moduleId === undefined ? undefined : wb.design?.modules.find((m) => m.id === moduleId);
  const brief = approvedBrief(wb);
  const cards = req.slice.refs.flatMap((s) => d.dataset.bySlug(s) ?? []);
  return {
    order: o,
    ...(variant !== undefined ? { variant } : {}),
    ...(module !== undefined ? { module, design: JSON.stringify(module, null, 1) } : {}),
    ...(brief !== undefined ? { brief: renderBriefMd(brief) } : {}),
    cards,
    mail: req.mail,
  };
}

/**
 * What a tester's or critic's runner adds to a run (Q2): the play session the `game_*` tools drive, the critic's
 * persona (its kit view adds the persona's core skills) and a tag that keeps the run ids of several runs of one order
 * apart (a second tester, the panel's personas).
 */
export interface RunExtras {
  play?: PlaySession;
  persona?: string;
  runTag?: string;
}

/** Runs one order on the generic runner. Rejects on provider errors (the loop classifies them). */
export async function runLlmBot(
  d: LlmRunDeps,
  req: BotRunRequest,
  run: BotRun,
  variant?: string,
  extras: RunExtras = {},
): Promise<BotRunOutcome> {
  const o = req.order;
  const role = StudioRole.parse(o.botType);
  if (run.tools !== "") throw new Error(`a ${o.botType} run must have no built-in tools`);
  const found: z.ZodType<unknown> | undefined = CATALOGUE_SCHEMAS[run.schema];
  if (found === undefined) throw new Error(`no output schema ${run.schema}`);
  const schema = found;
  if (role === "director") throw new Error("Director turns go through the Director runner");

  const wb = d.store.wb();
  const engine = approvedBrief(wb)?.brief.engine.value ?? wb.game?.engine;
  const kit = d.kit.forRole(role, {
    ...(engine !== undefined ? { engine } : {}),
    ...(extras.persona !== undefined ? { persona: extras.persona } : {}),
  });
  const systemPrompt = systemPromptOf(d.prompts.get(o.botType, variant), kit.core());
  const port = openStorePort({ wb: d.store.wb, orderId: o.id, blobs: d.store.blobs });
  const unbind = d.contexts.bind(port, {
    kit,
    world: d.dataset,
    ...(extras.play !== undefined ? { play: extras.play } : {}),
  });
  let costUsd = 0;
  let n = 0;

  /** One CLI run in a fresh session on the same port. */
  async function attempt(i: StdinInput, budgetUsd: number): Promise<Attempt> {
    n++;
    const session = d.sessions.open({
      runId: `${o.id}.${o.attempt}.${extras.runTag !== undefined ? `${extras.runTag}.` : ""}${n}`,
      role,
      port,
      orderId: o.id,
    });
    const options = session.runOptions();
    if (options.tools === undefined || options.tools.length !== 0) {
      session.close();
      throw new Error('a bot run must pass --tools ""');
    }
    const ctl = new AbortController();
    const onOuterAbort = () => ctl.abort(req.signal.reason);
    if (req.signal.aborted) onOuterAbort();
    else req.signal.addEventListener("abort", onOuterAbort, { once: true });
    let initFailure: string | undefined;
    let sawInit = false;
    let stop: "wedged" | "stale" | undefined;
    let cancelMonitor = (): void => {};
    const tick = () => {
      if (session.wedged) {
        stop = "wedged";
        ctl.abort(new Error("wedged"));
      } else if (session.stale) {
        stop = "stale";
        ctl.abort(new Error("stale"));
      } else {
        cancelMonitor = d.clock.setTimer(MONITOR_MS, tick);
      }
    };
    cancelMonitor = d.clock.setTimer(MONITOR_MS, tick);
    try {
      // On a share of the order's budget: held while it runs, settled with its cost by the one rule (Z-fix3).
      const r: AgentRunResult<unknown> = await runOnShare(req.budget, budgetUsd, (limitUsd) =>
        d.provider.run({
          stage: "bot",
          systemPrompt,
          prompt: buildStdin(i),
          workKey: `bot-${o.botType}`,
          output: schema,
          model: run.model,
          maxTurns: run.maxTurns,
          maxBudgetUsd: limitUsd,
          timeoutMs: run.timeoutMs,
          signal: ctl.signal,
          ...options,
          ...(options.mcpConfig !== undefined ? { mcpConfig: withTimeout(options.mcpConfig) } : {}),
          tools: [],
          settingSources: "",
          env: { ...options.env, ...CLI_RUN_SETTINGS.env },
          onInit: (init: ProviderInit) => {
            sawInit = true;
            const c = checkMcpInit(init, session, BOT_ALLOWED_BUILTINS);
            if (!c.ok && initFailure === undefined) {
              initFailure = c.reason;
              ctl.abort(new Error("mcp init"));
            }
          },
          onEvent: (e: ProviderEvent) => {
            if (e.type !== "rate-limit") return;
            req.onRateLimit?.({
              status: e.status,
              ...(e.utilization !== undefined ? { utilization: e.utilization } : {}),
              ...(e.resetsAt !== undefined ? { resetsAtMs: e.resetsAt * 1000 } : {}),
            });
          },
          onActivity: () => req.onActivity(),
          onSpawn: (pid, startedAt) => req.onSpawn(pid, startedAt),
          onProgress: (fieldPath, textDelta) => req.onProgress(fieldPath, textDelta),
        }),
      );
      if (initFailure !== undefined) {
        throw new ProviderError("exited", `MCP startup check failed: ${initFailure}`);
      }
      if (!sawInit) throw new ProviderError("exited", "the run reported no system/init");
      const cost = r.costUsd ?? 0;
      req.onUsage({
        ...(r.costUsd !== undefined ? { costUsd: r.costUsd } : {}),
        ...(r.usage?.cacheReadTokens !== undefined
          ? { cacheReadTokens: r.usage.cacheReadTokens }
          : {}),
        ...(r.usage?.cacheCreationTokens !== undefined
          ? { cacheCreationTokens: r.usage.cacheCreationTokens }
          : {}),
      });
      return { kind: "ok", output: r.output, costUsd: cost };
    } catch (e) {
      if (initFailure !== undefined) {
        throw new ProviderError("exited", `MCP startup check failed: ${initFailure}`);
      }
      if (stop === "wedged") {
        throw new ProviderError("exited", "a tool call hung past its timeout (wedged session)");
      }
      if (stop === "stale") {
        // A killed CLI usually reports nothing; count whatever it did report.
        return {
          kind: "stale",
          costUsd: (e instanceof ProviderError ? e.costUsd : undefined) ?? 0,
        };
      }
      if (req.signal.aborted) throw abortError();
      if (isSchemaFailure(e)) {
        return {
          kind: "schema",
          issues: [
            e.message === SCHEMA_FAILURE.shapeMismatch
              ? `The report did not match the required schema: ${clip(e.detail ?? e.message, 1500)}`
              : "You finished without a valid structured report. End with exactly one report in the required schema.",
          ],
          error: e,
          costUsd: e.costUsd ?? 0,
        };
      }
      throw e;
    } finally {
      cancelMonitor();
      req.signal.removeEventListener("abort", onOuterAbort);
      session.close();
    }
  }

  /**
   * What the next attempt may spend: the role's limit less what this run spent (and `pending`, an attempt not yet
   * counted), and never more than the order's share of the hard cap (Z-fix), which every attempt spends from.
   */
  const remaining = (pending = 0): number =>
    Math.max(
      0,
      Math.min(
        run.maxBudgetUsd - costUsd - pending,
        req.budget?.left() ?? Number.POSITIVE_INFINITY,
      ),
    );

  const staleDone = (): Done => {
    const out = port.outcome();
    return {
      kind: "done",
      writes: out.writes,
      reads: out.reads,
      report: staleStopReport(),
      costUsd,
    };
  };

  try {
    const input = await stdinInput(d, req, variant);
    let retried = false;
    let i = input;
    for (;;) {
      // The retry gets only what the first run left of the role's budget: both together stay ≤ maxBudgetUsd; and
      // no attempt gets more than is left of the order's share of the hard cap.
      const budgetUsd = remaining();
      if (budgetUsd < MIN_RETRY_BUDGET_USD) {
        throw new ProviderError("exited", "no budget left for this run under the hard cap");
      }
      const a = await attempt(i, budgetUsd);
      if (a.kind === "stale") {
        costUsd += a.costUsd;
        return staleDone();
      }
      if (a.kind === "schema") {
        // The raw outcome when it can't retry: the loop's bad-output path takes it.
        if (retried || remaining(a.costUsd) < MIN_RETRY_BUDGET_USD) throw a.error;
        costUsd += a.costUsd;
        retried = true;
        i = { ...input, retry: { issues: a.issues, staged: stagedPaths() } };
        continue;
      }
      costUsd += a.costUsd;
      const out = port.outcome();
      const done: Done = {
        kind: "done",
        writes: out.writes,
        reads: out.reads,
        report: a.output as Done["report"],
        costUsd,
      };
      if (retried || !isReportRole(o.botType)) return done;
      const why = dryRunReport(d.store.wb(), o.botType, done, o.id);
      if (why === null || remaining() < MIN_RETRY_BUDGET_USD) return done;
      retried = true;
      i = { ...input, retry: { issues: [why], staged: stagedPaths() } };
    }
  } catch (e) {
    // Every attempt's reported cost goes with the error (the earlier attempts' included).
    if (!(e instanceof ProviderError)) throw e;
    const total = (e.costUsd ?? 0) + costUsd;
    throw e.withCost(total > 0 ? total : undefined);
  } finally {
    unbind();
  }

  function stagedPaths() {
    return port.outcome().writes.map((w) => w.path);
  }
}
