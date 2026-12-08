/**
 * Shared types of the Burrow orchestrator engine (WO11.B2-0). FROZEN: every other burrow module codes
 * against these. Change only deliberately, with the orchestrator, and update every user.
 * Source: docs/superpowers/work-orders/2026-12-06-m11-b2-split.md § `types.ts`.
 * `@public` marks frozen types whose users land in later work orders (it keeps knip from flagging them).
 *
 * Files and records replace slots (WO12.B0, Phase N §2.2–§2.5; the slots went at D1e).
 */
import type {
  AssetProvenance,
  BotId,
  BotName,
  BotType,
  Brief,
  BriefEdits,
  BriefRecord,
  BuildResult,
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
  ProjectPath,
  ProjectRef,
  ProofResult,
  ProviderId,
  QuestionRound,
  Sha256,
  StringsReport,
  StudioAnswer,
  TesterVerdict,
  ThreadId,
  WaitReason,
} from "@ce/contracts";
import type { CanonV2Report } from "../checks/canon-v2";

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

/**
 * The dataset lookup `validate.ts` needs (refs must exist). Structural: canon-v2's `DatasetIndex`
 * (from `indexDataset`) satisfies it as-is.
 * @public
 */
export interface DatasetIndex {
  readonly bySlug: ReadonlyMap<string, unknown>;
}

// ── Building blocks (Phase N §2.2) ───────────────────────────────────────────────────────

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
  state: OrderState;
  attempt: number;
  createdSeq: number;
  queuedAt: number;
  startedAt?: number;
  endedAt?: number;
  waitReason?: WaitReason;
  /** Set by the duplicate-work guard: this order rides on another one's result. */
  attachedTo?: OrderId;
  noop?: string;
  reason?: string;
  costUsd: number;
  memoKey?: string;
  /** Prompt-cache prefix key: same-prefix siblings wait for the first run's first stream event. */
  prefixKey: string;
  /** The globs the order may write (its spec's `writes`, else its module's paths), leased at admission. */
  writes?: PathGlob[];
  /** The design module the order builds (coder, artist, sound and scribe orders). */
  module?: ModuleId;
  /** What the committed run read (its read set, §2.2). */
  reads?: ReadEntry[];
  /** The committed run's report. */
  report?: BotReport;
  /** Re-runs on fresh files after a stale read set (not failures; past 3 the order fails and escalates). */
  reruns?: number;
  /** The journal seq of its last ending (Z-L1d): the ledger shows a failure in the delta after it. */
  endedSeq?: number;
  /** The share of the hard cap its latest run started with (Z-fix2; absent without a reservation). */
  budgetUsd?: number;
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

/** The finish gates (§2.4: brief → build → proof → fuzz → strings/canon → inspector → critics). @public */
export type GateId = "canon" | "inspector" | "critics" | "brief" | "build" | "proof" | "fuzz";

