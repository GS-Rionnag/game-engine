/**
 * The engine-owned checks layer (WO11.B2b5, spec §3 Planner row, §4.4): given the workbench after an
 * accepted write, the `BurrowAction`s the engine takes itself. An I/O adapter by role (the playtest is
 * async), but deterministic: the dataset, clock, canon, tester, assembler and playtest are injected, it
 * journals nothing and never mutates its input.
 *
 * `afterWrite(wb, slot, byOrder)` (the write is already reduced into `wb`):
 * - `report` writes change no content (decision 3): nothing.
 * - Canon v2 over the workbench's claims (every `{ id, claims: CanonClaim[] }` item of every content
 *   slot but the blueprint, as `composeInspectorBrief` reads them) → `canon.result` at `wb.version`.
 * - Errors owned by the written slot (a claim's issue belongs to the slot holding the claim; any other
 *   issue to `blueprint`) bounce to the authoring bot: a `message` of kind `bounce` with the issues
 *   verbatim, plus an engine-origin order to that bot on the same slot. The limit is
 *   `MAX_BOUNCES_PER_SLOT`, counting the engine's earlier bounces on the slot (bounce messages whose
 *   `orderId` wrote it) plus `failuresBySlot` (decision 5: one counter). At the limit, or when the author
 *   is retired or unknown, the engine escalates instead: a `bounce` message to the Director, no order.
 * - A `case` write → `validateCase` (below). Valid, 0 canon errors owned by `case`, not yet locked →
 *   `slot.lock` case. Problems bounce like canon errors (in the same message).
 * - A `blueprint` write → the cheap deterministic checks: assemble (default: the slot's value), the
 *   injected tester → `gate.result` tester at `wb.version`; when it passes and a playtest is injected,
 *   `gate.result` playtest too. With no tester injected nothing runs. Tester failures don't bounce: the
 *   Director routes them.
 *
 * `onFinishRefused(wb, missing?, hint?)`: runs `missingChecks` until nothing new can run, reducing each
 * result locally so a fresh canon can unlock the Inspector order and a tester pass the playtest. Runs →
 * `canon.result` / `gate.result` (no bounces: the authors were bounced when they wrote; a playtest that
 * isn't injected is skipped). Orders (engine-origin, at most one per check per call, none while one of
 * that bot type is live): the Inspector with `composeInspectorBrief(wb, hint)` as its task (the full
 * brief, not cut to the Director's 1,200-character task limit); the critics, one order per live critic.
 * With no live bot of the type the engine hires one (`bot.spawn`). With `missing` given, only checks for
 * those gates are scheduled.
 *
 * Studio builds (`config.studio`, WO12.B7a, Phase N §2.4/§2.6, W+T A3): the checks are the injected `BuildChecks`.
 * - `afterOrder(wb, orderId, changed)` (the order's commit is already reduced into `wb`): a completed Inspector
 *   order → `gate.result` inspector at the inspector key (a noop is never a pass); when `changed` touches a project
 *   input (`src/ assets/ sounds/ game.json`) and the test build isn't at the project key → `buildCheck("test")` →
 *   `build.result`, and its error diagnostics bounce to each file's last writer (`bounceDiagnostics`); a clean new
 *   build then re-checks the last passed route at once (`replayProof` → `proof.result { recheckOf }`). Every
 *   completed tester order → `proof.result { testerOrder }` (`testerProof`; without it an unproven, not-passed
 *   result at the dist key) (WO12.B10).
 * - `onFinishRefused` runs `studioMissingChecks` at fresh keys after every run: build; the re-check of the last
 *   passed route (`replayProof` → `proof.result { recheckOf }`) or, only after a failed re-check, a tester order;
 *   `fuzz`; `extractStrings` paired with the proof's captured text; `canon(strings, captured)` (canon requires the
 *   captured entries: without them it doesn't run); the Inspector order (`composeStudioInspectorBrief`); the critics.
 *   A missing optional check function means that check never runs here.
 */
import {
  type BotId,
  type BuildMode,
  type BuildResult,
  type CanonClaim,
  type DatasetWorld,
  type Diagnostic,
  type FuzzResult,
  foldKey,
  globCovers,
  type MakerBotType,
  MODULE_OWNERS,
  type OrderId,
  type PlaytestResult,
  type ProjectPath,
  type ProofResult,
  type RouteId,
  type Sha256,
  type Slot,
  type StringsReport,
  type TextEntry,
} from "@ce/contracts";
import {
  type DatasetIndex as CanonIndex,
  type CanonV2Issue,
  type CanonV2Report,
  checkCanonV2,
  indexDataset,
} from "../checks/canon-v2";
import { MAX_BOUNCES_PER_SLOT, slotKind } from "./constants";
import {
  composeInspectorBrief,
  type GateKeys,
  type GateMiss,
  MIN_CLUES,
  missingChecks,
  type ScheduledCheck,
  type StudioCheck,
  studioMissingChecks,
} from "./gates";
import { isTerminal, workKey } from "./order-machine";
import { resolveReads } from "./slots";
import { reduce } from "./state";
import type {
  BotRecord,
  BurrowAction,
  Clock,
  DatasetIndex,
  OrderRecord,
  TesterReport,
  TestResult,
  Workbench,
} from "./types";

/** What `assemble` produces and the injected tester and playtest consume; opaque to the runner. */
export type Assembled = Record<string, unknown>;

