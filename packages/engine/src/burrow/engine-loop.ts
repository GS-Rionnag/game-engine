/**
 * The Burrow's order loop (WO11.B2b5): admission, starts, bot runs and their outcomes. The engine shell
 * (`engine.ts`) owns the journal, the Director and the build's ending; this module owns everything a
 * bot run touches. All time comes from the injected `Clock`; every state change goes through the
 * host's `commit` (journal → `reduce` → events), so the journal folds to the live state.
 *
 * - **pump:** settle orders attached to an ended target (decision 5), quota `tick`, then
 *   `scheduler.schedule` over a view of the workbench in which retries still in their backoff count as
 *   running (they hold capacity but can't start) and attached orders don't exist. Journals
 *   `order.admit`, changed `order.wait` reasons, and starts at most one order (the stagger). Arms one
 *   timer at the schedule's `wakeAt`.
 * - **A run:** `order.start` (attempt, read versions), the memo (a hit completes without a run), then,
 *   once the journal is flushed (write-ahead), the executor with the watchdog, PID ledger, progress and
 *   usage hooks. Progress and usage are journaled as `ephemeral` records.
 * - **Outcomes:** `done` → `order.complete`, then `checks.afterWrite` when the version moved; an
 *   Inspector's completion → `gate.result inspector` at the version its run read. `declined` →
 *   `order.end rejected`; `needs-input` → `order.end input-required` and a Director wake.
 * - **Errors** (`retry.classify`): retry → `order.retry` and a backoff timer; pause → the order is
 *   interrupted and re-queued (a pause is never a failure or an attempt), `crew.pause`, and for quota a
 *   resume timer at the reset (`quota.onRateEvent` enforces ≤ 2 waits and ≤ 24 h); to-director and
 *   fail → `order.end failed` (the failure wakes the Director); `not-installed` fails the build.
 * - The running set draining wakes the Director.
 * - **Executor profile** (WO11.B4-1, `executor.profile?(type)`): `usesTools` picks the watchdog idle
 *   (`WATCHDOG_IDLE_MS.tools` vs `.noTools`); `usesMcp` puts the type's live orders into the
 *   scheduler's `mcpOrders` (the MCP memory term). Without a profile every role uses tools and the MCP
 *   server.
 * - **Rate events** (`onRateLimit`): a non-rejected reading goes to `quota.onRateEvent` (utilization
 *   ≥ 0.8 halves the throttle, AIMD); a `rejected` one is left to the run's error, which pauses the
 *   crew as before (so a rejection is never counted twice).
 * - **Dataset glow:** an Archivist completion whose report has lore `cards` emits one ephemeral
 *   `dataset.opened` per card id that is a dataset slug.
 *
 * Records (WO12.B10, Phase N §2.2/§2.6):
 * - **Admission:** an order the scheduler's `checkWrites` refuses (`Schedule.refused`) fails once (`order.end failed`);
 *   it is never admitted.
 * - **Records:** a `done` run goes through `to-records.ts` inside the run's try: an `invalid` report (or a follow-up
 *   record the reducer would refuse, e.g. a Designer's physics off the brief's engine) takes the error path —
 *   `order.retry { kind: "schema" }` up to `MAX_REPORT_RETRIES`, then `order.end failed`; a `decline` is a declined
 *   outcome. The `order.complete` carries the fresh memo key; its follow-ups (`design.set`,
 *   `tester.report`) apply only when it completed the order (a stale read set re-runs it instead).
 * - **After a commit:** `checks.afterOrder(wb, order, written paths)` — the test build, its bounces, the re-check of the
 *   last passed route on a new clean build, every tester's `proof.result`, the Inspector's gate.
 * - **Memo:** the key adds the CLI version (`pins.cliVersions.claude`); a hit counts only while its read set is fresh.
 */
import {
  type BotId,
  DatasetSlug,
  type MakerBotType,
  type OrderId,
  type OrderState,
  type ProjectPath,
} from "@ce/contracts";
import { REPORT_ROLES, type ReportRole } from "../stages/bots/role-schemas";
import { toRecords } from "../stages/bots/to-records";
import { createRunBudget, failedRunCost, spendableUsd } from "./budgets";
import type { ChecksRunner } from "./checks-runner";
import { CREW_CAPS, MIN_RUN_BUDGET_USD, START_WINDOW_MS, WATCHDOG_IDLE_MS } from "./constants";
import { staleReads } from "./files";
import { mailFor } from "./mailbox";
import { memoKey, type ResultMemo } from "./memo";
import { isTerminal } from "./order-machine";
import type { PidLedger } from "./pid-ledger";
import { initialQuota, onRateEvent, type QuotaState, tick } from "./quota";
import type { ResourceProbe } from "./resources";
import { classify, WatchdogError } from "./retry";
import { type PrefixLeader, schedule } from "./scheduler";
import { reduce } from "./state";
import type {
  BotExecutor,
  BotReport,
  BotRunOutcome,
  BurrowAction,
  Clock,
  EventBody,
  OrderRecord,
  RunBudget,
  Workbench,
} from "./types";
import { createWatchdog, type Watchdog } from "./watchdog";
import { sliceFor } from "./workbench";