/** @public */
export interface GateRecord {
  gate: GateId;
  atVersion: number;
  passed: boolean;
  detail?: unknown;
  /** The input key the record was computed for (§2.4); it passes only while that is the current key. */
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
  /**
   * Taken before any brief was approved (Z-L1): the brief phase writes nothing by design, so these turns never count
   * toward the stall counter (and never force a final turn); the brief phase has its own repair loop.
   */
  briefPhase?: true;
  /**
   * An order was queued, admitted or running when the turn was taken (Z-L1b): work (a maker's, or the engine's own
   * checks) was under way, so a turn that waits for it is no stall. Only waiting with nothing live counts.
   */
  busy?: true;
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
  /**
   * The loop guard (Z-L1d): one gate failing on consecutive test dists (each a new build of fixed files). `dists` are
   * the dists it failed on, oldest first; `asked` once the engine put the question to the customer. Cleared when the
   * gate passes, replaced when another gate fails.
   */
  gateStreak?: { gate: string; reason: string; dists: string[]; asked?: true };
  /** The share of a Director turn that started and has not ended (`director.start`, Z-fix3). */
  directorShareUsd?: number;
  buildId: string;
  /** Counts committed content changes (file commits); UI and staleness only. */
  version: number;
  /** The `seq` of the last journal record applied. */
  seq: number;
  status: "running" | "finished" | "failed";
  request: { prompt: string; answers: { questionId: string; answer: string }[] };
  config: BurrowConfig;
  orders: Record<OrderId, OrderRecord>;
  bots: Record<BotId, BotRecord>;
  /** Write leases on path globs, taken at admission (§2.2). */
  leases: PathLeases;
  gates: Partial<Record<GateId, GateRecord>>;
  /** `key`: the canon key (§2.4) the report was computed for. */
  /** `seq`: the journal seq the report arrived at (an Inspector ordered before it can't pass it). */
  canon?: { atVersion: number; key?: Sha256; seq?: number; report: CanonV2Report };
  /** Critic findings: an engine-owned store, never a slot (decision 6). */
  findings: FindingRecord[];
  waivers: { findingId: string; reason: string }[];
  messages: LogMessage[];
  mutes: MuteSpec[];
  turns: TurnRecord[];
  /** Customer messages not yet shown to the Director. */
  pendingCustomer: string[];
  crew: {
    paused?: { reason: PauseReason; resumesAt?: number; waits: number };
  };
  costUsd: number;
  /** The stall counter's progress mark (file commits, the customer's answers and approvals, role reports). */
  appliedWrites: number;

  // ── Records (Phase N §2.2): absent until an action writes them ──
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
  /**
   * The outcome of the latest tester proof (`<verdict>:<first failed condition>`, Q2): a tester's proof counts as
   * progress for the stall counter only when this changes (N §8 B10 note).
   */
  testerOutcome?: string;
  /** Work key (the module id, else the sorted folded writes) → failures and bounces (decision 5). */
  failuresByWork?: Record<string, number>;
  /** A remix: the parent project `project.import` copied (absent for a new game). */
  importedFrom?: ProjectRef;
  /**
   * Provenance of the downloaded files (A4): one record per file, by folded path. A remix imports the parent's; the
   * credits files are rendered from it.
   */
  provenance?: AssetProvenance[];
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
  /** Pinned on start so a resume can tell whether prompts or the CLI changed. */
  pins: {
    promptHashes: Record<string, string>;
    /** CLI version per provider (`claude` at least), frozen at `build.start`. Every bot runs on Claude. */
    cliVersions: Partial<Record<ProviderId, string>>;
  };
}

