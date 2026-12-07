/**
 * Shared types of the Burrow orchestrator engine (WO11.B2-0). FROZEN: every other burrow module codes
 * against these. Change only deliberately, with the orchestrator, and update every user.
 * Source: docs/superpowers/work-orders/2026-12-06-m11-b2-split.md § `types.ts`.
 * `@public` marks frozen types whose users land in later work orders (it keeps knip from flagging them).
 *
 * Studio (WO12.B0, Phase N §2.2–§2.5): every studio type is here, optional or additive, beside the mystery
 * ones. Nothing emits the new actions yet and `reduce` ignores them; B1b/B2 wire them, D1e drops the slots.
 */
import type {
  BotId,
  BotName,
  BotType,
  Brief,
  BriefEdits,
  BriefRecord,
  BuildResult,
  CanonClaim,
  CrewSize,
  CriticPanel,
  DesignMeta,
  DirectorTurn,
  EngineEvent,
  EvidenceRef,
  FileEntry,
  Finding,
  FindingRecord,
  FuzzResult,
  GameJson,
  MakerBotType,
  MessageKind,
  ModuleId,
  MuteSpec,
  OrderId,
  OrderSpec,
  OrderState,
  PathGlob,
  PlaytestResult,
  ProjectPath,
  ProjectRef,
  ProofResult,
  ProviderId,
  QuestionRound,
  Sha256,
  Slot,
  StringsReport,
  StudioAnswer,
  TesterVerdict,
  ThreadId,
  WaitReason,
} from "@ce/contracts";
import type { CanonV2Report } from "../checks/canon-v2";

/** A tester's verdict as the workbench records it (the tester itself is injected, not imported). */
export type TestResult = { ok: boolean; reasons: string[] };

/**
 * An engine event before the emitter stamps `buildId`, `seq` and `at` onto it: every `EngineEvent` variant
 * with those three fields omitted.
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

// ── Studio building blocks (Phase N §2.2) ───────────────────────────────────────────────────────

/** A committed project file: its entry plus the path as first spelled. `Workbench.files` keys it by `foldKey(path)`. @public */
export type FileRecord = FileEntry & { path: ProjectPath };

/** A file a commit puts: its blob is already in the store (written and fsynced while the run staged it). @public */
export interface FileBlob {
  path: ProjectPath;
  hash: Sha256;
  bytes: number;
}

/** One staged change an order commits: a blob, or a deletion. @public */
export type FileWrite = FileBlob | { path: ProjectPath; deleted: true };

/**
 * One thing a run read, for read-set staleness (B §4.1). `fs.read` records a file (version 0 = it was missing; a
 * staged own file is not recorded); `fs.list`/`fs.search` record a tree: the highest version under the glob,
 * tombstones included, and the live count. Stale when a file's version moved or a tree's highest version exceeds
 * `maxVersion`. @public
 */
export type ReadEntry =
  | { kind: "file"; path: ProjectPath; version: number }
  | { kind: "tree"; glob: PathGlob; maxVersion: number; count: number };

/** One write lease on a path glob, held by an order from admission to its end. @public */
export interface PathLease {
  glob: PathGlob;
  order: OrderId;
}

/** Path leases taken at admission: a glob is acquired iff it overlaps no held one (folded, whole segments). @public */
export interface PathLeases {
  readonly held: readonly PathLease[];
}

/**
 * A role report's common head (§2.1). Each role's own fields (Designer `meta`, Artist assets, …) ride along; B5's
 * `role-schemas.ts` validates them and `to-records.ts` turns them into actions. @public
 */
export interface BotReport {
  summary?: string;
  asks?: string[];
  [field: string]: unknown;
}

/** A tester's report (§2.1). The route is never taken from it: the engine reads the recorded one. @public */
export interface TesterReport {
  verdict: TesterVerdict;
  reason: string;
  evidence: EvidenceRef[];
  findings: Finding[];
}

/**
 * The text check (§2.4): strings extracted at a project key, and the proof replay's captured text it was paired
 * with. Canon needs both (it never passes on extracted strings alone). @public
 */
export interface StringsRecord {
  /** The project key the strings were extracted at (`extracted.key`). */
  key: Sha256;
  extracted: StringsReport;
  /** `ProofResult.capturedText.hash`; absent until a proof captured text. */
  capturedHash?: Sha256;
}

/** Why the crew is paused: the events' own list, which A1b extended with `"budget"` (§2.5). @public */
export type PauseReason = Extract<EngineEvent, { type: "crew.paused" }>["reason"];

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
  // Studio (absent on mystery orders):
  /** The globs the order may write (its spec's `writes`, else its module's paths), leased at admission. */
  writes?: PathGlob[];
  /** The design module the order builds (coder, artist, sound and scribe orders). */
  module?: ModuleId;
  /** What the committed run read (`reads` above stays the slot list until D1e). */
  readSet?: ReadEntry[];
  /** The committed run's report. */
  report?: BotReport;
  /** Re-runs on fresh files after a stale read set (not failures; past 3 the order fails and escalates). */
  reruns?: number;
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