export interface ChecksRunnerDeps {
  /** The build's dataset, or its canon v2 index (indexed once here otherwise). */
  dataset: DatasetWorld | CanonIndex;
  /** Stamps `queuedAt` on engine orders. */
  clock: Pick<Clock, "now">;
  canon?: typeof checkCanonV2;
  /** The deterministic tester; without it the tester gate is never run here. */
  tester?: (built: Assembled) => TestResult;
  /** The thing to check; default: the `blueprint` slot's value. */
  assemble?: (wb: Workbench) => Assembled | { error: string };
  /** The deterministic playtest; without it the playtest gate is never run here. */
  playtest?: (built: Assembled) => Promise<PlaytestResult>;
  /** Studio: the injected build checks (A3); without them no studio check runs here. */
  build?: BuildChecks;
}

export interface ChecksRunner {
  afterWrite(wb: Workbench, slot: Slot, byOrder: OrderId): Promise<BurrowAction[]>;
  /** Studio: after an order's commit (already reduced into `wb`), `changed` = the paths it wrote. */
  afterOrder(
    wb: Workbench,
    orderId: OrderId,
    changed: readonly ProjectPath[],
  ): Promise<BurrowAction[]>;
  onFinishRefused(
    wb: Workbench,
    missing?: readonly GateMiss[],
    directorHint?: string,
  ): Promise<BurrowAction[]>;
}

/** Where escalations go when no live Director bot is on the workbench. */
const DIRECTOR = "director";
const TASK_MAX = 1200;

const clip = (s: string, n: number): string => (s.length <= n ? s : `${s.slice(0, n - 1)}…`);
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

// ── Case validation ─────────────────────────────────────────────────────────────────────────────

/** The dataset slugs a clue references: `implies`, `foundAt.{objectId,characterId,placeId}`, `refs[]`, `cites[]`. */
function clueRefs(clue: Record<string, unknown>): string[] {
  const out: string[] = [];
  const implies = str(clue.implies);
  if (implies !== undefined) out.push(implies);
  const at = clue.foundAt as Record<string, unknown> | undefined;
  if (at && typeof at === "object") {
    for (const k of ["objectId", "characterId", "placeId"]) {
      const v = str(at[k]);
      if (v !== undefined) out.push(v);
    }
  }
  for (const k of ["refs", "cites"]) {
    const list = clue[k];
    if (Array.isArray(list)) for (const v of list) if (typeof v === "string") out.push(v);
  }
  return out;
}

/**
 * Solver-style validation of a case file before the engine locks it. Returns the problems in a fixed
 * order (empty = valid). The case is a free-form slot value, so this reads only what it needs:
 * 1. a cast (`cast: { id, role? }[]`) whose ids are all dataset slugs;
 * 2. a culprit that is in the cast and is not the player (`role: "player"`);
 * 3. at least `MIN_CLUES` clues (the completeness gate's minimum: a locked case can't gain clues
 *    without an unlock);
 * 4. every slug a clue references exists in the dataset (`clueRefs`); the claims in clues are canon
 *    v2's job, and its errors block the lock separately;
 * 5. a deduction path: at least one clue `implies` the culprit;
 * 6. a `playerCharacter`, when set, that is in the merged cast with role `player` (a re-plan can leave an earlier role
 *    in place: `applyPatch` skips an appended cast member whose id already exists).
 * The tester's solver needs the whole assembled game, so the full solve runs after assembly, not here.
 */
export function validateCase(value: Record<string, unknown>, idx: DatasetIndex): string[] {
  const problems: string[] = [];
  const cast = Array.isArray(value.cast) ? value.cast : [];
  const members = new Map<string, boolean>(); // id → is the player
  if (cast.length === 0) problems.push("the case file has no cast");
  for (const c of cast) {
    const m = (c ?? {}) as Record<string, unknown>;
    const id = str(m.id);
    if (id === undefined) {
      problems.push("a cast entry has no id");
      continue;
    }
    if (!idx.bySlug.has(id)) problems.push(`cast member "${id}" is not a slug in the dataset`);
    members.set(id, m.role === "player");
  }

  const culprit = str(value.culprit);
  if (culprit === undefined || culprit === "") problems.push("the case file names no culprit");
  else if (!members.has(culprit)) problems.push(`the culprit "${culprit}" is not in the cast`);
  else if (members.get(culprit)) problems.push(`the culprit "${culprit}" is the player character`);

  const player = str(value.playerCharacter);
  if (player !== undefined && player !== "") {
    if (!members.has(player)) problems.push(`the player character "${player}" is not in the cast`);
    else if (members.get(player) === false) {
      const role = cast
        .map((c) => (c ?? {}) as Record<string, unknown>)
        .find((c) => c.id === player)?.role;
      problems.push(
        `the player character "${player}" has role ${str(role) ?? "none"} in the cast; it must have role player`,
      );
    }
  }

  const clues = (Array.isArray(value.clues) ? value.clues : []).map(
    (c) => (c ?? {}) as Record<string, unknown>,
  );
  if (clues.length < MIN_CLUES) {
    problems.push(
      `the case file has ${plural(clues.length, "clue")}; at least ${MIN_CLUES} are needed`,
    );
  }
  for (const clue of clues) {
    const id = str(clue.id) ?? "?";
    for (const ref of clueRefs(clue)) {
      if (!idx.bySlug.has(ref)) {
        problems.push(`clue "${id}" references "${ref}", which is not a slug in the dataset`);
      }
    }
  }
  if (culprit !== undefined && culprit !== "" && !clues.some((c) => c.implies === culprit)) {
    problems.push(`no clue implies the culprit "${culprit}": there is no deduction path`);
  }
  return problems;
}

// ── Claims and issue ownership ──────────────────────────────────────────────────────────────────

interface ClaimSource {
  claim: CanonClaim;
  slot: Slot;
  line: string;
}