/** What the loop needs from the engine shell. */
export interface LoopHost {
  executor: BotExecutor;
  clock: Clock;
  resources: ResourceProbe;
  memo: ResultMemo;
  pidLedger: Pick<PidLedger, "record" | "remove">;
  checks: Pick<ChecksRunner, "afterOrder" | "drive">;
  /** The live workbench. */
  wb(): Workbench;
  /** The build is running and not ending. */
  live(): boolean;
  /** Journal → reduce → events. `false` when the action doesn't fit the state (nothing journaled). */
  commit(a: BurrowAction): boolean;
  /** Journals an unsynced `ephemeral` record and emits its event. */
  ephemeral(body: EventBody): void;
  /** Resolves once every record journaled so far is written. */
  flushed(): Promise<void>;
  /** Runs `fn` after every earlier step queued here (the loop's critical section). */
  serial(fn: () => Promise<void> | void): Promise<void>;
  /** A Director wake trigger. */
  trigger(reason: string): void;
  /** Ends the build as failed. */
  fail(reason: string): void;
  /** Asks for a full engine tick (budgets, pump, Director) soon. */
  kick(): void;
  /** Live runs' reservations under the hard cap, by run key (orders here, Director turns in the engine). */
  reserved: Map<string, number>;
}

export interface OrderLoop {
  pump(): void;
  /**
   * After every commit: aborts the runs of orders that ended (canceled by the Director or the engine), and, when the
   * action can unblock the engine's checks, schedules a drive (Z-L1e).
   */
  afterCommit(a?: BurrowAction): void;
  /** Runs the engine's next check now if one can start (Z-L1e); resolves how many actions it committed. */
  driveNow(): Promise<number>;
  /** Arms the quota resume timer (also used on resume). */
  armResume(at: number): void;
  /** Aborts every run and cancels every timer. */
  stop(): void;
}

/** The cost field of an ended run's action: only a positive spend is recorded. */
const paid = (usd: number): { costUsd?: number } => (usd > 0 ? { costUsd: usd } : {});

/** An ending the run's settle writes: its cost, and (when the order held a share) that the share is settled. */
const ended = (o: OrderRecord, usd: number): { costUsd?: number; settled?: true } => ({
  ...paid(usd),
  ...(o.budgetUsd !== undefined ? { settled: true as const } : {}),
});