/**
 * Engine-held write leases: Slot → holder. Read leases never block writers (decision 2). Studio orders lease path
 * globs instead (`held`, absent until one does): by slot or by glob during the migration, by glob only after D1e.
 * @public
 */
export interface LeaseTable extends Partial<PathLeases> {
  writers: Readonly<Record<string, OrderId>>;
}

/**
 * Mystery gates (`tester`, `completeness` and `playtest` go at D1d) and the studio ones (§2.4: brief → build →
 * proof → fuzz → strings/canon → inspector → critics). @public
 */
export type GateId =
  | "canon"
  | "inspector"
  | "tester"
  | "completeness"
  | "playtest"
  | "critics"
  | "brief"
  | "build"
  | "proof"
  | "fuzz";

/** @public */
export interface GateRecord {
  gate: GateId;
  atVersion: number;
  passed: boolean;
  detail?: unknown;
  /** Studio: the input key the record was computed for (§2.4); it passes only while that is the current key. */
  key?: Sha256;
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
  /** `key`: the studio canon key (§2.4) the report was computed for. */
  /** `seq` (studio): the journal seq the report arrived at (an Inspector ordered before it can't pass it). */
  canon?: { atVersion: number; key?: Sha256; seq?: number; report: CanonV2Report };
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
    paused?: { reason: PauseReason; resumesAt?: number; waits: number };
  };
  costUsd: number;
  appliedWrites: number;
  /** Slot → failures and bounces so far (decision 5: the duplicate-work key is the slot). */
  failuresBySlot: Record<string, number>;

  // ── Studio records (Phase N §2.2): absent until a studio action writes them ──
  /** `foldKey(path)` → file; a deletion stays as a tombstone (`deleted: true`). */
  files?: Record<string, FileRecord>;
  questions?: { rounds: QuestionRound[] };
  /**
   * At most 20 records (past that the oldest `superseded` go, never the approved one or the latest proposal; the
   * journal keeps all). `approved` is the approved version; `nextVersion` keeps counting. A later proposal is
   * checked against the approved brief plus only the answers of rounds it did not already include (WO12.B2-fix2):
   * - `roundsAt`: version → the highest round answered when that version was proposed (a customer's edited version
   *   inherits its proposal's); kept beside the records because `BriefRecord` is a frozen strict contract.
   * - `roundsAtApproval`: the approved version's `roundsAt` (0 after `project.import`).
   * - `editsAt`: the highest round answered when the approval with edits was made; answers to the edited fields'
   *   topics from rounds up to it never override the customer's edit. Absent for a plain approval.
   */
  brief?: {
    records: BriefRecord[];
    approved?: number;
    nextVersion: number;
    roundsAt?: Record<string, number>;
    roundsAtApproval?: number;
    editsAt?: number;
  };
  design?: DesignMeta;
  game?: GameJson;
  build?: { test?: BuildResult; play?: BuildResult };
  strings?: StringsRecord;
  /** The latest proof (a tester's, or a re-check of the last passed route). */
  proof?: ProofResult;
  /**
   * The last proof that passed with a route (WO12.B6): what a re-check replays on a new dist. Kept when a later proof
   * or re-check fails (`proof` holds only the latest).
   */
  passedProof?: ProofResult;
  fuzz?: FuzzResult;
  /** Tester order → its report. */
  testerReports?: Record<OrderId, TesterReport>;
  /** Work key (the module id, else the sorted folded writes) → failures and bounces (replaces `failuresBySlot`). */
  failuresByWork?: Record<string, number>;
  /** A remix: the parent project `project.import` copied (absent for a new game). */
  importedFrom?: ProjectRef;
  /**
   * The budget limits in force once a "continue" or a host `budget.raise` lifted one (WO12.B9b); absent = the
   * config's hard cap and the constants. Read through `budgetLimits(wb)`.
   */
  limits?: BudgetLimits;
}

/** The limits a budget pause is about, and that a "continue" or a `budget.raise` lifts (§2.5). @public */
export interface BudgetLimits {
  hardCapUsd: number;
  maxOrders: number;
  maxDirectorTurns: number;
}

export interface BurrowConfig {
  crew: CrewSize;
  critics: CriticPanel;
  softCapUsd: number;
  hardCapUsd: number;
  /** Required through Phase B: budgets.ts and engine.ts read it until B9; D1e drops it (§2.5). */
  wallClockMs: number;
  /** A studio build (Phase N). Absent or false = the mystery path; C4 makes studio the default, D1e drops the flag. */
  studio?: boolean;
  /** Pinned on start so a resume can tell whether prompts or the CLI changed. */
  pins: {
    promptHashes: Record<string, string>;
    /** The Claude CLI version; equals `cliVersions.claude` when both are set. D1c moves its readers, D1e drops it. */
    cliVersion: string;
    /** CLI version per provider, frozen at `build.start` (B9). Every bot runs on Claude: no per-role provider pin. */
    cliVersions?: Partial<Record<ProviderId, string>>;
  };
}

