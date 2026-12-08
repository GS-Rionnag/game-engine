/**
 * The Burrow engine shell (WO11.B2b5, spec §4.1–§4.7): wires the pure modules and adapters into one
 * journaled, deterministic (under an injected `Clock`) orchestrator loop. The order loop lives in
 * `engine-loop.ts`; this module owns the journal, the Director, the checks after a refused finish, the
 * customer's commands and the build's ending.
 *
 * Every state change is one `BurrowAction`: journaled (fsynced per `needsSync`), reduced, and its events
 * emitted with `buildId`, `seq` (0, 1, 2… per engine, like the fixed pipeline) and `at`. An action that
 * doesn't fit the state is dropped unjournaled (`options.onDropped` sees it). So `fold(journal)` always
 * equals the live workbench.
 *
 * Director wakes (`wake.ts`, debounced): at start (no debounce), when the running set drains, on an
 * order failure, rejection or bounce, on customer messages and answers, on a refused
 * finish, on mailbox flags, and after a turn that leaves nothing live (the stall counter then forces the
 * final turn). No turn starts while a question card is open: chat sent then is journaled (never taken as
 * the answer, never canceling anything) and reaches the Director with the answers. A turn is forced when
 * `checkBudgets` says `forceFinal`. No budget fails a build and time never stops one: the soft $ cap
 * sends the Director one notice, and the hard $ cap, the order limit or the Director turn limit each
 * journal one `crew.pause { reason: "budget" }` (no Director turn runs meanwhile) and leave the choice
 * to the player. A "continue" lifts that limit one step (`continueStep`), so each step pauses once. The CLI versions are pinned at `build.start` (`pins.cliVersions`).
 *
 * Studio (WO12.B10): customer commands — studio answers, the brief approval, a remix's `project.import`, a budget
 * raise, a finding waiver, any `crew.resume` the customer asks for — are journaled with `origin: "host"`, and the live
 * reduce gets the same origin as a replay of the record. No Director turn runs while a round is open or a brief waits
 * for approval (unless the customer wrote meanwhile). Turns get the project's input keys and the round cards'
 * context from `deps.studio`; the ledger shows records at other keys as stale.
 *
 * Engine files (R2, A1/A3): `deps.studio.derive` answers the engine writes the records imply (`game.write`, `brief.md`
 * and `game.json`, the seeded starter, lore and the world module). It runs on the serial queue after a host approval or
 * import, on resume, and after every order commit before `checks.afterOrder` (so a gate build reads a `game.json`
 * equal to `wb.game`); its actions are journaled engine-origin. `deps.studio.beforeFinish` (the play build at the
 * final key) runs before `build.finish` is journaled. `engineWrite` lets the host journal engine-origin results it
 * computed off the queue (the board's play build).
 *
 * Endings: before `build.finish` / `build.fail` is journaled, live orders are canceled and their runs
 * aborted, so the ending's event is the last one. A finish emits `build.completed` with a `gameId` the
 * caller saves under (the build id); `done` carries
 * the title and pitch too (the event's contract has no field for them).
 */
import type { BriefEdits, CardContext, EngineEvent, StudioAnswer } from "@ce/contracts";
import { pendingRevisionBlocksMakers } from "./brief-gate";
import {
  type BudgetDecision,
  type BudgetRaise,
  checkBudgets,
  continueStep,
  createRunBudget,
  decideBudget,
  spendableUsd,
} from "./budgets";
import type { ChecksRunner } from "./checks-runner";
import { MIN_RUN_BUDGET_USD } from "./constants";
import { type DatasetLookup, runDirectorTurn } from "./director";
import { createOrderLoop } from "./engine-loop";
import { evaluateFinish, type GateKeys } from "./gates";
import { needsSync } from "./journal-codec";
import { flagsFor } from "./mailbox";
import type { ResultMemo } from "./memo";
import { isTerminal } from "./order-machine";
import type { PidLedger } from "./pid-ledger";
import type { ResourceProbe } from "./resources";
import { type BurrowPins, planResume, type ResumePlan } from "./resume";
import { reduce } from "./state";
import type {
  BotExecutor,
  BurrowAction,
  BurrowConfig,
  Clock,
  DatasetIndex,
  DirectorRunner,
  EventBody,
  JournalOrigin,
  JournalRecord,
  RunBudget,
  Workbench,
} from "./types";
import { due, onTrigger, onTurnEnd, onTurnStart, WAKE_IDLE, type WakeState } from "./wake";
import { emptyWorkbench } from "./workbench";

