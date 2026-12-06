/**
 * Shared types of the Burrow orchestrator engine (WO11.B2-0). FROZEN: every other burrow module codes
 * against these. Change only deliberately, with the orchestrator, and update every user.
 * Source: docs/superpowers/work-orders/2026-12-06-m11-b2-split.md § `types.ts`.
 * `@public` marks frozen types whose users land in later work orders (it keeps knip from flagging them).
 */
import type {
  BotId,
  BotName,
  BotType,
  CanonClaim,
  CrewSize,
  CriticPanel,
  DirectorTurn,
  EngineEvent,
  FindingRecord,
  MakerBotType,
  MessageKind,
  MuteSpec,
  OrderId,
  OrderSpec,
  OrderState,
  PlaytestResult,
  Slot,
  ThreadId,
  WaitReason,
} from "@ce/contracts";
import type { CanonV2Report } from "../checks/canon-v2";

/** A tester's verdict as the workbench records it (the tester itself is injected, not imported). */
export type TestResult = { ok: boolean; reasons: string[] };

/**
 * An engine event before the emitter stamps `buildId`, `seq` and `at` onto it. Same shape as
 * `pipeline/machine.ts`'s `EventBody`, redefined here because the burrow never imports `../pipeline`.
 * @public
 */
export type EventBody = EngineEvent extends infer E
  ? E extends EngineEvent
    ? Omit<E, "buildId" | "seq" | "at">
    : never
  : never;

/** Injected time source. `setTimer` returns a cancel function (idempotent). */
export interface Clock {
  now(): number;
  setTimer(ms: number, fn: () => void): () => void;
}

/** One reading of the machine's resources, for admission. @public */
export interface ResourceSnapshot {
  at: number;
  freeMemMb: number;
  cpus: number;
}

/** The kind part of a `Slot`: `dialogue/<id>` → `"dialogue"`, `art/<id>` → `"art"`. Parse with `slotKind`. */
export type SlotKind =
  | "lore"
  | "case"
  | "board"
  | "dialogue"
  | "art"
  | "blueprint"
  | "report"
  | "tuning";

/**
 * The dataset lookup `validate.ts` needs (refs must exist). Structural: canon-v2's `DatasetIndex`
 * (from `indexDataset`) satisfies it as-is.
 * @public
 */
export interface DatasetIndex {
  readonly bySlug: ReadonlyMap<string, unknown>;
}

/** One change to one field of a slot's value. @public */
export type FieldOp =
  | { op: "set"; field: string; value: unknown }
  /** Append items to a list field; items whose `id` is already present are skipped (dedupe by id). */
  | { op: "append"; field: string; items: { id: string }[] }
  | { op: "remove"; field: string; ids: string[] };

/** A bot's result: field ops on its one write slot, plus the canon claims its text makes. @public */
export interface Patch {
  slot: Slot;
  ops: FieldOp[];
  claims?: CanonClaim[];
}

/** `owned`: a scalar that conflicts when changed since the order read it; `append`: a list that merges. @public */
export type MergeRule = "owned" | "append";

/** @public */
export interface SlotEntry {
  value: Record<string, unknown>;
  /** The `Workbench.version` of the last write to this slot. */
  version: number;
  /** Per field: the `Workbench.version` of its last write. */
  fieldVersions: Record<string, number>;
  by: OrderId | "engine";
  /** Locked by the engine (e.g. the validated case file). */
  locked?: boolean;
}

/** @public */
export type OrderOrigin = "director" | "engine";

export interface OrderRecord {
  id: OrderId;
  spec: OrderSpec;
  botId: BotId;
  botType: MakerBotType;
  origin: OrderOrigin;
  /** The engine-derived write slot; `null` for orders that write none (critics). */
  slot: Slot | null;
  reads: Slot[];
  state: OrderState;
  attempt: number;
  createdSeq: number;
  queuedAt: number;
  startedAt?: number;
  endedAt?: number;
  /** Slot → `SlotEntry.version` when the run started. */
  readVersions?: Record<string, number>;
  waitReason?: WaitReason;
  /** Set by the duplicate-work guard: this order rides on another one's result. */
  attachedTo?: OrderId;
  noop?: string;
  reason?: string;
  /** Its inputs changed before it completed; the result was applied and the Director is told. */
  stale?: boolean;
  costUsd: number;
  memoKey?: string;
  /** Prompt-cache prefix key: same-prefix siblings wait for the first run's first stream event. */
  prefixKey: string;
}