/** Everything that changes a `Workbench`. The journal stores these; `reduce` applies them. */
export type BurrowAction =
  | { t: "build.start"; buildId: string; prompt: string; config: BurrowConfig }
  /** The answers to question round `round` (B2 applies them). */
  | { t: "answers"; round: number; answers: StudioAnswer[] }
  | { t: "customer.message"; text: string }
  | {
      t: "director.turn";
      turn: DirectorTurn;
      rejections: Rejection[];
      forced: boolean;
      /** How many of the oldest `pendingCustomer` messages the turn's summary contained; absent = 0. */
      consumedCustomer?: number;
      /** What the Director's runs for this turn spent (Z-fix2): it counts toward the build's cost. */
      costUsd?: number;
    }
  | { t: "director.failed"; reason: string; costUsd?: number }
  /** A Director turn starts on a share of the hard cap (Z-fix3): a turn in flight on resume is charged it. */
  | { t: "director.start"; budgetUsd: number }
  | { t: "bot.spawn"; bot: BotRecord }
  | { t: "bot.retire"; botId: BotId; reason?: string }
  | { t: "order.create"; order: OrderRecord }
  /** Acquires the write leases. */
  | { t: "order.admit"; orderId: OrderId }
  /** `readVersions`: a field of older journals; nothing reads it. */
  | {
      t: "order.start";
      orderId: OrderId;
      attempt: number;
      readVersions?: Record<string, number>;
      /** The run's share of the hard cap (Z-fix2): a run still in flight on resume is charged it. */
      budgetUsd?: number;
    }
  /** Spend of a run whose order already ended (canceled mid-run, Z-fix2): it still counts. */
  | { t: "order.cost"; orderId: OrderId; costUsd: number }
  | { t: "order.wait"; orderId: OrderId; reason: WaitReason }
  | {
      t: "order.complete";
      orderId: OrderId;
      /** The run's staged files (≤ 200), committed all or nothing. */
      writes?: FileWrite[];
      /** The run's read set (≤ 2000); a moved entry refuses the commit (→ `order.rerun`). */
      reads?: ReadEntry[];
      report?: BotReport;
      noop?: string;
      costUsd: number;
      memoKey?: string;
    }
  /** The order's read set went stale before its commit; it runs again on fresh files. */
  | { t: "order.rerun"; orderId: OrderId; stalePaths: ProjectPath[] }
  | {
      t: "order.end";
      orderId: OrderId;
      to: Exclude<OrderState, "completed" | "queued" | "admitted" | "running">;
      reason?: string;
      /** What the ended run spent (Z-fix): a run that never completed still counts toward the caps. */
      costUsd?: number;
      /** The run's share is settled by this end (Z-fix3): the order holds no unsettled `budgetUsd` any more. */
      settled?: true;
      /** Why the run failed, redacted (Z-L1c): name, message, exit code/signal, stderr tail. Journal only. */
      detail?: string;
    }
  | {
      t: "order.retry";
      orderId: OrderId;
      kind: RetryKind;
      delayMs: number;
      /** What the failed attempt spent (Z-fix). */
      costUsd?: number;
      /** Why the attempt failed, redacted (Z-L1c): name, message, exit code/signal, stderr tail. Journal only. */
      detail?: string;
    }
  /** interrupted → queued (resume only). */
  | { t: "order.requeue"; orderId: OrderId }
  /** `key` (§2.4): the input key the result was computed for. */
  | {
      t: "gate.result";
      gate: GateId;
      atVersion: number;
      passed: boolean;
      detail?: unknown;
      key?: Sha256;
    }
  | { t: "canon.result"; atVersion: number; key?: Sha256; report: CanonV2Report }
  | { t: "message"; msg: Omit<LogMessage, "seq"> }
  | { t: "crew.pause"; reason: PauseReason; resumesAt?: number }
  | { t: "crew.resume" }
  | { t: "build.finish"; title: string; pitch: string }
  | { t: "build.fail"; reason: string }
  // ── Files and records (Phase N §2.2) ──
  /** A question round as built (the Director's free questions + the engine's cards), so replay never rebuilds it. */
  | { t: "questions.ask"; round: QuestionRound }
  | {
      t: "brief.propose";
      brief: Brief;
      by: "director" | "engine";
      /** Entities the brief names that the engine found in the world: offered for a "you decide" picker (Z-L1). */
      worldSlugs?: string[];
    }
  /** Only a host command produces it: refused unless the journal record's origin is "host" (B2; plumbing B10). */
  | { t: "brief.approve"; version: number; edits?: BriefEdits }
  /** The designer's `DesignMeta`; its physics is checked against the approved brief's engine. */
  | { t: "design.set"; design: DesignMeta; orderId?: OrderId }
  /** The engine-written `game.json` (from the brief and the design). */
  | { t: "game.write"; game: GameJson }
  | { t: "build.result"; result: BuildResult }
  | { t: "strings.result"; report: StringsReport; capturedHash?: Sha256 }
  | { t: "proof.result"; result: ProofResult }
  /** `replayed`: the seeds of open fuzz-win findings this fuzz re-ran (only they can clear those findings, Q2). */
  | { t: "fuzz.result"; result: FuzzResult; replayed?: number[] }
  | { t: "tester.report"; orderId: OrderId; report: TesterReport }
  /**
   * The critic panel's outcome on dist `key` (Q2, C30): its findings with the engine's verification (ids are
   * re-assigned by the reducer), and the personas that played. Earlier open findings of those personas are superseded
   * (a re-check that no longer finds a blocker drops it as fixed). Sets `wb.findings` and `gates.critics`.
   */
  | {
      t: "critics.result";
      key: Sha256;
      panel: CriticPanel;
      findings: FindingRecord[];
      personas?: string[];
    }
  /**
   * Remix: the first action after `build.start`. The parent's blobs are copied (never hard-linked) before it is
   * journaled; never the parent's journal. `provenance`: the parent's records for its downloaded files (A4), each
   * naming an imported file by path and hash.
   */
  | {
      t: "project.import";
      from: ProjectRef;
      files: FileBlob[];
      brief: BriefRecord;
      design?: DesignMeta;
      game: GameJson;
      provenance?: AssetProvenance[];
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
  | { t: "budget.raise"; hardCapUsd?: number; maxOrders?: number; maxDirectorTurns?: number }
  /**
   * The customer waives a finding (R2, B0 note: the only way to waive a fuzz win, which the Director may not). Refused
   * unless the journal record's origin is "host", for an unknown or lore finding, or one already waived.
   */
  | { t: "finding.waive"; findingId: string; reason: string };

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
  /**
   * The order's share of the hard cap (Z-fix), reserved when it started: every provider run of the order (retries,
   * a second tester, critic personas) is started with at most `left()` as its `--max-budget-usd` and `spend`s its
   * cost. Absent → only the catalogue's per-run limits apply (executors without `budgetOf`).
   */
  budget?: RunBudget;
}