/** Every claim of every content slot except the blueprint, slot by slot, field by field (sorted). */
function collectClaims(wb: Workbench): ClaimSource[] {
  const out: ClaimSource[] = [];
  for (const slot of Object.keys(wb.slots).sort()) {
    const kind = slotKind(slot);
    if (kind === "report" || kind === "blueprint") continue;
    const value = wb.slots[slot]?.value ?? {};
    for (const field of Object.keys(value).sort()) {
      const items = value[field];
      if (!Array.isArray(items)) continue;
      for (const item of items) {
        const it = item as { id?: unknown; claims?: unknown } | null;
        if (!Array.isArray(it?.claims)) continue;
        for (const c of it.claims) {
          const cl = c as Record<string, unknown> | null;
          const subject = str(cl?.subject);
          const relation = str(cl?.relation);
          const object = str(cl?.object);
          if (subject === undefined || relation === undefined || object === undefined) continue;
          const lineId = str(cl?.lineId) ?? str(it.id);
          out.push({
            claim: { subject, relation, object, ...(lineId !== undefined ? { lineId } : {}) },
            slot,
            line: `${slot}#${lineId ?? "?"}`,
          });
        }
      }
    }
  }
  return out;
}

const CLAIM_PATH = /^claims\[(\d+)\]/;

/** The slot an issue belongs to: the claim's slot for `claims[i]` paths, else the blueprint. */
function ownerOf(issue: CanonV2Issue, claims: readonly ClaimSource[]): Slot {
  const m = CLAIM_PATH.exec(issue.path);
  if (!m) return "blueprint";
  return claims[Number(m[1])]?.slot ?? "blueprint";
}

function issueLine(issue: CanonV2Issue, claims: readonly ClaimSource[]): string {
  const m = CLAIM_PATH.exec(issue.path);
  const where = m ? claims[Number(m[1])]?.line : undefined;
  const slugs = issue.slugs.join(", ") || "-";
  return `- ${issue.issueId} [${issue.code}] @ ${where ?? issue.path}: ${issue.message} (slugs: ${slugs})`;
}

// ── Engine orders and bots ──────────────────────────────────────────────────────────────────────

const LIVE_STATES = (o: OrderRecord) => !isTerminal(o.state);

/** A fresh order id from `base` (lowercase, dashes, ≤ 64 chars), suffixed until it is unused. */
function freshId(wb: Workbench, base: string, taken: ReadonlySet<string> = new Set()): OrderId {
  const root = base
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, 56);
  let id = root;
  for (let k = 2; wb.orders[id] || taken.has(id); k++) id = `${root}-${k}`;
  return id;
}

function engineOrder(
  wb: Workbench,
  id: OrderId,
  bot: { id: BotId; type: MakerBotType },
  slot: Slot | null,
  task: string,
  now: number,
): OrderRecord {
  return {
    id,
    spec: { id, to: bot.id, task, ...(slot !== null ? { slot } : {}) },
    botId: bot.id,
    botType: bot.type,
    origin: "engine",
    slot,
    reads: resolveReads(bot.type, wb),
    state: "queued",
    attempt: 0,
    createdSeq: wb.seq + 1,
    queuedAt: now,
    costUsd: 0,
    prefixKey: bot.type,
  };
}

const BOT_NAMES: Partial<Record<MakerBotType, string>> = {
  inspector: "Inspector",
  critic: "Critic",
};

/** The live bots of `type` (by id), or one the engine hires (`spawn`) when there is none. */
function botsOf(wb: Workbench, type: MakerBotType): { bots: BotRecord[]; spawn?: BotRecord } {
  const live = Object.values(wb.bots)
    .filter((b) => b.alive && b.type === type)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  if (live.length > 0) return { bots: live };
  const names = new Set(
    Object.values(wb.bots)
      .filter((b) => b.alive)
      .map((b) => b.name.trim().toLowerCase()),
  );
  const base = BOT_NAMES[type] ?? type;
  let name = base;
  for (let k = 2; names.has(name.toLowerCase()); k++) name = `${base} ${k}`;
  let n = 1;
  while (wb.bots[`${type}-${n}`]) n++;
  const bot: BotRecord = {
    id: `${type}-${n}`,
    type,
    name,
    lead: false,
    variant: 0,
    alive: true,
    ordersIssued: 0,
  };
  return { bots: [bot], spawn: bot };
}

function directorId(wb: Workbench): BotId {
  const d = Object.values(wb.bots)
    .filter((b) => b.alive && b.type === "director")
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))[0];
  return d?.id ?? DIRECTOR;
}

/** The engine's earlier bounces on `slot` (to a bot, not escalations). */
function bouncesOn(wb: Workbench, slot: Slot, director: BotId): number {
  return wb.messages.filter(
    (m) =>
      m.from === "engine" &&
      m.kind === "bounce" &&
      m.to !== director &&
      m.orderId !== undefined &&
      wb.orders[m.orderId]?.slot === slot,
  ).length;
}

