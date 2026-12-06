/** Shared test helpers for the Burrow engine (tests only). */
import type { DirectorTurn } from "@ce/contracts";
import {
  type BotExecutor,
  type BotRecord,
  type BotRunOutcome,
  type BotRunRequest,
  type BurrowConfig,
  type Clock,
  DEFAULT_HARD_CAP_USD,
  DEFAULT_SOFT_CAP_USD,
  DEFAULT_WALL_CLOCK_MS,
  type DirectorRunner,
  type DirectorSummary,
  type OrderRecord,
  type Workbench,
} from "../../src/burrow";

function abortError(what: string): Error {
  return Object.assign(new Error(`${what} aborted`), { name: "AbortError" });
}

interface FakeTimer {
  due: number;
  seq: number;
  fn: () => void;
}

/**
 * A manual `Clock`. `advance(ms)` fires every timer due within the window in due order (equal due
 * times in scheduling order), with `now()` set to each timer's due time while it fires. Timers a
 * firing timer schedules also fire if they fall inside the window.
 */
export class FakeClock implements Clock {
  private t: number;
  private nextSeq = 0;
  private timers: FakeTimer[] = [];

  constructor(start = 0) {
    this.t = start;
  }

  now(): number {
    return this.t;
  }

  setTimer(ms: number, fn: () => void): () => void {
    const timer: FakeTimer = { due: this.t + Math.max(0, ms), seq: this.nextSeq++, fn };
    this.timers.push(timer);
    return () => {
      this.timers = this.timers.filter((x) => x !== timer);
    };
  }

  advance(ms: number): void {
    if (ms < 0) throw new Error(`FakeClock.advance: negative ms ${ms}`);
    const target = this.t + ms;
    for (;;) {
      let next: FakeTimer | undefined;
      for (const x of this.timers) {
        if (x.due > target) continue;
        if (!next || x.due < next.due || (x.due === next.due && x.seq < next.seq)) next = x;
      }
      if (!next) break;
      const fire = next;
      this.timers = this.timers.filter((x) => x !== fire);
      this.t = fire.due;
      fire.fn();
    }
    this.t = target;
  }

  /** Timers not yet fired or cancelled. */
  pending(): number {
    return this.timers.length;
  }
}

export function makeConfig(overrides: Partial<BurrowConfig> = {}): BurrowConfig {
  return {
    crew: "medium",
    critics: "full",
    softCapUsd: DEFAULT_SOFT_CAP_USD,
    hardCapUsd: DEFAULT_HARD_CAP_USD,
    wallClockMs: DEFAULT_WALL_CLOCK_MS,
    pins: { promptHashes: {}, cliVersion: "test" },
    ...overrides,
  };
}

/** A valid empty workbench (version 0, no slots, orders, bots or leases), fresh on every call. */
export function makeWb(overrides: Partial<Workbench> = {}): Workbench {
  return {
    buildId: "b-test",
    version: 0,
    seq: 0,
    status: "running",
    request: { prompt: "test prompt", answers: [] },
    config: makeConfig(),
    slots: {},
    orders: {},
    bots: {},
    leases: { writers: {} },
    gates: {},
    findings: [],
    waivers: [],
    messages: [],
    mutes: [],
    turns: [],
    questionCards: { used: 0, open: false },
    pendingCustomer: [],
    crew: {},
    costUsd: 0,
    appliedWrites: 0,
    failuresBySlot: {},
    ...overrides,
  };
}

/** A live, non-lead bot; the id defaults to `<type>-1`. */
export function makeBot(overrides: Partial<BotRecord> = {}): BotRecord {
  const type = overrides.type ?? "archivist";
  return {
    id: `${type}-1`,
    type,
    name: "Test Bot",
    lead: false,
    variant: 0,
    alive: true,
    ordersIssued: 0,
    ...overrides,
  };
}