/** Everything that changes a `Workbench`. The journal stores these; `reduce` applies them. */
export type BurrowAction =
  | { t: "build.start"; buildId: string; prompt: string; config: BurrowConfig }
  /** Legacy (mystery) answers; stays beside the studio variant until Phase R. */
  | { t: "answers"; answers: Workbench["request"]["answers"] }
  /** Studio: the answers to question round `round` (B2 applies them). */
  | { t: "answers"; round: number; answers: StudioAnswer[] }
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
      /** Mystery only (goes at D1e). */
      patch?: Patch;
      /** Studio: the run's staged files (≤ 200), committed all or nothing. */
      writes?: FileWrite[];
      /** Studio: the run's read set (≤ 2000); a moved entry refuses the commit (→ `order.rerun`). */
      reads?: ReadEntry[];
      report?: BotReport;
      noop?: string;
      costUsd: number;
      memoKey?: string;
    }
  /** Studio: the order's read set went stale before its commit; it runs again on fresh files. */
  | { t: "order.rerun"; orderId: OrderId; stalePaths: ProjectPath[] }
  | {
      t: "order.end";
      orderId: OrderId;
      to: Exclude<OrderState, "completed" | "queued" | "admitted" | "running">;
      reason?: string;
    }
  | { t: "order.retry"; orderId: OrderId; kind: RetryKind; delayMs: number }
  /** interrupted → queued (resume only). */
  | { t: "order.requeue"; orderId: OrderId }
  /** `key` (studio, §2.4): the input key the result was computed for; the reducer stores it from B1b on. */
  | {
      t: "gate.result";
      gate: GateId;
      atVersion: number;
      passed: boolean;
      detail?: unknown;
      key?: Sha256;
    }
  | { t: "canon.result"; atVersion: number; key?: Sha256; report: CanonV2Report }
  /**
   * Engine-only (never from a bot or the Director): lock or unlock an existing slot. Locking doesn't
   * bump the version. Unlocking a locked slot bumps the version, stamps the slot with it and marks the
   * live orders that read the slot stale (spec §4.7). Setting the state a slot already has is a no-op.
   */
  | { t: "slot.lock"; slot: Slot; locked: boolean; reason?: string }
  | { t: "message"; msg: Omit<LogMessage, "seq"> }
  | { t: "crew.pause"; reason: PauseReason; resumesAt?: number }
  | { t: "crew.resume" }
  | { t: "build.finish"; title: string; pitch: string }
  | { t: "build.fail"; reason: string }
  // ── Studio (Phase N §2.2) ──
  /** A question round as built (the Director's free questions + the engine's cards), so replay never rebuilds it. */
  | { t: "questions.ask"; round: QuestionRound }
  | { t: "brief.propose"; brief: Brief; by: "director" | "engine" }
  /** Only a host command produces it: refused unless the journal record's origin is "host" (B2; plumbing B10). */
  | { t: "brief.approve"; version: number; edits?: BriefEdits }
  /** The designer's `DesignMeta`; its physics is checked against the approved brief's engine. */
  | { t: "design.set"; design: DesignMeta; orderId?: OrderId }
  /** The engine-written `game.json` (from the brief and the design). */
  | { t: "game.write"; game: GameJson }
  | { t: "build.result"; result: BuildResult }
  | { t: "strings.result"; report: StringsReport; capturedHash?: Sha256 }
  | { t: "proof.result"; result: ProofResult }
  | { t: "fuzz.result"; result: FuzzResult }
  | { t: "tester.report"; orderId: OrderId; report: TesterReport }
  /**
   * Remix: the first action after `build.start`. The parent's blobs are copied (never hard-linked) before it is
   * journaled; never the parent's journal.
   */
  | {
      t: "project.import";
      from: ProjectRef;
      files: FileBlob[];
      brief: BriefRecord;
      design?: DesignMeta;
      game: GameJson;
    }
  /**
   * Engine file writes (≤ 200): the template, world SDK data, `brief.md`, rendered lore, credits. The only action
   * that may write ENGINE_OWNED paths (B1b enforces it).
   */
  | {
      t: "files.engine";
      files: FileWrite[];
      reason: "template" | "world" | "brief" | "lore" | "credits";
    }
  /**
   * The customer raises a budget limit after a budget pause. Refused unless the journal record's origin is "host",
   * when no field is given, or when a value is not strictly above the current one (B9 enforces all three).
   */
  | { t: "budget.raise"; hardCapUsd?: number; maxOrders?: number; maxDirectorTurns?: number };

/** Who journaled an action: the engine itself, or a host command (customer input). @public */
export type JournalOrigin = "engine" | "host";

/**
 * One journal line. `ephemeral` records (progress/usage) are kept for replay of the UI; `fold` ignores them.
 * `origin` (absent = "engine"; B10 passes it to `reduce`) lets the reducer accept host-only actions. @public
 */
export type JournalRecord =
  | { seq: number; at: number; a: BurrowAction; origin?: JournalOrigin }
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
  | {
      kind: "done";
      /** Mystery only (goes at D1e). */
      patch?: Patch;
      /** Studio: the files the run staged and what it read (→ `order.complete`). */
      writes?: FileWrite[];
      reads?: ReadEntry[];
      report?: BotReport;
      noop?: string;
      costUsd: number;
    }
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