/** A bounce to the author with a follow-up order, or the escalation to the Director. */
function bounce(
  wb: Workbench,
  slot: Slot,
  byOrder: OrderId,
  body: string,
  now: number,
): BurrowAction[] {
  const director = directorId(wb);
  const used = bouncesOn(wb, slot, director) + (wb.failuresBySlot[slot] ?? 0);
  const author = wb.orders[byOrder];
  const bot = author ? wb.bots[author.botId] : undefined;
  const why =
    used >= MAX_BOUNCES_PER_SLOT
      ? `${slot} has been bounced or failed ${used} times (limit ${MAX_BOUNCES_PER_SLOT}); the engine won't bounce it again. Re-plan it.`
      : !author || !bot || bot.type === "director"
        ? `the author of ${slot} (order ${byOrder}) is unknown, so the engine can't bounce it.`
        : !bot.alive
          ? `${bot.id}, the author of ${slot}, is retired, so the engine can't bounce it.`
          : undefined;
  if (why !== undefined || !author || !bot) {
    return [
      {
        t: "message",
        msg: {
          from: "engine",
          to: director,
          kind: "bounce",
          text: `Escalation: ${why ?? ""}\n${body}`,
          orderId: byOrder,
        },
      },
    ];
  }
  const n = used + 1;
  const id = freshId(wb, `fix-${slot.replace("/", "-")}-${n}`);
  const task = clip(
    `Fix ${slot}: the engine bounced your last write (bounce ${n} of ${MAX_BOUNCES_PER_SLOT}). Correct exactly these issues and keep everything else.\n${body}`,
    TASK_MAX,
  );
  return [
    {
      t: "message",
      msg: { from: "engine", to: bot.id, kind: "bounce", text: body, orderId: byOrder },
    },
    {
      t: "order.create",
      order: engineOrder(wb, id, { id: bot.id, type: author.botType }, slot, task, now),
    },
  ];
}

// ── Studio checks (WO12.B7a, Phase N §2.4, §2.6, Phase W+T A3) ──────────────────────────────────

/**
 * The studio build's deterministic checks, injected (A3; T13/T15/T16 implement them, Phase R binds them). The keys
 * hash files, the dist and the dataset with `node:crypto`, so they are computed here, outside the pure gates.
 * `replayProof`, `fuzz` and `capturedText` are optional: a check whose function is missing never runs here.
 * @public
 */
export interface BuildChecks {
  buildCheck(mode: BuildMode): Promise<BuildResult>;
  extractStrings(): Promise<StringsReport>;
  /** Canon over the extracted strings and the text the proof replay captured (canon-strings: never without it). */
  canon(s: StringsReport, captured: readonly TextEntry[]): CanonV2Report;
  /** The project's current input keys (§2.4). */
  keys(wb: Workbench): Promise<GateKeys>;
  /** Replays a passed route on the current test dist (replay + control, same seed); the result carries `recheckOf`. */
  replayProof?(route: ProvenRoute, recheckOf: RouteId): Promise<ProofResult>;
  /** Random play on the current test dist. */
  fuzz?(): Promise<FuzzResult>;
  /** The entries of a proof replay's captured text, by its hash (absent when the store lost them). */
  capturedText?(hash: Sha256): Promise<readonly TextEntry[] | undefined>;
  /**
   * The proof of a completed tester order (WO12.B10; Phase Q implements it): the route the play server recorded for
   * the order, replayed with its control run on the current test dist. Absent → every tester completion records an
   * unproven result (no route, not eligible, not passed) at the dist key.
   */
  testerProof?(order: OrderRecord, report: TesterReport | undefined): Promise<ProofResult>;
}

/** The route of a passed proof, as a re-check replays it. @public */
export type ProvenRoute = NonNullable<ProofResult["route"]>;

/** Paths whose change moves the project key (§2.4): a write anywhere else needs no build. */
const PROJECT_INPUTS = ["src/**", "assets/**", "sounds/**", "game.json"];
const isProjectInput = (p: string): boolean =>
  PROJECT_INPUTS.some((g) => {
    try {
      return globCovers(g, p);
    } catch {
      return false;
    }
  });

/** The most diagnostics one bounce quotes. */
const BOUNCE_LINES = 20;

const diagLine = (d: Diagnostic): string => {
  const at =
    d.file === undefined
      ? ""
      : `${d.file}${d.line !== undefined ? `:${d.line}${d.col !== undefined ? `:${d.col}` : ""}` : ""} `;
  const tag = d.rule ?? d.code;
  return `- ${at}[${d.source}${tag !== undefined ? ` ${tag}` : ""}] ${oneLine(d.message, 300)}`;
};

const oneLine = (s: string, n: number): string => clip(s.replace(/\s+/g, " ").trim(), n);

const MODULE_ROLES: ReadonlySet<string> = new Set(MODULE_OWNERS);

/** A studio engine-origin order (slot-free; leases resolved at admission). */
function studioEngineOrder(
  wb: Workbench,
  id: OrderId,
  bot: { id: BotId; type: MakerBotType },
  task: string,
  now: number,
  w: { module?: string; writes?: string[] } = {},
): OrderRecord {
  return {
    id,
    spec: {
      id,
      to: bot.id,
      task: clip(task, TASK_MAX),
      ...(w.module !== undefined ? { module: w.module } : {}),
      ...(w.writes !== undefined ? { writes: w.writes } : {}),
    },
    botId: bot.id,
    botType: bot.type,
    origin: "engine",
    slot: null,
    reads: [],
    state: "queued",
    attempt: 0,
    createdSeq: wb.seq + 1,
    queuedAt: now,
    costUsd: 0,
    prefixKey: bot.type,
    ...(w.module !== undefined ? { module: w.module } : {}),
  };
}

/** Earlier engine bounces to a bot about orders on work key `key` (escalations to the Director don't count). */
function bouncesOnWork(wb: Workbench, key: string, director: BotId): number {
  return wb.messages.filter((m) => {
    if (m.from !== "engine" || m.kind !== "bounce" || m.to === director) return false;
    const o = m.orderId === undefined ? undefined : wb.orders[m.orderId];
    return o !== undefined && workKey(wb, o) === key;
  }).length;
}

/**
 * The error diagnostics of a failed build, bounced to each file's last writer (§2.6): one `bounce` message per
 * writing order with its errors verbatim, plus an engine-origin fix order to that bot on the same work (its module;
 * the Builder: the diagnosed files) — unless the work already failed or bounced `MAX_BOUNCES_PER_SLOT` times, a live
 * order already works it, or the writer is the engine, the customer, unknown or retired: then one escalation to the
 * Director. Errors without a file, or in a file no order wrote, go to the Director too.
 */