/** A queued archivist `lore` order; `spec.id`/`spec.to` follow `id`/`botId` unless `spec` is given. */
export function makeOrder(overrides: Partial<OrderRecord> = {}): OrderRecord {
  const id = overrides.id ?? "o-1";
  const botType = overrides.botType ?? "archivist";
  const botId = overrides.botId ?? `${botType}-1`;
  return {
    id,
    spec: { id, to: botId, task: "test task" },
    botId,
    botType,
    origin: "director",
    slot: "lore",
    reads: [],
    state: "queued",
    attempt: 0,
    createdSeq: 0,
    queuedAt: 0,
    costUsd: 0,
    prefixKey: botType,
    ...overrides,
  };
}

/** A run request for `order` with no-op callbacks and an empty slice. */
export function makeRunRequest(
  order: OrderRecord,
  opts: Partial<Omit<BotRunRequest, "order">> = {},
): BotRunRequest {
  return {
    order,
    bot: makeBot({ id: order.botId, type: order.botType }),
    slice: { version: 0, slots: {}, refs: [] },
    mail: [],
    signal: new AbortController().signal,
    onActivity() {},
    onSpawn() {},
    onProgress() {},
    onUsage() {},
    ...opts,
  };
}

/** One scripted run: resolve with `outcome` or reject with `throws`, optionally after `delayMs` on the clock. */
export type ScriptStep =
  | { outcome: BotRunOutcome; delayMs?: number }
  | { throws: unknown; delayMs?: number };

/**
 * A `BotExecutor` that plays scripted steps per order id, one step per `run` call (in order), and
 * records every request in `calls`. Rejects for an unknown order, an exhausted script, a delay
 * without a clock, or an abort while delayed.
 */
export class ScriptedExecutor implements BotExecutor {
  readonly calls: BotRunRequest[] = [];
  private readonly script: Map<string, ScriptStep[]>;

  constructor(
    script: Record<string, ScriptStep | ScriptStep[]>,
    private readonly clock?: Clock,
  ) {
    this.script = new Map(
      Object.entries(script).map(([id, s]) => [id, Array.isArray(s) ? [...s] : [s]]),
    );
  }

  run(req: BotRunRequest): Promise<BotRunOutcome> {
    this.calls.push(req);
    const id = req.order.id;
    const steps = this.script.get(id);
    if (!steps) return Promise.reject(new Error(`ScriptedExecutor: no script for order ${id}`));
    const step = steps.shift();
    if (!step) return Promise.reject(new Error(`ScriptedExecutor: script exhausted for ${id}`));
    const settle = (): Promise<BotRunOutcome> =>
      "throws" in step ? Promise.reject(step.throws) : Promise.resolve(step.outcome);
    if (!step.delayMs) return settle();
    const clock = this.clock;
    if (!clock) return Promise.reject(new Error(`ScriptedExecutor: delayMs needs a clock (${id})`));
    return new Promise<void>((resolve, reject) => {
      if (req.signal.aborted) return reject(abortError(`order ${id}`));
      const cancel = clock.setTimer(step.delayMs ?? 0, () => {
        req.signal.removeEventListener("abort", onAbort);
        resolve();
      });
      const onAbort = () => {
        cancel();
        reject(abortError(`order ${id}`));
      };
      req.signal.addEventListener("abort", onAbort, { once: true });
    }).then(settle);
  }
}

/**
 * A `DirectorRunner` (`run`) that returns scripted turns in order; an `Error` in the script is
 * thrown on its turn. Records every summary it is given; rejects once exhausted.
 */
export class ScriptedDirector {
  readonly summaries: DirectorSummary[] = [];
  private readonly turns: (DirectorTurn | Error)[];

  constructor(turns: (DirectorTurn | Error)[]) {
    this.turns = [...turns];
  }

  get remaining(): number {
    return this.turns.length;
  }

  readonly run: DirectorRunner = (s, signal) => {
    if (signal.aborted) return Promise.reject(abortError("director turn"));
    this.summaries.push(s);
    const next = this.turns.shift();
    if (!next) return Promise.reject(new Error("ScriptedDirector: script exhausted"));
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  };
}