/**
 * The engine-run checks: the checks after an order's commit (`afterOrder`: builds, bounces, the tester's proof,
 * re-checks, the Inspector's gate), and the checks a refused finish needs. @public
 */
export type GateChecks = Pick<ChecksRunner, "afterOrder" | "onFinishRefused" | "drive">;

/**
 * What a studio build needs from the host besides the checks (Phase N 2.3, 2.4): the project's current input keys
 * (A3's `BuildChecks.keys`, for the Director's validation, ledger and finish gates) and the context the engine builds
 * a question round's cards from. Without it a studio Director turn runs without keys (no finish passes) and asks no
 * round. @public
 */
export interface StudioHost {
  keys(wb: Workbench): Promise<GateKeys>;
  cards(wb: Workbench): CardContext;
  /** The engine writes the records imply now (idempotent: `[]` when everything is in place). */
  derive?(wb: Workbench): Promise<BurrowAction[]>;
  /** What to journal right before `build.finish` (the play build at the final key). */
  beforeFinish?(wb: Workbench): Promise<BurrowAction[]>;
}

/** A remix's `project.import` (blobs already copied), journaled as the customer's right after `build.start`. @public */
export type ProjectImport = Omit<Extract<BurrowAction, { t: "project.import" }>, "t">;

/** Where records go: a `JournalWriter`, or anything with its `append`. @public */
export interface BurrowJournal {
  append(r: JournalRecord, opts?: { sync?: boolean }): Promise<void>;
}

/** The world the Director plans in: the slug index (`validateTurn`) and the summary's world map. @public */
export interface BurrowDataset {
  index: DatasetIndex;
  worldSummary: string;
  /** The Director's rules, catalogue and playbook; the ledger's default otherwise. */
  staticRules?: string;
  /** Answers the Director's free `lookup`s (deterministic; no bot run). Without it they answer nothing. */
  lookup?: DatasetLookup;
}

/** Engine tuning and debug hooks. @public */
export interface BurrowEngineOptions {
  /** The new build's id; a random UUID otherwise. */
  newBuildId?: () => string;
  /** The Director wake debounce (default `DIRECTOR_DEBOUNCE_MS`). */
  debounceMs?: number;
  /** Sees every action dropped because it didn't fit the state (debugging, tests). */
  onDropped?: (a: BurrowAction, error: unknown) => void;
  /** The id a finished build is saved under (`build.completed.gameId`); the build id otherwise. */
  gameId?: string;
}

export interface BurrowEngineDeps {
  executor: BotExecutor;
  director: DirectorRunner;
  journal: BurrowJournal;
  clock: Clock;
  resources: ResourceProbe;
  memo: ResultMemo;
  pidLedger: Pick<PidLedger, "record" | "remove">;
  checks: GateChecks;
  dataset: BurrowDataset;
  /** Studio builds: input keys and the round cards' context. */
  studio?: StudioHost;
  onEvent(e: EngineEvent): void;
  config?: BurrowEngineOptions;
}

/** How a build ended. @public */
export interface BurrowResult {
  status: "finished" | "failed" | "canceled";
  reason?: string;
  /** Finished builds: what to save the game under, and its title and pitch. */
  gameId?: string;
  title?: string;
  pitch?: string;
}