function bounceDiagnostics(wb: Workbench, result: BuildResult, now: number): BurrowAction[] {
  const errors = result.diagnostics.filter((d) => d.severity === "error");
  if (errors.length === 0) return [];
  const director = directorId(wb);
  const byWriter = new Map<string, Diagnostic[]>();
  const orphans: Diagnostic[] = [];
  for (const d of errors) {
    const by = d.file === undefined ? undefined : wb.files?.[foldKey(d.file)]?.by;
    const writer = by === undefined ? undefined : wb.orders[by];
    if (!writer) orphans.push(d);
    else byWriter.set(writer.id, [...(byWriter.get(writer.id) ?? []), d]);
  }
  const out: BurrowAction[] = [];
  const escalate = (why: string, ds: readonly Diagnostic[], orderId?: OrderId) =>
    out.push({
      t: "message",
      msg: {
        from: "engine",
        to: director,
        kind: "bounce",
        text: clip(
          [`Escalation: ${why}`, ...ds.slice(0, BOUNCE_LINES).map(diagLine)].join("\n"),
          2000,
        ),
        ...(orderId !== undefined ? { orderId } : {}),
      },
    });
  const taken = new Set<string>();
  let cur = wb;
  for (const [writerId, ds] of [...byWriter.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const writer = wb.orders[writerId] as OrderRecord;
    const bot = wb.bots[writer.botId];
    const key = workKey(wb, writer);
    const body = [
      `The test build failed with ${plural(ds.length, "error")} in files you wrote (order ${writer.id}):`,
      ...ds.slice(0, BOUNCE_LINES).map(diagLine),
      ...(ds.length > BOUNCE_LINES ? [`- … and ${ds.length - BOUNCE_LINES} more`] : []),
    ].join("\n");
    const used =
      key === undefined ? 0 : bouncesOnWork(wb, key, director) + (wb.failuresByWork?.[key] ?? 0);
    const canFix = MODULE_ROLES.has(writer.botType)
      ? writer.module !== undefined
      : writer.botType === "builder";
    const why =
      key === undefined || !canFix
        ? `the build errors in files of order ${writer.id} (${writer.botType}) have no work the engine can re-order.`
        : used >= MAX_BOUNCES_PER_SLOT
          ? `work ${key} has been bounced or failed ${used} times (limit ${MAX_BOUNCES_PER_SLOT}); the engine won't bounce it again. Re-plan it.`
          : !bot || bot.type === "director"
            ? `the writer of order ${writer.id} is unknown, so the engine can't bounce it.`
            : !bot.alive
              ? `${bot.id}, who wrote these files, is retired, so the engine can't bounce it.`
              : undefined;
    if (why !== undefined || !bot || key === undefined) {
      escalate(why ?? "", ds, writer.id);
      continue;
    }
    out.push({
      t: "message",
      msg: {
        from: "engine",
        to: bot.id,
        kind: "bounce",
        text: clip(body, 2000),
        orderId: writer.id,
      },
    });
    const live = Object.values(cur.orders).some(
      (o) => !isTerminal(o.state) && o.attachedTo === undefined && workKey(cur, o) === key,
    );
    if (live) continue; // the live order on this work gets the message; no second order
    const n = used + 1;
    const id = freshId(cur, `fix-${writer.module ?? "build"}-${n}`, taken);
    taken.add(id);
    const files = [...new Set(ds.flatMap((d) => (d.file === undefined ? [] : [d.file])))];
    const order = studioEngineOrder(
      cur,
      id,
      { id: bot.id, type: writer.botType },
      `Fix the test build (bounce ${n} of ${MAX_BOUNCES_PER_SLOT}): correct exactly these errors and keep everything else.\n${body}`,
      now,
      writer.botType === "builder" ? { writes: files } : { module: writer.module as string },
    );
    out.push({ t: "order.create", order });
    cur = { ...cur, orders: { ...cur.orders, [id]: order } };
  }
  if (orphans.length > 0) {
    escalate(
      "the test build has errors in no file a bot wrote; route them (the Builder, or the template).",
      orphans,
    );
  }
  return out;
}

const SUMMARY_MAX = 400;

/**
 * The Inspector's brief in a studio build: the canon report's warnings to rule on by issue id, its errors for
 * context (not waivable), and the Director's non-binding hint. @public (B10 / Phase R may show it)
 */
export function composeStudioInspectorBrief(wb: Workbench, directorHint?: string): string {
  const out = [
    `# Inspector brief (composed by the engine) for build ${wb.buildId}`,
    "",
    "Rule on the game's text against the dataset. Adjudicate every canon warning below by its issue id: uphold",
    "it (it must be fixed) or dismiss it, with a reason. Canon errors are not yours to rule on.",
  ];
  const c = wb.canon;
  if (!c) out.push("", "Canon has not run yet.");
  else {
    const line = (i: CanonV2Issue) =>
      `- ${i.issueId} [${i.code}] @ ${i.path}: ${oneLine(i.message, 300)} (slugs: ${i.slugs.join(", ") || "-"})`;
    out.push("", `## Warnings to adjudicate (${c.report.warnings.length})`);
    out.push(...(c.report.warnings.length > 0 ? c.report.warnings.map(line) : ["(none)"]));
    out.push("", `## Errors (${c.report.errors.length}; no waiver, listed for context)`);
    out.push(...(c.report.errors.length > 0 ? c.report.errors.map(line) : ["(none)"]));
  }
  const hint = directorHint === undefined ? "" : oneLine(directorHint, SUMMARY_MAX);
  if (hint !== "") {
    out.push("", "## Director's hint (non-binding)", `> ${hint}`);
  }
  return out.join("\n");
}

/**
 * The Inspector's ruling as a gate record (§2.4: keyed by the canon report it ruled on). A noop has no verdict and
 * is never a pass; nor is a report without `verdict: "pass"`; nor a ruling on a report older than the current one
 * (a `canon.result` that arrived after the order was created: the ruling was on other text).
 */
function inspectorGate(wb: Workbench, o: OrderRecord, keys: GateKeys): BurrowAction {
  const verdict = o.noop === undefined ? o.report?.verdict : undefined;
  const canonSeq = wb.canon?.seq;
  const stale = canonSeq !== undefined && canonSeq > o.createdSeq;
  const passed = verdict === "pass" && !stale && wb.canon !== undefined;
  return {
    t: "gate.result",
    gate: "inspector",
    atVersion: wb.version,
    passed,
    detail: {
      verdict: typeof verdict === "string" ? verdict : "none",
      ...(o.noop !== undefined ? { noop: oneLine(o.noop, 200) } : {}),
      ...(stale ? { stale: "canon re-ran on new text after this Inspector was ordered" } : {}),
    },
    ...(keys.inspector !== undefined ? { key: keys.inspector } : {}),
  };
}

// ── The runner ──────────────────────────────────────────────────────────────────────────────────

const isAssemblyError = (r: Assembled | { error: string }): r is { error: string } =>
  "error" in r && typeof r.error === "string";

/** The default assembler: the `blueprint` slot's value. */
function blueprintSlotValue(wb: Workbench): Assembled | { error: string } {
  const slot = wb.slots.blueprint;
  return slot ? slot.value : { error: "there is no blueprint yet" };
}

const reduceAll = (wb: Workbench, actions: readonly BurrowAction[]): Workbench =>
  actions.reduce((cur, a) => reduce(cur, a).wb, wb);

export function createChecksRunner(deps: ChecksRunnerDeps): ChecksRunner {
  const ds = deps.dataset as DatasetWorld | CanonIndex;
  const idx: CanonIndex =
    (ds as { kind?: unknown }).kind === "canon-v2-index"
      ? (ds as CanonIndex)
      : indexDataset(ds as DatasetWorld);
  const canon = deps.canon ?? checkCanonV2;
  const { tester, build } = deps;
  const assemble = deps.assemble ?? blueprintSlotValue;

  /** Canon over the claims of the content slots. */
  function runCanon(wb: Workbench): { report: CanonV2Report; claims: ClaimSource[] } {
    const claims = collectClaims(wb);
    const report = canon(idx, { claims: claims.map((c) => c.claim) });
    return { report, claims };
  }

  /** Tester (+ playtest when it passes and one is injected) on the assembled game; nothing without a tester. */
  async function runTester(
    wb: Workbench,
    built: Assembled | { error: string },
    withPlaytest: boolean,
  ): Promise<BurrowAction[]> {
    if (!tester) return [];
    const v = wb.version;
    if (isAssemblyError(built)) {
      const detail: TestResult = { ok: false, reasons: [built.error] };
      return [{ t: "gate.result", gate: "tester", atVersion: v, passed: false, detail }];
    }
    const result = tester(built);
    const out: BurrowAction[] = [
      { t: "gate.result", gate: "tester", atVersion: v, passed: result.ok, detail: result },
    ];
    if (withPlaytest && result.ok && deps.playtest) out.push(...(await runPlaytest(wb, built)));
    return out;
  }

  async function runPlaytest(wb: Workbench, built: Assembled): Promise<BurrowAction[]> {
    if (!deps.playtest) return [];
    const result = await deps.playtest(built);
    return [
      {
        t: "gate.result",
        gate: "playtest",
        atVersion: wb.version,
        passed: result.passed,
        detail: result,
      },
    ];
  }

  async function afterWrite(wb: Workbench, slot: Slot, byOrder: OrderId): Promise<BurrowAction[]> {
    if (wb.status !== "running") return [];
    const kind = slotKind(slot);
    if (kind === "report") return [];
    const now = deps.clock.now();
    const { report, claims } = runCanon(wb);
    const out: BurrowAction[] = [{ t: "canon.result", atVersion: wb.version, report }];

    const owned = report.errors.filter((e) => ownerOf(e, claims) === slot);
    const sections: string[] = [];
    if (owned.length > 0) {
      sections.push(
        `Canon v2 found ${plural(owned.length, "error")} in ${slot} at v${wb.version}; canon errors have no waiver:`,
        ...owned.map((e) => issueLine(e, claims)),
      );
    }

    if (kind === "case") {
      const entry = wb.slots.case;
      const problems = entry ? validateCase(entry.value, idx) : ["there is no case file"];
      if (problems.length > 0) {
        sections.push("The case file can't be locked yet:", ...problems.map((p) => `- ${p}`));
      } else if (owned.length === 0 && entry && !entry.locked) {
        out.push({
          t: "slot.lock",
          slot: "case",
          locked: true,
          reason: `validated at v${wb.version}: culprit in the cast, clue slugs exist, a deduction path, 0 canon errors`,
        });
      }
    }

    if (sections.length > 0) out.push(...bounce(wb, slot, byOrder, sections.join("\n"), now));

    if (kind === "blueprint") {
      out.push(...(await runTester(wb, assemble(wb), true)));
    }
    return out;
  }

  /** The actions of one runnable check on `wb` (empty when it can't run here). */
  async function runCheck(wb: Workbench, check: ScheduledCheck["check"]): Promise<BurrowAction[]> {
    if (check === "canon") {
      return [{ t: "canon.result", atVersion: wb.version, report: runCanon(wb).report }];
    }
    if (check === "tester") return runTester(wb, assemble(wb), false);
    if (check === "playtest") {
      const built = assemble(wb);
      return isAssemblyError(built) ? [] : runPlaytest(wb, built);
    }
    return [];
  }

  /** Engine-origin orders for the Inspector or the critic panel (none while one is live). */
  function orderCheck(
    wb: Workbench,
    c: ScheduledCheck,
    hint: string | undefined,
    now: number,
  ): BurrowAction[] {
    const type: MakerBotType = c.check === "inspector" ? "inspector" : "critic";
    if (Object.values(wb.orders).some((o) => o.botType === type && LIVE_STATES(o))) return [];
    const { bots, spawn } = botsOf(wb, type);
    const out: BurrowAction[] = spawn ? [{ t: "bot.spawn", bot: spawn }] : [];
    const v = wb.version;
    if (type === "inspector") {
      const bot = bots[0] as BotRecord;
      const id = freshId(wb, `inspect-v${v}`);
      const task = composeInspectorBrief(wb, hint);
      out.push({
        t: "order.create",
        order: engineOrder(wb, id, { id: bot.id, type }, "report", task, now),
      });
      return out;
    }
    const personas = c.personas?.length
      ? ` Re-check the findings of: ${c.personas.join(", ")}.`
      : "";
    const task = clip(
      `Play the game at v${v} and file your findings (${c.reason}).${personas}`,
      TASK_MAX,
    );
    const taken = new Set<string>();
    for (const bot of bots) {
      const id = freshId(wb, `critique-v${v}-${bot.id}`, taken);
      taken.add(id);
      out.push({
        t: "order.create",
        order: engineOrder(wb, id, { id: bot.id, type }, null, task, now),
      });
    }
    return out;
  }

  // ── studio (WO12.B7a) ──

  /** The test build and its bounces; nothing when the build checks aren't injected. */
  async function runBuild(wb: Workbench, now: number): Promise<BurrowAction[]> {
    if (!build) return [];
    const result = await build.buildCheck("test");
    const out: BurrowAction[] = [{ t: "build.result", result }];
    const after = reduceAll(wb, out);
    return [...out, ...bounceDiagnostics(after, result, now)];
  }

  /** Every tester completion records a proof (§2.4): the injected one, else an unproven result at the dist. */
  async function testerProofOf(
    wb: Workbench,
    o: OrderRecord,
    keys: GateKeys,
  ): Promise<BurrowAction[]> {
    if (!build) return [];
    const report = wb.testerReports?.[o.id];
    if (build.testerProof) {
      const result = await build.testerProof(o, report);
      return [{ t: "proof.result", result: { ...result, testerOrder: o.id } }];
    }
    const key = keys.dist ?? wb.build?.test?.dist?.key;
    if (key === undefined) return [];
    const unproven: ProofResult = {
      key,
      testerOrder: o.id,
      verdict: report?.verdict ?? "stuck",
      eligible: false,
      guards: { wonAtFrame0: false, inputEvents: 0, foreignActions: 0, engineSeed: false },
      passed: false,
    };
    return [{ t: "proof.result", result: unproven }];
  }

  /**
   * A new clean test build re-checks the last passed route at once (§2.4: before any new tester): replay + control on
   * the new dist → `proof.result { recheckOf }`. Nothing when no route has passed, or the proof is already at the dist.
   */
  async function recheckAfterBuild(wb: Workbench): Promise<BurrowAction[]> {
    const route = wb.passedProof?.route;
    if (!build?.replayProof || !route || !wb.build?.test?.ok) return [];
    const keys = await build.keys(wb);
    const checks = studioMissingChecks(wb, keys);
    const c = checks.find((x) => x.check === "proof" && x.via === "run");
    if (c?.recheckOf === undefined) return [];
    const result = await build.replayProof(route, c.recheckOf);
    return [{ t: "proof.result", result: { ...result, recheckOf: c.recheckOf } }];
  }

  async function afterOrder(
    wb: Workbench,
    orderId: OrderId,
    changed: readonly ProjectPath[],
  ): Promise<BurrowAction[]> {
    if (!wb.config.studio || wb.status !== "running" || !build) return [];
    const o = wb.orders[orderId];
    if (!o) return [];
    const now = deps.clock.now();
    const keys = await build.keys(wb);
    const out: BurrowAction[] = [];
    if (o.botType === "inspector" && o.state === "completed") out.push(inspectorGate(wb, o, keys));
    if (o.botType === "tester" && o.state === "completed") {
      out.push(...(await testerProofOf(wb, o, keys)));
    }
    const stale = keys.project === undefined || wb.build?.test?.key !== keys.project;
    if (stale && changed.some(isProjectInput)) {
      const built = await runBuild(reduceAll(wb, out), now);
      out.push(...built);
      if (built.some((a) => a.t === "build.result")) {
        out.push(...(await recheckAfterBuild(reduceAll(wb, out))));
      }
    }
    return out;
  }

  /** One live bot of `type` gets an engine order (none while an order of that type is live). */
  function orderOne(
    wb: Workbench,
    type: MakerBotType,
    base: string,
    task: string,
    now: number,
  ): BurrowAction[] {
    if (Object.values(wb.orders).some((x) => x.botType === type && LIVE_STATES(x))) return [];
    const { bots, spawn } = botsOf(wb, type);
    const bot = bots[0] as BotRecord;
    return [
      ...(spawn ? [{ t: "bot.spawn", bot: spawn } as const] : []),
      {
        t: "order.create",
        order: studioEngineOrder(wb, freshId(wb, base), { id: bot.id, type }, task, now),
      },
    ];
  }

  async function runStudioCheck(
    wb: Workbench,
    c: StudioCheck,
    keys: GateKeys,
    now: number,
  ): Promise<BurrowAction[]> {
    if (!build) return [];
    switch (c.check) {
      case "build":
        return runBuild(wb, now);
      case "proof": {
        const route = wb.passedProof?.route;
        if (!build.replayProof || !route || c.recheckOf === undefined) return [];
        const result = await build.replayProof(route, c.recheckOf);
        return [{ t: "proof.result", result: { ...result, recheckOf: c.recheckOf } }];
      }
      case "fuzz":
        return build.fuzz ? [{ t: "fuzz.result", result: await build.fuzz() }] : [];
      case "strings": {
        const capturedHash = wb.proof?.capturedText?.hash;
        if (capturedHash === undefined) return [];
        return [{ t: "strings.result", report: await build.extractStrings(), capturedHash }];
      }
      case "canon": {
        // Canon needs the captured text itself: without it (or the store lost it) canon can't run here.
        const hash = wb.strings?.capturedHash;
        const captured =
          hash === undefined || !build.capturedText ? undefined : await build.capturedText(hash);
        if (!wb.strings || captured === undefined) return [];
        const report = build.canon(wb.strings.extracted, captured);
        return [
          {
            t: "canon.result",
            atVersion: wb.version,
            ...(keys.canon !== undefined ? { key: keys.canon } : {}),
            report,
          },
        ];
      }
      default:
        return [];
    }
  }

  function orderStudioCheck(
    wb: Workbench,
    c: StudioCheck,
    hint: string | undefined,
    now: number,
  ): BurrowAction[] {
    const tag = wb.build?.test?.dist?.key.slice(0, 8) ?? "build";
    if (c.check === "proof") {
      return orderOne(
        wb,
        "tester",
        `test-${tag}`,
        `Play the test build and win it: record a route the engine can replay (${c.reason}).`,
        now,
      );
    }
    if (c.check === "inspector") {
      return orderOne(
        wb,
        "inspector",
        `inspect-${tag}`,
        composeStudioInspectorBrief(wb, hint),
        now,
      );
    }
    if (c.check !== "critics") return [];
    if (Object.values(wb.orders).some((x) => x.botType === "critic" && LIVE_STATES(x))) return [];
    const { bots, spawn } = botsOf(wb, "critic");
    const personas = c.personas?.length
      ? ` Re-check the findings of: ${c.personas.join(", ")}.`
      : "";
    const task = `Play the game and file your findings (${c.reason}).${personas}`;
    const out: BurrowAction[] = spawn ? [{ t: "bot.spawn", bot: spawn }] : [];
    const taken = new Set<string>();
    for (const bot of bots) {
      const id = freshId(wb, `critique-${tag}-${bot.id}`, taken);
      taken.add(id);
      out.push({
        t: "order.create",
        order: studioEngineOrder(wb, id, { id: bot.id, type: "critic" }, task, now),
      });
    }
    return out;
  }

  /** The studio `onFinishRefused`: `studioMissingChecks` at fresh keys after every run, until nothing new runs. */
  async function studioFinishRefused(
    wb: Workbench,
    allowed: ReadonlySet<string> | undefined,
    hint: string | undefined,
  ): Promise<BurrowAction[]> {
    if (!build) return [];
    const now = deps.clock.now();
    const out: BurrowAction[] = [];
    const done = new Set<string>();
    let cur = wb;
    for (let progressed = true; progressed; ) {
      progressed = false;
      const keys = await build.keys(cur);
      for (const c of studioMissingChecks(cur, keys)) {
        const gate = c.check === "strings" ? "canon" : c.check;
        if (allowed && !allowed.has(gate)) continue;
        const key = `${c.check}/${c.via}@${JSON.stringify(keys)}`;
        if (done.has(key)) continue;
        done.add(key);
        const acts =
          c.via === "run"
            ? await runStudioCheck(cur, c, keys, now)
            : orderStudioCheck(cur, c, hint, now);
        if (acts.length === 0) continue;
        out.push(...acts);
        cur = reduceAll(cur, acts);
        if (c.via === "run") {
          progressed = true;
          break; // re-plan at fresh keys: the next check depends on this result
        }
      }
    }
    return out;
  }

  async function onFinishRefused(
    wb: Workbench,
    missing?: readonly GateMiss[],
    directorHint?: string,
  ): Promise<BurrowAction[]> {
    if (wb.status !== "running") return [];
    const allowed = missing ? new Set<string>(missing.map((m) => m.gate)) : undefined;
    if (wb.config.studio) return studioFinishRefused(wb, allowed, directorHint);
    const now = deps.clock.now();
    const out: BurrowAction[] = [];
    const ordered = new Set<string>();
    const ran = new Set<string>();
    let cur = wb;
    // Each pass runs what is runnable now; a run that changed state may unlock the next check.
    for (let progressed = true; progressed; ) {
      progressed = false;
      for (const c of missingChecks(cur)) {
        if (allowed && !allowed.has(c.check)) continue;
        const key = `${c.check}@${cur.version}`;
        if (c.via === "run") {
          if (ran.has(key)) continue;
          ran.add(key);
          const acts = await runCheck(cur, c.check);
          if (acts.length === 0) continue;
          out.push(...acts);
          cur = reduceAll(cur, acts);
          progressed = true;
          break; // re-plan: the next check depends on this result
        }
        if (ordered.has(c.check)) continue;
        ordered.add(c.check);
        const acts = orderCheck(cur, c, directorHint, now);
        out.push(...acts);
        cur = reduceAll(cur, acts);
      }
    }
    return out;
  }

  return { afterWrite, afterOrder, onFinishRefused };
}