export interface BotRecord {
  id: BotId;
  type: BotType;
  name: BotName;
  lead: boolean;
  /** Visual variant index for copies of one type. */
  variant: number;
  alive: boolean;
  styleNote?: string;
  ordersIssued: number;
}

/** Engine-held write leases: Slot → holder. Read leases never block writers (decision 2). @public */
export interface LeaseTable {
  writers: Readonly<Record<string, OrderId>>;
}

/** @public */
export type GateId = "canon" | "inspector" | "tester" | "completeness" | "playtest" | "critics";

/** @public */
export interface GateRecord {
  gate: GateId;
  atVersion: number;
  passed: boolean;
  detail?: unknown;
}

/** @public */
export interface TurnRecord {
  n: number;
  seq: number;
  forced: boolean;
  /** `Workbench.appliedWrites` when the turn was taken (for the stall counter). */
  appliedWritesBefore: number;
  rejections: Rejection[];
  finishRefused?: GateId[];
}

/** A rejected part of a Director turn: `path` into the turn (e.g. `orders[2]`) and why. @public */
export interface Rejection {
  path: string;
  reason: string;
}

/** @public */
export interface LogMessage {
  seq: number;
  from: BotId | "customer" | "engine";
  to: BotId | "customer";
  kind: MessageKind;
  text: string;
  orderId?: OrderId;
  threadId?: ThreadId;
}

/** The whole state of one build. Derived only by `reduce` over `BurrowAction`s (decision 1). */
export interface Workbench {
  buildId: string;
  /** Counts accepted content writes only (decision 3); `report` and gate records don't bump it. */
  version: number;
  /** The `seq` of the last journal record applied. */
  seq: number;
  status: "running" | "finished" | "failed";
  request: { prompt: string; answers: { questionId: string; answer: string }[] };
  config: BurrowConfig;
  /** Slot → entry. */
  slots: Record<string, SlotEntry>;
  orders: Record<OrderId, OrderRecord>;
  bots: Record<BotId, BotRecord>;
  leases: LeaseTable;
  gates: Partial<Record<GateId, GateRecord>>;
  canon?: { atVersion: number; report: CanonV2Report };
  tester?: { atVersion: number; result: TestResult };
  playtest?: { atVersion: number; result: PlaytestResult };
  /** Critic findings: an engine-owned store, never a slot (decision 6). */
  findings: FindingRecord[];
  waivers: { findingId: string; reason: string }[];
  messages: LogMessage[];
  mutes: MuteSpec[];
  turns: TurnRecord[];
  questionCards: { used: number; open: boolean };
  /** Customer messages not yet shown to the Director. */
  pendingCustomer: string[];
  crew: {
    paused?: { reason: "quota" | "auth" | "customer"; resumesAt?: number; waits: number };
  };
  costUsd: number;
  appliedWrites: number;
  /** Slot → failures and bounces so far (decision 5: the duplicate-work key is the slot). */
  failuresBySlot: Record<string, number>;
}

export interface BurrowConfig {
  crew: CrewSize;
  critics: CriticPanel;
  softCapUsd: number;
  hardCapUsd: number;
  wallClockMs: number;
  /** Pinned on start so a resume can tell whether prompts or the CLI changed. */
  pins: { promptHashes: Record<string, string>; cliVersion: string };
}