/** An order's reservation under the hard cap (`createRunBudget`, budgets.ts). @public */
export interface RunBudget {
  readonly capUsd: number;
  /** What its provider runs spent (settled shares and direct spends). */
  readonly spentUsd: number;
  /** A run reported (or was charged) a cost, $0 included (Z-fix3: a reported $0 is known, not unknown). */
  readonly reported: boolean;
  /** What is still free: the cap less what was spent and what the runs in flight hold (never below 0). */
  left(): number;
  /**
   * Starts one provider run on at most `limitUsd` (clipped to `left()`): its limit is held at once, so runs in
   * parallel (critic personas, votes) together never exceed the share (Z-fix3). `settle` once, with its cost.
   */
  open(limitUsd: number): RunShare;
  /** Records a cost outside a share. */
  spend(usd: number): void;
}

/** One provider run's part of an order's (or a Director turn's) share. @public */
export interface RunShare {
  readonly limitUsd: number;
  /** Releases the hold and records the run's cost (idempotent: only the first call counts). */
  settle(costUsd: number): void;
}

export type BotRunOutcome =
  | {
      kind: "done";
      /** The files the run staged and what it read (→ `order.complete`). */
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
   * the engine's default rule (every role uses tools and the MCP server).
   */
  profile?(type: MakerBotType): { usesTools: boolean; usesMcp: boolean };
  /**
   * The most one order of `type` may spend over all its provider runs (Z-fix). With it, the engine reserves
   * `min(budgetOf(type), what is left under the hard cap)` when the order starts and hands it in as `budget`; an
   * order whose share would be under `MIN_RUN_BUDGET_USD` waits. Absent → no reservation.
   */
  budgetOf?(type: MakerBotType): number;
}

/** Runs one Director turn from its summary. */
export type DirectorRunner = ((
  s: DirectorSummary,
  signal: AbortSignal,
  /** The turn's share of the hard cap (Z-fix2): each run is capped by `left()` and `spend`s its cost. */
  budget?: RunBudget,
) => Promise<DirectorTurn>) & {
  /** The most one Director turn may spend (its runs'); with it the engine reserves the turn's share first. */
  readonly budgetUsd?: number;
};

/** The part of the workbench a bot run is handed: the project version and its order's dataset refs. @public */
export interface WorkbenchSlice {
  version: number;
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