export interface BurrowEngine {
  /**
   * Starts a build; returns its id. `opts.import` makes it a remix: the parent project, journaled (host origin)
   * right after `build.start`; a refused import fails the build.
   */
  start(prompt: string, config: BurrowConfig, opts?: { import?: ProjectImport }): string;
  /**
   * Continues a build from its journal (sweep the PID ledger first: `prepareResume`): replays the
   * events, interrupts and re-queues the orders the journal left in flight (`planResume`). `pins` are
   * the app's current prompt hashes and CLI version (default: the build's own); the returned plan's
   * `replayFrom` names the first completed order they invalidate (the engine doesn't replay by itself).
   */
  resume(records: readonly JournalRecord[], pins?: BurrowPins): ResumePlan;
  /** A customer chat message: never cancels orders, wakes the Director (unless a card is open). */
  message(text: string): void;
  /** Studio: the customer's answers to question round `round`. False when refused (wrong round, bad values...). */
  answerRound(round: number, answers: StudioAnswer[]): boolean;
  /** Studio: the customer approves brief `version` (with edits: the explicit "approve with edits" button). */
  approveBrief(version: number, edits?: BriefEdits): boolean;
  /** The customer raises a budget limit (the needs-you card's "raise"); `resumeCrew` then continues. */
  raiseBudget(raise: BudgetRaise): boolean;
  /** The customer waives a finding (a fuzz win's needs-you card). False when refused. */
  waiveFinding(findingId: string, reason: string): boolean;
  /**
   * The host journals engine-origin actions it computed (the play build): `fn` runs on the serial queue with the
   * live workbench, and each action it answers is committed in order (a refused one is dropped). Answers how many
   * were committed; 0 once the build ended.
   */
  engineWrite(fn: (wb: Workbench) => BurrowAction[] | Promise<BurrowAction[]>): Promise<number>;
  cancel(): void;
  /** Pause the crew: nothing new starts, in-flight work finishes. */
  pause(): void;
  /** Lifts a customer or sign-in pause (a quota pause lifts itself at the reset). */
  resumeCrew(): void;
  /** The live workbench (undefined before `start` / `resume`). */
  workbench(): Workbench | undefined;
  done: Promise<BurrowResult>;
}

type Ending = Extract<BurrowAction, { t: "build.finish" | "build.fail" }>;

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** The text every soft-cap notice to the Director starts with (a resumed build finds it again). */
const SOFT_NOTICE_TAG = "Budget notice:";

/** The config a build starts with: a copy, so the CLI versions it pins are frozen (B9). */
function startConfig(config: BurrowConfig): BurrowConfig {
  const { pins } = config;
  return {
    ...config,
    pins: { ...pins, promptHashes: { ...pins.promptHashes }, cliVersions: { ...pins.cliVersions } },
  };
}