/** Everything that changes a `Workbench`. The journal stores these; `reduce` applies them. */
export type BurrowAction =
  | { t: "build.start"; buildId: string; prompt: string; config: BurrowConfig }
  | { t: "answers"; answers: Workbench["request"]["answers"] }
  | { t: "customer.message"; text: string }
  | {
      t: "director.turn";
      turn: DirectorTurn;
      rejections: Rejection[];
      forced: boolean;
      /** How many of the oldest `pendingCustomer` messages the turn's summary contained; absent = 0. */
      consumedCustomer?: number;
    }
  | { t: "director.failed"; reason: string }
  | { t: "bot.spawn"; bot: BotRecord }
  | { t: "bot.retire"; botId: BotId; reason?: string }
  | { t: "order.create"; order: OrderRecord }
  /** Acquires the write lease. */
  | { t: "order.admit"; orderId: OrderId }
  | { t: "order.start"; orderId: OrderId; attempt: number; readVersions: Record<string, number> }
  | { t: "order.wait"; orderId: OrderId; reason: WaitReason }
  | {
      t: "order.complete";
      orderId: OrderId;
      patch?: Patch;
      noop?: string;
      costUsd: number;
      memoKey?: string;
    }
  | {
      t: "order.end";
      orderId: OrderId;
      to: Exclude<OrderState, "completed" | "queued" | "admitted" | "running">;
      reason?: string;
    }
  | { t: "order.retry"; orderId: OrderId; kind: RetryKind; delayMs: number }
  /** interrupted → queued (resume only). */
  | { t: "order.requeue"; orderId: OrderId }
  | { t: "gate.result"; gate: GateId; atVersion: number; passed: boolean; detail?: unknown }
  | { t: "canon.result"; atVersion: number; report: CanonV2Report }
  /**
   * Engine-only (never from a bot or the Director): lock or unlock an existing slot. Locking doesn't
   * bump the version. Unlocking a locked slot bumps the version, stamps the slot with it and marks the
   * live orders that read the slot stale (spec §4.7). Setting the state a slot already has is a no-op.
   */
  | { t: "slot.lock"; slot: Slot; locked: boolean; reason?: string }
  | { t: "message"; msg: Omit<LogMessage, "seq"> }
  | { t: "crew.pause"; reason: "quota" | "auth" | "customer"; resumesAt?: number }
  | { t: "crew.resume" }
  | { t: "build.finish"; title: string; pitch: string }
  | { t: "build.fail"; reason: string };

/** One journal line. `ephemeral` records (progress/usage) are kept for replay of the UI; `fold` ignores them. @public */
export type JournalRecord =
  | { seq: number; at: number; a: BurrowAction }
  | { seq: number; at: number; ephemeral: EventBody };

/** @public */
export type RetryKind = "overloaded" | "rate-limited" | "watchdog" | "crash" | "schema";

/** What the engine hands a bot run. */
export interface BotRunRequest {
  order: OrderRecord;
  bot: BotRecord;
  slice: WorkbenchSlice;
  mail: MailNote[];
  signal: AbortSignal;
  /** Any stream activity (feeds the watchdog). */
  onActivity(): void;
  onSpawn(pid: number, startedAt: number): void;
  onProgress(fieldPath: string, textDelta: string): void;
  onUsage(u: { costUsd?: number; cacheReadTokens?: number; cacheCreationTokens?: number }): void;
  /**
   * One `rate_limit_event` seen during the run (WO11.B4-1): `utilization` is the highest window's
   * utilization (0…1), `status` is `rate_limit_info.status` ("allowed", "allowed_warning",
   * "rejected", …), `resetsAtMs` the window's reset as epoch milliseconds. The engine feeds it to the
   * quota pacing (AIMD: ≥ 0.8 halves the throttle). A `rejected` status still pauses the crew through
   * the run's error, as before; the hook never fails the run. Optional: executors that see no rate
   * events never call it.
   */
  onRateLimit?: (e: { utilization?: number; status: string; resetsAtMs?: number }) => void;
}

export type BotRunOutcome =
  | { kind: "done"; patch?: Patch; noop?: string; costUsd: number }
  | { kind: "declined"; reason: string }
  | { kind: "needs-input"; question: string };

/** Runs one order on one bot. Rejects on provider errors (classified by `retry.ts`). */
export interface BotExecutor {
  run(req: BotRunRequest): Promise<BotRunOutcome>;
  /**
   * How runs of `type` behave (WO11.B4-1). `usesTools`: the run calls tools (Skill, Read, MCP…), so
   * the watchdog allows the longer idle (`WATCHDOG_IDLE_MS.tools`) instead of the no-tool one;
   * `usesMcp`: the run also starts an MCP server, so admission counts the extra MCP memory. Absent →
   * the engine's default rule (critics and Inspectors use tools; no run uses MCP).
   */
  profile?(type: MakerBotType): { usesTools: boolean; usesMcp: boolean };
}

/** Runs one Director turn from its summary. */
export type DirectorRunner = (s: DirectorSummary, signal: AbortSignal) => Promise<DirectorTurn>;

/** The part of the workbench a bot run sees. @public */
export interface WorkbenchSlice {
  version: number;
  slots: Record<string, SlotEntry["value"]>;
  refs: string[];
}

/** The Director's input, built by `ledger.ts` in a fixed section order so it caches. */
export interface DirectorSummary {
  static: string;
  ledger: string;
  delta: string;
  tokens: number;
}

/** @public */
export interface MailNote {
  from: BotId;
  text: string;
  provenance: string;
  seq: number;
}