/** Things in an error's text that must never reach the journal: keys, bearer tokens, long opaque strings, home dirs. */
const REDACT: readonly [RegExp, string][] = [
  [/sk-[A-Za-z0-9_-]{8,}/g, "[key]"],
  [/Bearer\s+\S+/gi, "Bearer [token]"],
  [/[A-Za-z0-9+/_=-]{40,}/g, "[redacted]"],
  [/[A-Za-z]:[\\/]Users[\\/][^\\/\s"']+/gi, "<home>"],
  [/\/(?:home|Users)\/[^/\s"']+/g, "<home>"],
];

/**
 * Why a run failed, for the journal (Z-L1c: a live run's crash must be diagnosable): the error's name, message and
 * detail (the adapter puts the exit code, signal and stderr tail there), on one line, redacted, at most 600 chars.
 */
function detailOf(error: unknown): { detail?: string } {
  if (!(error instanceof Error)) return {};
  const d = (error as { detail?: unknown }).detail;
  let t = `${error.name}: ${error.message}${typeof d === "string" && d !== "" ? ` | ${d}` : ""}`;
  for (const [re, to] of REDACT) t = t.replace(re, to);
  t = t.replace(/\s+/g, " ").trim();
  return { detail: t.length <= 600 ? t : `${t.slice(0, 599)}…` };
}

/** The cost a provider error carries (every attempt's, `ProviderError.withCost`), else 0. */
function costOf(error: unknown): number {
  const c = (error as { costUsd?: unknown } | null)?.costUsd;
  return typeof c === "number" && Number.isFinite(c) && c > 0 ? c : 0;
}

/**
 * What a run that did not complete spent (Z-fix3): what its provider runs reported — a reported $0 included — else the
 * one rule (`failedRunCost`): a run cut off before it reported anything (abort, watchdog, kill, timeout, crash) is
 * charged its whole share; a failure that spends nothing (rate limit, sign-in) costs $0.
 */
function spentBy(run: Run, outcome: BotRunOutcome | undefined, error: unknown): number {
  const b = run.budget;
  if (b === undefined) return costOf(error);
  if (outcome !== undefined || b.reported) return Math.max(b.spentUsd, costOf(error));
  if (run.hung || run.ctl.signal.aborted) return b.capUsd;
  return failedRunCost(error, b.capUsd);
}

interface Run {
  /** Its reservation's key (Z-fix2). */
  key: string;
  ctl: AbortController;
  /** `Workbench.version` when the run started: what it read. */
  startVersion: number;
  watchdog?: Watchdog;
  pid?: number;
  hung: boolean;
  /** The order's reservation under the hard cap (Z-fix), when the executor has `budgetOf`. */
  budget?: RunBudget;
}

const NO_MCP: ReadonlySet<OrderId> = new Set();
const STUDIO_PROFILE = { usesTools: true, usesMcp: true } as const;
/**
 * A report the engine can't record (it fails its schema, names an asset the run didn't write, or a follow-up
 * record such as `design.set` would be refused) is retried this many times, then the order fails to the Director.
 */
export const MAX_REPORT_RETRIES = 1;
const LIVE_STATES: readonly OrderState[] = ["queued", "admitted", "running"];

const clip = (s: string, n: number): string => (s.length <= n ? s : `${s.slice(0, n - 1)}…`);
const usd = (n: number): string => `$${n.toFixed(2)}`;
const noop = (): void => {};

const isAbort = (e: unknown): boolean =>
  typeof e === "object" && e !== null && (e as { name?: unknown }).name === "AbortError";

const errorKind = (e: unknown): unknown =>
  typeof e === "object" && e !== null ? (e as { kind?: unknown }).kind : undefined;

/** A run's report the engine can't record: the order retries (`MAX_REPORT_RETRIES`), then fails. */
class InvalidReport extends Error {
  constructor(readonly why: string) {
    super(`the report could not be recorded: ${why}`);
    this.name = "InvalidReport";
  }
}

const isReportRole = (t: string): t is ReportRole =>
  (REPORT_ROLES as readonly string[]).includes(t);

type Done = Extract<BotRunOutcome, { kind: "done" }>;

/**
 * A run as the actions that record it (§2.6): a role with a studio report goes through `to-records.ts`
 * (`invalid` throws `InvalidReport`, so the run's error path retries it; `decline` becomes a declined outcome);
 * any other role (critics) completes with its writes, reads and report as given. The first action is always the
 * `order.complete`; the follow-ups (`design.set`, `tester.report`) apply only when it completes the order.
 */
function studioRecords(
  o: OrderRecord,
  outcome: Done,
): { kind: "records"; actions: BurrowAction[] } | { kind: "declined"; reason: string } {
  if (!isReportRole(o.botType)) {
    return {
      kind: "records",
      actions: [
        {
          t: "order.complete",
          orderId: o.id,
          ...(outcome.writes !== undefined ? { writes: outcome.writes } : {}),
          ...(outcome.reads !== undefined ? { reads: outcome.reads } : {}),
          ...(outcome.report !== undefined ? { report: outcome.report } : {}),
          ...(outcome.noop !== undefined ? { noop: outcome.noop } : {}),
          costUsd: outcome.costUsd,
        },
      ],
    };
  }
  // A bare `noop` outcome (no report) is the report `{ noop }`.
  const report =
    outcome.report === undefined && outcome.noop !== undefined
      ? { noop: outcome.noop }
      : outcome.report;
  const r = toRecords({
    role: o.botType,
    orderId: o.id,
    report,
    ...(outcome.writes !== undefined ? { writes: outcome.writes } : {}),
    ...(outcome.reads !== undefined ? { reads: outcome.reads } : {}),
    costUsd: outcome.costUsd,
  });
  if (r.kind === "invalid") throw new InvalidReport(r.reason);
  return r;
}

/**
 * Why a run's follow-up records would be refused once its `order.complete` applied (a Designer's `design.set`
 * whose physics doesn't fit the approved brief, …), or null. Checked on a scratch reduce before anything is
 * journaled, so a completion is never accepted with its records refused (§8 B5 review). A refused or rerun
 * completion is left to the real commit.
 */
function followUpRefusal(wb: Workbench, actions: readonly BurrowAction[]): string | null {
  const [head, ...rest] = actions;
  if (head === undefined || rest.length === 0 || head.t !== "order.complete") return null;
  let cur: Workbench;
  try {
    cur = reduce(wb, head).wb;
  } catch {
    return null;
  }
  if (cur.orders[head.orderId]?.state !== "completed") return null;
  for (const a of rest) {
    try {
      cur = reduce(cur, a).wb;
    } catch (e) {
      return `${a.t}: ${e instanceof Error ? e.message : String(e)}`;
    }
  }
  return null;
}

/** The paths a completion committed (puts and deletions). */
const writtenPaths = (a: BurrowAction | undefined): ProjectPath[] =>
  a?.t === "order.complete" ? (a.writes ?? []).map((w) => w.path) : [];

/** The dataset slugs of an Archivist's report cards (deduped, in order). */
function reportCardSlugs(report: BotReport | undefined): string[] {
  const cards = report?.cards;
  if (!Array.isArray(cards)) return [];
  const out = new Set<string>();
  for (const c of cards) {
    const id = (c as { id?: unknown } | null)?.id;
    if (DatasetSlug.safeParse(id).success) out.add(id as string);
  }
  return [...out];
}

export function createOrderLoop(host: LoopHost): OrderLoop {
  const { clock } = host;
  const runs = new Map<OrderId, Run>();
  /** Retries in their backoff: order → earliest start. */
  const notBefore = new Map<OrderId, number>();
  /** Live runs' reservations under the hard cap (shared with the Director's turns), by run key (Z-fix2). */
  const reserved = host.reserved;
  let runSeq = 0;
  const retryTimers = new Map<OrderId, () => void>();
  const prefix: Record<string, PrefixLeader> = {};
  /** Heads-ups already delivered, per bot (journal seq). */
  const mailSeen = new Map<BotId, number>();
  let lastSpawnAt: number | undefined;
  let quota: QuotaState | undefined;
  let pumping = false;
  let cancelWake: (() => void) | undefined;
  let cancelResume: (() => void) | undefined;

  const cap = (wb: Workbench): number => CREW_CAPS[wb.config.crew].running;

  /**
   * The executor's profile of `type`, else the default rule: every role works on the project through tools and the
   * MCP server (§2.6).
   */
  function profileOf(type: MakerBotType): { usesTools: boolean; usesMcp: boolean } {
    return host.executor.profile?.(type) ?? STUDIO_PROFILE;
  }

  /** Live orders whose runs also start an MCP server (the scheduler's 750 MB term). */
  function mcpOrders(wb: Workbench): ReadonlySet<OrderId> {
    const ids = new Set<OrderId>();
    for (const o of Object.values(wb.orders)) {
      if (LIVE_STATES.includes(o.state) && profileOf(o.botType).usesMcp) ids.add(o.id);
    }
    return ids.size === 0 ? NO_MCP : ids;
  }

  /** The scheduler's view: backoff retries look running, attached orders are left out. */
  function view(wb: Workbench): Workbench {
    if (notBefore.size === 0 && !Object.values(wb.orders).some((o) => o.attachedTo)) return wb;
    const orders: Workbench["orders"] = {};
    for (const o of Object.values(wb.orders)) {
      if (o.attachedTo !== undefined && o.state === "queued") continue;
      orders[o.id] = notBefore.has(o.id) && o.state === "admitted" ? { ...o, state: "running" } : o;
    }
    return { ...wb, orders };
  }

  /** Orders attached to a target that ended are settled: the target's result stands for them. */
  function settleAttached(): void {
    const wb = host.wb();
    for (const o of Object.values(wb.orders)) {
      const target = o.attachedTo === undefined ? undefined : wb.orders[o.attachedTo];
      if (o.state !== "queued" || !target || !isTerminal(target.state)) continue;
      host.commit({
        t: "order.end",
        orderId: o.id,
        to: "canceled",
        reason: `attached to ${target.id}, which ended ${target.state}`,
      });
    }
  }

  function arm(wakeAt: number | undefined, now: number): void {
    cancelWake?.();
    cancelWake = undefined;
    if (wakeAt !== undefined && wakeAt > now) cancelWake = clock.setTimer(wakeAt - now, host.kick);
  }

  function pump(): void {
    if (pumping || !host.live()) return;
    pumping = true;
    try {
      settleAttached();
      const now = clock.now();
      const wb = host.wb();
      quota = tick(quota ?? initialQuota(cap(wb)), now, cap(wb));
      const s = schedule({
        wb: view(wb),
        now,
        res: host.resources.snapshot(),
        throttle: quota.throttle,
        prefix,
        ...(lastSpawnAt !== undefined ? { lastSpawnAt } : {}),
        mcpOrders: mcpOrders(wb),
      });
      // Studio: an order `checkWrites` refuses can never be admitted; it fails once (then it is terminal).
      for (const [id, reason] of Object.entries(s.refused ?? {})) {
        if (host.wb().orders[id]?.state !== "queued") continue;
        host.commit({
          t: "order.end",
          orderId: id,
          to: "failed",
          reason: `refused at admission: ${clip(reason, 300)}`,
        });
      }
      for (const id of s.admit) host.commit({ t: "order.admit", orderId: id });
      for (const [id, reason] of Object.entries(s.waits)) {
        const o = host.wb().orders[id];
        if (!o || o.waitReason === reason) continue;
        if (o.state === "queued" || o.state === "admitted") {
          host.commit({ t: "order.wait", orderId: id, reason });
        }
      }
      for (const id of s.start) launch(id);
      arm(s.wakeAt, now);
    } finally {
      pumping = false;
    }
  }

  function launch(id: OrderId): void {
    const wb = host.wb();
    const o = wb.orders[id];
    if (o?.state !== "admitted") return;
    // The hard cap is hard (Z-fix): the run gets its share of what is left under the cap, net of the running orders'
    // reservations; under the minimum it waits (a running order's end kicks the pump; with nothing running the
    // budget pause takes over).
    let budget: RunBudget | undefined;
    const roleBudget = host.executor.budgetOf?.(o.botType);
    if (roleBudget !== undefined) {
      // The role's budget is per ORDER, across every run of it (Z-L1d: a stale-read rerun and a crash retry each got
      // a fresh share, so one coder order was charged $7.73 against a $3 limit). What its earlier runs spent counts.
      const orderLeft = roleBudget - o.costUsd;
      if (!(orderLeft >= MIN_RUN_BUDGET_USD)) {
        host.commit({
          t: "order.end",
          orderId: id,
          to: "failed",
          reason: `the order spent its whole budget (${usd(o.costUsd)} of ${usd(roleBudget)}) over its runs; narrow the task or split the work`,
        });
        host.trigger("order-budget");
        return;
      }
      const share = Math.min(orderLeft, spendableUsd(wb, reserved));
      if (!(share >= MIN_RUN_BUDGET_USD)) return;
      budget = createRunBudget(share);
    }
    const attempt = Math.max(1, o.attempt);
    const start = { t: "order.start", orderId: id, attempt, readVersions: {} } as const;
    if (!host.commit(budget ? { ...start, budgetUsd: budget.capUsd } : start)) return;
    const now = clock.now();
    lastSpawnAt = now;
    const p = prefix[o.prefixKey];
    const leaderDone = p !== undefined && isTerminal(host.wb().orders[p.leader]?.state ?? "failed");
    if (!p || (p.firstEventAt === undefined && leaderDone)) {
      prefix[o.prefixKey] = { leader: id, startedAt: now };
    }
    const run: Run = {
      ctl: new AbortController(),
      startVersion: host.wb().version,
      hung: false,
      key: `order:${id}:${++runSeq}`,
      ...(budget !== undefined ? { budget } : {}),
    };
    runs.set(id, run);
    // Held until the run settled and its cost is recorded, whatever happens to the order meanwhile (Z-fix2).
    if (budget !== undefined) reserved.set(run.key, budget.capUsd);
    void execute(id, run);
  }

  async function execute(id: OrderId, run: Run): Promise<void> {
    const wb = host.wb();
    const o = wb.orders[id] as OrderRecord;
    let outcome: BotRunOutcome | undefined;
    let records: BurrowAction[] | undefined;
    let error: unknown;
    let key: string | undefined;
    let fresh = false;
    try {
      const bot = wb.bots[o.botId];
      if (!bot) throw new Error(`there is no bot ${o.botId}`);
      const slice = sliceFor(wb, o);
      const mail = mailFor(wb, bot.id, mailSeen.get(bot.id) ?? 0);
      mailSeen.set(bot.id, wb.seq);
      // The CLI version frozen at build start (B9).
      const cli = wb.config.pins.cliVersions.claude ?? "";
      key = memoKey({
        promptFileHash: wb.config.pins.promptHashes[o.botType] ?? "",
        model: cli,
        effort: o.botType,
        inputSlice: { spec: o.spec, slice, mail },
        cliVersion: cli,
      });
      const hit = await host.memo.get(key).catch(() => undefined);
      // A remembered result counts only while everything it read is unchanged (else it would commit stale, re-run on
      // the same hit and escalate); the files it wrote are checked by the memo itself (`hasBlob`).
      const usable =
        hit?.kind === "done" && staleReads(host.wb().files ?? {}, hit.reads ?? []).length === 0;
      if (hit?.kind === "done" && usable) {
        outcome = { ...hit, costUsd: 0 };
      } else {
        await host.flushed(); // write-ahead: `order.start` is on disk before the process exists
        if (run.ctl.signal.aborted)
          throw Object.assign(new Error("aborted"), { name: "AbortError" });
        const tools = profileOf(o.botType).usesTools;
        run.watchdog = createWatchdog(
          clock,
          {
            startWindowMs: START_WINDOW_MS,
            idleMs: tools ? WATCHDOG_IDLE_MS.tools : WATCHDOG_IDLE_MS.noTools,
          },
          () => {
            run.hung = true;
            run.ctl.abort(new WatchdogError());
          },
        );
        fresh = true;
        outcome = await host.executor.run({
          order: o,
          bot,
          slice,
          mail,
          signal: run.ctl.signal,
          ...(run.budget !== undefined ? { budget: run.budget } : {}),
          onActivity: () => {
            run.watchdog?.touch();
            const p = prefix[o.prefixKey];
            if (p?.leader === id && p.firstEventAt === undefined) {
              p.firstEventAt = clock.now();
              host.kick(); // releases the same-prefix hold
            }
          },
          // Recorded at once with the spawn time; the ledger fills in the OS start time itself.
          onSpawn: (pid, spawnedAt) => {
            run.pid = pid;
            host.pidLedger.record({ pid, spawnedAt, buildId: wb.buildId, orderId: id }).catch(noop);
          },
          onProgress: (fieldPath, textDelta) => {
            if (!runs.has(id) || !host.live()) return;
            host.ephemeral({
              type: "order.progress",
              orderId: id,
              fieldPath: clip(fieldPath, 200),
              textDelta: clip(textDelta, 4000),
            });
          },
          onRateLimit: (e) => {
            // A rejection reaches the engine as the run's error (and pauses there): never twice.
            if (!runs.has(id) || !host.live() || e.status === "rejected") return;
            const w = host.wb();
            const before = quota?.throttle;
            quota = onRateEvent(quota ?? initialQuota(cap(w)), e, clock.now(), cap(w)).q;
            if (quota.throttle !== before) host.kick();
          },
          onUsage: (u) => {
            if (!runs.has(id) || !host.live()) return;
            host.ephemeral({
              type: "usage.updated",
              status: "ok",
              role: o.botType,
              ...(u.costUsd !== undefined ? { costUsd: Math.max(0, u.costUsd) } : {}),
              ...(u.cacheReadTokens !== undefined ? { cacheReadTokens: u.cacheReadTokens } : {}),
              ...(u.cacheCreationTokens !== undefined
                ? { cacheCreationTokens: u.cacheCreationTokens }
                : {}),
            });
          },
        });
      }
      // The report becomes records here, inside the try, so an unrecordable one takes the error path.
      if (outcome.kind === "done") {
        const r = studioRecords(o, outcome);
        if (r.kind === "declined") outcome = { kind: "declined", reason: r.reason };
        else records = r.actions;
      }
    } catch (e) {
      outcome = undefined;
      records = undefined;
      error = e;
    }
    run.watchdog?.stop();
    if (run.pid !== undefined) host.pidLedger.remove(run.pid).catch(noop);
    await host.serial(() =>
      settle(
        id,
        run,
        outcome,
        records,
        run.hung ? new WatchdogError() : error,
        fresh ? key : undefined,
      ),
    );
  }

  async function settle(
    id: OrderId,
    run: Run,
    outcome: BotRunOutcome | undefined,
    records: BurrowAction[] | undefined,
    error: unknown,
    putKey: string | undefined,
  ): Promise<void> {
    if (runs.get(id) === run) runs.delete(id);
    const release = () => reserved.delete(run.key);
    const o = host.wb().orders[id];
    const spent = spentBy(run, outcome, error);
    if (!host.live() || !o || o.state !== "running") {
      // Ended meanwhile (canceled mid-run): what the run spent still counts, recorded on its own; that also settles
      // the share the order still holds (Z-fix3).
      const cost =
        outcome?.kind === "done" ? Math.max(outcome.costUsd, run.budget?.spentUsd ?? 0) : spent;
      if (o && host.live() && (cost > 0 || o.budgetUsd !== undefined)) {
        host.commit({ t: "order.cost", orderId: id, costUsd: Math.max(0, cost) });
      }
      release();
      host.kick();
      return;
    }
    if (outcome?.kind === "done" && records) {
      // A completed run is charged what it reported or what its provider runs spent, whichever is more (Z-fix4).
      const paidUsd = Math.max(outcome.costUsd, run.budget?.spentUsd ?? 0);
      await onDone(o, { ...outcome, costUsd: paidUsd }, records, putKey, release);
    } else if (outcome && outcome.kind !== "done") onOutcome(o, outcome, spent);
    else onError(o, error, spent);
    release();
    host.kick();
    const drained = !Object.values(host.wb().orders).some((x) => LIVE_STATES.includes(x.state));
    if (drained && host.live()) host.trigger("drain");
  }

  /** A declined run ends rejected; a run that needs input waits for the Director. */
  function onOutcome(o: OrderRecord, outcome: Exclude<BotRunOutcome, Done>, spent: number): void {
    if (outcome.kind === "declined") {
      host.commit({
        t: "order.end",
        orderId: o.id,
        to: "rejected",
        reason: outcome.reason,
        ...ended(o, spent),
      });
      return;
    }
    if (outcome.kind === "needs-input") {
      host.commit({
        t: "order.end",
        orderId: o.id,
        to: "input-required",
        reason: outcome.question,
        ...ended(o, spent),
      });
      host.trigger("input-required");
    }
  }

  /**
   * A run's records (§2.6): the `order.complete` (with the fresh memo key), then — only when it completed the
   * order (a stale read set re-runs it instead) — its follow-ups, the memo, the Archivist's dataset glow and
   * `checks.afterOrder` with the committed paths (builds, bounces, the tester's proof, the Inspector's gate). A
   * follow-up the reducer would refuse makes the whole report unrecordable (retried like a schema failure).
   */
  async function onDone(
    o: OrderRecord,
    outcome: Done,
    records: BurrowAction[],
    putKey: string | undefined,
    release: () => void,
  ): Promise<void> {
    const refusal = followUpRefusal(host.wb(), records);
    if (refusal !== null) {
      onError(o, new InvalidReport(refusal), outcome.costUsd);
      return;
    }
    const [head, ...rest] = records;
    if (head?.t !== "order.complete") return;
    // Always the fresh key (absent for a memo hit): a re-run records the key it was computed with.
    const ok = host.commit({
      ...head,
      costUsd: Math.max(head.costUsd, outcome.costUsd),
      ...(putKey !== undefined ? { memoKey: putKey } : {}),
    });
    if (!ok && (outcome.costUsd > 0 || host.wb().orders[o.id]?.budgetUsd !== undefined)) {
      host.commit({ t: "order.cost", orderId: o.id, costUsd: Math.max(0, outcome.costUsd) });
    }
    // The cost is in `wb.costUsd` now: the reservation goes before the (long) checks.
    release();
    if (!ok || host.wb().orders[o.id]?.state !== "completed") return;
    for (const a of rest) if (!host.commit(a)) return;
    if (putKey !== undefined) host.memo.put(putKey, outcome).catch(noop);
    if (o.botType === "archivist") {
      for (const slug of reportCardSlugs(head.report)) {
        host.ephemeral({ type: "dataset.opened", botId: o.botId, slug });
      }
    }
    const actions = await host.checks.afterOrder(host.wb(), o.id, writtenPaths(head));
    for (const a of actions) {
      if (!host.live()) return;
      host.commit(a);
    }
  }

  /** A report that can't be recorded: one more run (`MAX_REPORT_RETRIES`), then the order fails to the Director. */
  function onInvalid(o: OrderRecord, why: string, spent: number): void {
    if (Math.max(1, o.attempt) <= MAX_REPORT_RETRIES) {
      host.commit({ t: "order.retry", orderId: o.id, kind: "schema", delayMs: 0, ...paid(spent) });
      return;
    }
    host.commit({
      t: "order.end",
      orderId: o.id,
      to: "failed",
      reason: `The bot's report could not be recorded: ${clip(why, 300)}`,
      ...ended(o, spent),
    });
  }

  function onError(o: OrderRecord, error: unknown, spent: number): void {
    if (error instanceof InvalidReport) {
      onInvalid(o, error.why, spent);
      return;
    }
    if (isAbort(error)) {
      // Nobody but the engine aborts a run; a run whose order is still live was cut by a stop.
      host.commit({
        t: "order.end",
        orderId: o.id,
        to: "canceled",
        reason: "the run was stopped",
        ...ended(o, spent),
      });
      return;
    }
    const now = clock.now();
    const d = classify(error, Math.max(1, o.attempt));
    switch (d.action) {
      case "retry": {
        const retry = {
          t: "order.retry",
          orderId: o.id,
          kind: d.kind,
          delayMs: d.delayMs,
        } as const;
        if (!host.commit({ ...retry, ...paid(spent), ...detailOf(error) })) {
          return;
        }
        if (d.delayMs > 0) {
          notBefore.set(o.id, now + d.delayMs);
          retryTimers.get(o.id)?.();
          retryTimers.set(
            o.id,
            clock.setTimer(d.delayMs, () => {
              notBefore.delete(o.id);
              retryTimers.delete(o.id);
              host.kick();
            }),
          );
        }
        return;
      }
      case "pause": {
        const wb = host.wb();
        let resumesAt: number | undefined;
        if (d.reason === "quota") {
          const r = onRateEvent(
            quota ?? initialQuota(cap(wb)),
            {
              status: "rejected",
              ...(d.resumesAt !== undefined ? { resetsAtMs: d.resumesAt } : {}),
            },
            now,
            cap(wb),
          );
          quota = r.q;
          if (r.fail !== undefined || r.pauseUntil === undefined) {
            host.fail(r.fail ?? "rate-limited");
            return;
          }
          resumesAt = r.pauseUntil;
        }
        const why = d.reason === "quota" ? "the usage limit was hit" : "Claude Code is signed out";
        host.commit({
          t: "order.end",
          orderId: o.id,
          to: "interrupted",
          reason: `paused: ${why}`,
          ...ended(o, spent),
        });
        host.commit({ t: "order.requeue", orderId: o.id });
        host.commit({
          t: "crew.pause",
          reason: d.reason,
          ...(resumesAt !== undefined ? { resumesAt } : {}),
        });
        if (resumesAt !== undefined) armResume(resumesAt);
        return;
      }
      case "to-director":
        host.commit({
          t: "order.end",
          orderId: o.id,
          to: "failed",
          reason: d.reason,
          ...ended(o, spent),
          ...detailOf(error),
        });
        return;
      case "fail":
        if (errorKind(error) === "not-installed") {
          host.fail("not-installed");
          return;
        }
        host.commit({
          t: "order.end",
          orderId: o.id,
          to: "failed",
          reason: d.reason,
          ...ended(o, spent),
          ...detailOf(error),
        });
        return;
    }
  }

  function armResume(at: number): void {
    cancelResume?.();
    cancelResume = clock.setTimer(Math.max(0, at - clock.now()), () => {
      cancelResume = undefined;
      if (host.live() && host.wb().crew.paused?.reason === "quota") {
        host.commit({ t: "crew.resume" });
      }
      host.kick();
    });
  }

  /**
   * The actions after which the engine's checks may be startable (Z-L1e): a build result (test or play), any order
   * end (completed, failed, refused at admission, canceled, retried, its cost recorded), a check's own result. L1
   * run 5: the last maker settled while a Builder order still waited, so the drive after that settle saw a live maker;
   * the Builder was then refused at admission (no settle, no drive), and nothing started the tester.
   */
  const DRIVE_ON: ReadonlySet<BurrowAction["t"]> = new Set([
    "build.result",
    "order.complete",
    "order.end",
    "order.retry",
    "order.cost",
    "order.rerun",
    "proof.result",
    "fuzz.result",
    "strings.result",
    "canon.result",
    "gate.result",
    "critics.result",
    "brief.approve",
    "design.set",
  ]);
  let driveQueued = false;

  /** Runs the engine's next check, if any can start, on the serial queue; commits what it answers. */
  async function driveNow(): Promise<number> {
    if (!host.live() || !host.checks.drive) return 0;
    let n = 0;
    for (const a of await host.checks.drive(host.wb())) {
      if (!host.live()) break;
      if (host.commit(a)) n += 1;
    }
    if (n > 0) host.kick();
    return n;
  }

  function scheduleDrive(): void {
    if (driveQueued || !host.checks.drive) return;
    driveQueued = true;
    void host.serial(async () => {
      driveQueued = false;
      await driveNow();
    });
  }

  function afterCommit(a?: BurrowAction): void {
    if (a !== undefined && DRIVE_ON.has(a.t)) scheduleDrive();
    if (runs.size === 0) return;
    const wb = host.wb();
    for (const [id, run] of runs) {
      const st = wb.orders[id]?.state;
      if (st !== undefined && st !== "running" && isTerminal(st) && !run.ctl.signal.aborted) {
        run.ctl.abort();
      }
    }
  }

  function stop(): void {
    for (const run of runs.values()) {
      run.watchdog?.stop();
      if (!run.ctl.signal.aborted) run.ctl.abort();
    }
    for (const cancel of retryTimers.values()) cancel();
    retryTimers.clear();
    notBefore.clear();
    cancelWake?.();
    cancelResume?.();
    cancelWake = undefined;
    cancelResume = undefined;
  }

  return { pump, afterCommit, driveNow, armResume, stop };
}