export function createBurrowEngine(deps: BurrowEngineDeps): BurrowEngine {
  const { clock, config: opts = {} } = deps;
  let wb: Workbench | undefined;
  let nextSeq = 1;
  let eventSeq = 0;
  let startedAt = 0;
  /** The build is ending: no new work, no new turns; commits still allowed until `closed`. */
  let ending = false;
  /** The final event is out: nothing more is journaled or emitted. */
  let closed = false;
  let ws: WakeState = WAKE_IDLE;
  let directorCtl: AbortController | undefined;
  /** Live runs' reservations under the hard cap (order runs and Director turns), by run key (Z-fix2). */
  const reserved = new Map<string, number>();
  let directorSeq = 0;
  /** The journal seq the engine last tried to drive its checks at before a Director turn (Z-L1e). */
  let driveTriedAt = -1;
  let cancelDirectorTimer: (() => void) | undefined;
  let flagSeq = 0;
  /** The soft-cap notice went to the Director. */
  let softNoticed = false;
  let tail: Promise<void> = Promise.resolve();
  let queue: Promise<void> = Promise.resolve();
  let kickQueued = false;
  let resolveDone!: (r: BurrowResult) => void;
  const done = new Promise<BurrowResult>((r) => {
    resolveDone = r;
  });

  const live = (): boolean => wb !== undefined && wb.status === "running" && !ending;
  const current = (): Workbench => wb as Workbench;
  /** `reduce` ignores the workbench for `build.start`; anything else needs the live one. */
  const baseFor = (a: BurrowAction): Workbench => {
    if (a.t === "build.start") return emptyWorkbench(a.buildId, a.prompt, a.config);
    if (!wb) throw new Error(`${a.t} before build.start`);
    return wb;
  };

  // ── Journal, reduce, emit ─────────────────────────────────────────────────────────────────────

  function emit(body: EventBody): void {
    if (closed || !wb) return;
    const at = new Date(clock.now()).toISOString();
    deps.onEvent({ ...body, buildId: wb.buildId, seq: eventSeq++, at } as EngineEvent);
  }

  function append(r: JournalRecord): void {
    const p = deps.journal.append(r, { sync: needsSync(r) }).catch((e: unknown) => crash(e));
    tail = tail.then(() => p);
  }

  /**
   * Journals and reduces one action. `origin: "host"` marks a customer command (answers, approval, import, a budget
   * raise or continue): the record carries it and the live reduce gets it, exactly as a replay of the record does.
   */
  function commit(a: BurrowAction, origin?: JournalOrigin): boolean {
    if (closed || (!wb && a.t !== "build.start")) return false;
    const rec: JournalRecord = {
      seq: nextSeq,
      at: clock.now(),
      a,
      ...(origin === "host" ? { origin } : {}),
    };
    let r: ReturnType<typeof reduce>;
    try {
      r = reduce(baseFor(a), a, { seq: rec.seq, at: rec.at, ...(origin ? { origin } : {}) });
    } catch (e) {
      opts.onDropped?.(a, e);
      return false;
    }
    nextSeq += 1;
    wb = r.wb;
    append(rec);
    for (const ev of r.events) {
      emit(ev);
      wakeOn(ev);
    }
    loop.afterCommit(a);
    return true;
  }

  function ephemeral(body: EventBody): void {
    if (closed || !wb) return;
    append({ seq: nextSeq++, at: clock.now(), ephemeral: body });
    emit(body);
  }

  /** The journal failed: nothing can be trusted to disk any more. */
  function crash(e: unknown): void {
    if (closed) return;
    ending = true;
    stopAll();
    emit({ type: "build.failed", reason: "engine-crashed", detail: errorText(e).slice(0, 2000) });
    closed = true;
    resolveDone({ status: "failed", reason: `the journal failed: ${errorText(e)}` });
  }

  function serial(fn: () => Promise<void> | void): Promise<void> {
    const run = queue.then(fn);
    queue = run.catch((e: unknown) => {
      if (!closed) void endBuild({ t: "build.fail", reason: "engine-crashed" }, errorText(e));
    });
    return queue;
  }

  /** Journals what `deps.studio.derive` answers (call inside `serial`). */
  async function deriveNow(): Promise<void> {
    const derive = deps.studio?.derive;
    if (!derive || !live()) return;
    for (const a of await derive(current())) {
      if (!live()) return;
      commit(a);
    }
  }

  /** The engine files failed to write: the Director hears it, nothing crashes; the next derive retries. */
  function deriveFailed(e: unknown, orderId?: string): BurrowAction {
    return {
      t: "message",
      msg: {
        from: "engine",
        to: directorId(),
        kind: "heads-up",
        text: `The engine could not write its own files${orderId ? ` after order ${orderId}` : ""} (${errorText(e).slice(0, 200)}); it retries after the next change. No build ran.`,
        ...(orderId !== undefined ? { orderId } : {}),
      },
    };
  }

  const deriveSoon = (): void => {
    if (!deps.studio?.derive) return;
    void serial(async () => {
      try {
        await deriveNow();
      } catch (e) {
        if (live()) commit(deriveFailed(e));
      }
    });
  };

  // ── Wakes and the Director ────────────────────────────────────────────────────────────────────

  function wakeOn(ev: EventBody): void {
    switch (ev.type) {
      case "order.failed":
      case "order.rejected":
        trigger(ev.type);
        return;
      case "message.sent":
        if (ev.kind === "bounce") trigger("bounce");
        else if (ev.from !== "engine" && ev.from !== "customer" && wb) {
          if (flagsFor(wb, { sinceSeq: flagSeq }).length > 0) trigger("flags");
          flagSeq = wb.seq;
        }
        return;
    }
  }

  function trigger(_reason: string, debounceMs = opts.debounceMs): void {
    if (!live()) return;
    ws = onTrigger(ws, clock.now(), debounceMs);
    armDirector();
  }

  function armDirector(): void {
    cancelDirectorTimer?.();
    cancelDirectorTimer = undefined;
    if (ws.running || !ws.pending || ws.dueAt === undefined) return;
    const wait = ws.dueAt - clock.now();
    if (wait > 0) cancelDirectorTimer = clock.setTimer(wait, kick);
    else kick();
  }

  /**
   * The customer has the next move: a question round is open, or a brief proposal waits for approval (unless the
   * customer wrote meanwhile: the Director may answer with a revision). No Director turn runs then, so waiting never
   * burns turns or trips the stall counter.
   */
  function awaitingCustomer(w: Workbench): boolean {
    if ((w.questions?.rounds ?? []).some((r) => r.answers === undefined)) return true;
    return w.pendingCustomer.length === 0 && pendingRevisionBlocksMakers(w);
  }

  /** The current input keys (none without a studio host). */
  async function keysOf(w: Workbench): Promise<GateKeys | undefined> {
    return deps.studio ? deps.studio.keys(w) : undefined;
  }

  function maybeDirector(): void {
    const w = current();
    const now = clock.now();
    if (!live() || awaitingCustomer(w) || w.crew.paused?.reason === "budget" || !due(ws, now)) {
      return;
    }
    // Before any Director turn (Z-L1e): when the engine can start its next check at this state, it does, and no turn
    // is spent waiting for it. One attempt per journal state; with nothing to start the turn runs as usual.
    if (deps.checks.drive && driveTriedAt !== w.seq && !directorCtl) {
      driveTriedAt = w.seq;
      void serial(async () => {
        await loop.driveNow();
      }).then(() => kick());
      return;
    }
    // The hard cap is hard for the Director too (Z-fix2): its turn reserves a share first, or waits for one.
    let budget: RunBudget | undefined;
    const turnKey = `director:${++directorSeq}`;
    const limit = deps.director.budgetUsd;
    if (limit !== undefined) {
      const share = Math.min(limit, spendableUsd(w, reserved));
      if (!(share >= MIN_RUN_BUDGET_USD)) return;
      budget = createRunBudget(share);
      reserved.set(turnKey, share);
      // Journaled (synced) before the run: a turn in flight when the app dies is charged its share on resume.
      commit({ t: "director.start", budgetUsd: share });
    }
    const spent = () => (budget !== undefined && budget.spentUsd > 0 ? budget.spentUsd : 0);
    ws = onTurnStart(ws, now);
    // Never a forced final turn while work runs (Z-L1e): an order the engine just started (its own check) is progress.
    const forced =
      checkBudgets(w, now, startedAt).forceFinal &&
      !Object.values(w.orders).some(
        (o) => o.state === "queued" || o.state === "admitted" || o.state === "running",
      );
    const ctl = new AbortController();
    directorCtl = ctl;
    const cards = deps.studio?.cards(w);
    // Write-ahead (Z-fix4): the turn's `director.start` is on disk (fsynced) before the CLI exists.
    const started = tail;
    started
      .then(() => {
        if (ctl.signal.aborted) throw Object.assign(new Error("aborted"), { name: "AbortError" });
        return keysOf(w);
      })
      .then((keys) =>
        runDirectorTurn(
          w,
          {
            runner: deps.director,
            idx: deps.dataset.index,
            ...(deps.dataset.lookup !== undefined ? { lookup: deps.dataset.lookup } : {}),
            worldSummary: deps.dataset.worldSummary,
            ...(deps.dataset.staticRules !== undefined
              ? { staticRules: deps.dataset.staticRules }
              : {}),
            clock,
            signal: ctl.signal,
            ...(keys !== undefined ? { keys } : {}),
            ...(cards !== undefined ? { cards } : {}),
            ...(budget !== undefined ? { budget } : {}),
          },
          forced,
        ),
      )
      .then(
        (actions) =>
          serial(() =>
            applyTurn(withTurnCost(actions, spent()), ctl, () => reserved.delete(turnKey)),
          ),
        (e: unknown) =>
          serial(async () => {
            if (ctl.signal.aborted || !live()) return;
            const cost = spent();
            commit({
              t: "director.failed",
              reason: errorText(e).slice(0, 300),
              ...(cost > 0 ? { costUsd: cost } : {}),
            });
            await endBuild({ t: "build.fail", reason: "engine-crashed" });
          }),
      )
      .finally(() => {
        reserved.delete(turnKey);
        kick();
      });
  }

  /** The turn's spend on its first `director.turn` / `director.failed` record (Z-fix2). */
  function withTurnCost(actions: BurrowAction[], costUsd: number): BurrowAction[] {
    if (!(costUsd > 0)) return actions;
    const i = actions.findIndex((a) => a.t === "director.turn" || a.t === "director.failed");
    if (i < 0) return actions;
    return actions.map((a, j) => (j === i ? ({ ...a, costUsd } as BurrowAction) : a));
  }

  /** Drops what a turn computed on an older workbench can no longer do (cancel an ended order…). */
  function fit(a: BurrowAction): BurrowAction {
    if (a.t !== "director.turn") return a;
    const w = current();
    const { cancel, retire, ...rest } = a.turn;
    const c = (cancel ?? []).filter((id) => {
      const o = w.orders[id];
      return o !== undefined && !isTerminal(o.state);
    });
    const r = (retire ?? []).filter((id) => w.bots[id]?.alive === true);
    const turn = {
      ...rest,
      ...(c.length > 0 ? { cancel: c } : {}),
      ...(r.length > 0 ? { retire: r } : {}),
    };
    return { ...a, turn };
  }

  async function applyTurn(
    actions: BurrowAction[],
    ctl: AbortController,
    /** Releases the turn's reservation once its cost is recorded (its first record), before its orders start. */
    costRecorded: () => void = () => {},
  ): Promise<void> {
    if (directorCtl === ctl) directorCtl = undefined;
    if (ctl.signal.aborted || !live()) return;
    let refused = false;
    for (const a of actions) {
      if (a.t === "build.finish" || a.t === "build.fail") {
        costRecorded();
        await endBuild(a);
        return;
      }
      commit(fit(a));
      costRecorded();
      if (a.t === "director.turn" && a.rejections.some((r) => r.path === "finish")) refused = true;
    }
    ws = onTurnEnd(ws, clock.now(), opts.debounceMs);
    if (refused) {
      const keys = await keysOf(current());
      if (!live()) return;
      const verdict = evaluateFinish(current(), keys);
      const acts = await deps.checks.onFinishRefused(
        current(),
        verdict.ok ? undefined : verdict.missing,
      );
      for (const a of acts) if (live()) commit(a);
      trigger("finish-refused");
    }
    if (live() && !Object.values(current().orders).some((o) => !isTerminal(o.state))) {
      trigger("idle");
    }
    armDirector();
    kick();
  }

  // ── The tick ──────────────────────────────────────────────────────────────────────────────────

  function tick(): void {
    kickQueued = false;
    if (!live()) return;
    applyBudget(decideBudget(current()));
    loop.pump();
    maybeDirector();
  }

  const directorId = (): string =>
    Object.values(current().bots).find((b) => b.alive && b.type === "director")?.id ?? "director";

  /** Acts on the budget decision: one notice, or one pause per limit. Never ends the build. */
  function applyBudget(d: BudgetDecision): void {
    if ("pause" in d) {
      const w = current();
      // Another pause (quota, sign-in, the player) is in force: the breach is still there afterwards.
      if (w.crew.paused) return;
      commit({ t: "crew.pause", reason: "budget" });
    } else if ("notice" in d && !softNoticed) {
      softNoticed = true;
      commit({
        t: "message",
        msg: {
          from: "engine",
          to: directorId(),
          kind: "heads-up",
          text: `${SOFT_NOTICE_TAG} ${d.reason}. Aim to finish; at the hard cap the crew pauses and the player decides.`,
        },
      });
    }
  }

  /** A tick on the next microtask (coalesced), so callers never re-enter the loop. */
  function kick(): void {
    if (kickQueued || closed) return;
    kickQueued = true;
    queueMicrotask(tick);
  }

  // ── Endings ───────────────────────────────────────────────────────────────────────────────────

  function stopAll(): void {
    directorCtl?.abort();
    directorCtl = undefined;
    cancelDirectorTimer?.();
    loop.stop();
  }

  async function endBuild(a: Ending, crashDetail?: string, canceled = false): Promise<void> {
    if (ending || !wb) return;
    ending = true;
    stopAll();
    const why = canceled ? "the build was canceled" : "the build ended";
    // Every share still held is charged in full: those runs are cut off before they could report (Z-fix2/3).
    const turnShare = current().directorShareUsd;
    if (turnShare !== undefined) {
      commit({ t: "director.failed", reason: `${why} mid-turn`, costUsd: turnShare });
    }
    for (const o of Object.values(current().orders)) {
      const held = o.budgetUsd;
      if (isTerminal(o.state)) {
        // Canceled while its run was still dying: the share it holds is settled here.
        if (held !== undefined) commit({ t: "order.cost", orderId: o.id, costUsd: held });
        continue;
      }
      const cost = o.state === "running" ? (held ?? 0) : 0;
      commit({
        t: "order.end",
        orderId: o.id,
        to: "canceled",
        reason: why,
        ...(cost > 0 ? { costUsd: cost } : {}),
        ...(held !== undefined ? { settled: true as const } : {}),
      });
    }
    if (crashDetail !== undefined)
      commit({ t: "director.failed", reason: crashDetail.slice(0, 300) });
    if (a.t === "build.finish" && deps.studio?.beforeFinish) {
      for (const x of await deps.studio.beforeFinish(current())) commit(x);
    }
    commit(a);
    let result: BurrowResult;
    if (a.t === "build.finish") {
      const gameId = opts.gameId ?? current().buildId;
      emit({
        type: "build.completed",
        gameId,
        title: a.title.slice(0, 120),
        pitch: a.pitch.slice(0, 600),
      });
      result = { status: "finished", gameId, title: a.title, pitch: a.pitch };
    } else {
      result = { status: canceled ? "canceled" : "failed", reason: a.reason };
    }
    closed = true;
    await tail;
    resolveDone(result);
  }

  // ── The order loop ────────────────────────────────────────────────────────────────────────────

  const loop = createOrderLoop({
    reserved,
    executor: deps.executor,
    clock,
    resources: deps.resources,
    memo: deps.memo,
    pidLedger: deps.pidLedger,
    checks: {
      // The engine files first (`game.json` after a `design.set`, lore after an Archivist), so a gate build reads them.
      afterOrder: async (w, id, changed) => {
        if (!deps.studio?.derive) return deps.checks.afterOrder(w, id, changed);
        try {
          await deriveNow();
        } catch (e) {
          // Never a crash (B10): the engine files are retried after the next commit; until then no gate build runs
          // on files out of step with their records, and the Director hears why.
          return [deriveFailed(e, id)];
        }
        return deps.checks.afterOrder(current(), id, changed);
      },
      ...(deps.checks.drive
        ? { drive: (w: Workbench) => deps.checks.drive?.(w) ?? Promise.resolve([]) }
        : {}),
    },
    wb: current,
    live,
    commit,
    ephemeral,
    flushed: () => tail,
    serial,
    trigger: (reason) => trigger(reason),
    fail: (reason) => void serial(() => endBuild({ t: "build.fail", reason })),
    kick,
  });

  // ── Public API ────────────────────────────────────────────────────────────────────────────────

  return {
    start(prompt, config, startOpts) {
      if (wb) throw new Error("this engine already runs a build");
      const buildId = opts.newBuildId?.() ?? globalThis.crypto.randomUUID();
      commit({ t: "build.start", buildId, prompt, config: startConfig(config) });
      startedAt = clock.now();
      const parent = startOpts?.import;
      if (parent && !commit({ t: "project.import", ...parent }, "host")) {
        void serial(() =>
          endBuild({ t: "build.fail", reason: "the parent project could not be imported" }),
        );
        return buildId;
      }
      if (parent) deriveSoon();
      trigger("start", 0);
      return buildId;
    },

    resume(records, pins) {
      if (wb) throw new Error("this engine already runs a build");
      for (const r of records) {
        if ("ephemeral" in r) {
          nextSeq = r.seq + 1;
          if (wb) emit(r.ephemeral);
          continue;
        }
        const out = reduce(baseFor(r.a), r.a, r);
        if (r.a.t === "build.start") startedAt = r.at;
        wb = out.wb;
        nextSeq = r.seq + 1;
        for (const ev of out.events) emit(ev);
      }
      if (!wb) throw new Error("the journal has no build.start");
      softNoticed = wb.messages.some(
        (m) => m.from === "engine" && m.kind === "heads-up" && m.text.startsWith(SOFT_NOTICE_TAG),
      );
      flagSeq = wb.seq;
      const plan = planResume(wb, records, pins ?? wb.config.pins);
      if (wb.status !== "running") {
        closed = true;
        resolveDone({ status: wb.status === "finished" ? "finished" : "failed" });
        return plan;
      }
      // Every share still held when the app died is charged in full (Z-fix2/3): a Director turn that started and
      // never ended, a run in flight, and a run whose order was canceled before its cost was written.
      const turnShare = current().directorShareUsd;
      if (turnShare !== undefined) {
        commit({
          t: "director.failed",
          reason: "the app restarted mid-turn",
          costUsd: turnShare,
        });
      }
      for (const o of Object.values(current().orders)) {
        if (o.budgetUsd !== undefined && o.state !== "running") {
          commit({ t: "order.cost", orderId: o.id, costUsd: o.budgetUsd });
        }
      }
      for (const id of plan.requeue) {
        const o = current().orders[id];
        if (o?.state !== "interrupted") {
          const held = o?.state === "running" ? o.budgetUsd : undefined;
          commit({
            t: "order.end",
            orderId: id,
            to: "interrupted",
            reason: "the app restarted",
            ...(held !== undefined && held > 0 ? { costUsd: held } : {}),
            ...(held !== undefined ? { settled: true as const } : {}),
          });
        }
        commit({ t: "order.requeue", orderId: id });
      }
      const paused = wb.crew.paused;
      if (paused?.reason === "quota" && paused.resumesAt !== undefined) {
        loop.armResume(paused.resumesAt);
      }
      // A crash between a record and its engine file self-heals here (syncDerivedFiles on resume).
      deriveSoon();
      trigger("resume", 0);
      return plan;
    },

    message(text) {
      if (!live()) return;
      commit({ t: "customer.message", text });
      trigger("customer");
    },

    answerRound(round, answers) {
      if (!live() || !commit({ t: "answers", round, answers }, "host")) return false;
      trigger("answers");
      return true;
    },

    approveBrief(version, edits) {
      const a: BurrowAction = {
        t: "brief.approve",
        version,
        ...(edits !== undefined ? { edits } : {}),
      };
      if (!live() || !commit(a, "host")) return false;
      deriveSoon();
      trigger("approved");
      return true;
    },

    raiseBudget(raise) {
      return live() && commit({ t: "budget.raise", ...raise }, "host");
    },

    waiveFinding(findingId, reason) {
      if (!live() || !commit({ t: "finding.waive", findingId, reason }, "host")) return false;
      trigger("waived");
      return true;
    },

    async engineWrite(fn) {
      let n = 0;
      await serial(async () => {
        if (!live()) return;
        for (const a of await fn(current())) {
          if (!live()) return;
          if (commit(a)) n += 1;
        }
      });
      return n;
    },

    cancel() {
      if (!live()) return;
      void endBuild({ t: "build.fail", reason: "cancelled" }, undefined, true);
    },

    pause() {
      if (!live() || current().crew.paused) return;
      commit({ t: "crew.pause", reason: "customer" });
    },

    resumeCrew() {
      const p = wb?.crew.paused;
      if (!live() || !p || p.reason === "quota") return;
      // A "continue" lifts the limit the pause is about by one step (journaled as a message, so
      // replay and `validate` see it); the next step pauses once more.
      const step = p.reason === "budget" ? continueStep(current()) : undefined;
      if (step) {
        commit({
          t: "message",
          msg: { from: "engine", to: directorId(), kind: "heads-up", text: step.text },
        });
      }
      commit({ t: "crew.resume" }, "host");
      // The Director took no turn while a budget pause held it: wake it now.
      if (p.reason === "budget") trigger("budget-resume", 0);
      kick();
    },

    workbench: () => wb,
    done,
  };
}
