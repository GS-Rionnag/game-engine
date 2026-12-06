/**
 * The engine-owned checks layer (WO11.B2b5, spec §3 Planner row, §4.4): given the workbench after an
 * accepted write, the `BurrowAction`s the engine takes itself. An I/O adapter by role (the playtest is
 * async), but deterministic: the dataset, clock, canon, tester, assembler and playtest are injected, it
 * journals nothing and never mutates its input.
 *
 * `afterWrite(wb, slot, byOrder)` (the write is already reduced into `wb`):
 * - `report` writes change no content (decision 3): nothing.
 * - Canon v2 over the workbench's claims (every `{ id, claims: CanonClaim[] }` item of every content
 *   slot but the blueprint, as `composeInspectorBrief` reads them) plus the assembled blueprint, when a
 *   `blueprint` slot exists → `canon.result` at `wb.version`.
 * - Errors owned by the written slot (a claim's issue belongs to the slot holding the claim; a blueprint
 *   issue to `blueprint`) bounce to the authoring bot: a `message` of kind `bounce` with the issues
 *   verbatim, plus an engine-origin order to that bot on the same slot. The limit is
 *   `MAX_BOUNCES_PER_SLOT`, counting the engine's earlier bounces on the slot (bounce messages whose
 *   `orderId` wrote it) plus `failuresBySlot` (decision 5: one counter). At the limit, or when the author
 *   is retired or unknown, the engine escalates instead: a `bounce` message to the Director, no order.
 * - A `case` write → `validateCase` (below). Valid, 0 canon errors owned by `case`, not yet locked →
 *   `slot.lock` case. Problems bounce like canon errors (in the same message).
 * - A `blueprint` write → the cheap deterministic checks: assemble (default: the slot must parse as a
 *   `Blueprint`), the tester → `gate.result` tester at `wb.version`; when it passes and a playtest is
 *   injected, `gate.result` playtest too. Tester failures don't bounce: the Director routes them.
 *
 * `onFinishRefused(wb, missing?, hint?)`: runs `missingChecks` until nothing new can run, reducing each
 * result locally so a fresh canon can unlock the Inspector order and a tester pass the playtest. Runs →
 * `canon.result` / `gate.result` (no bounces: the authors were bounced when they wrote; a playtest that
 * isn't injected is skipped). Orders (engine-origin, at most one per check per call, none while one of
 * that bot type is live): the Inspector with `composeInspectorBrief(wb, hint)` as its task (the full
 * brief, not cut to the Director's 1,200-character task limit); the critics, one order per live critic.
 * With no live bot of the type the engine hires one (`bot.spawn`). With `missing` given, only checks for
 * those gates are scheduled.
 */
import {
  Blueprint,
  type BotId,
  type CanonClaim,
  type DatasetWorld,
  type MakerBotType,
  type OrderId,
  type PlaytestResult,
  type Slot,
} from "@ce/contracts";
import {
  type DatasetIndex as CanonIndex,
  type CanonV2Issue,
  type CanonV2Report,
  checkCanonV2,
  indexDataset,
} from "../checks/canon-v2";
import { type TestResult, testBlueprint } from "../checks/tester";
import { MAX_BOUNCES_PER_SLOT, slotKind } from "./constants";
import {
  composeInspectorBrief,
  type GateMiss,
  MIN_CLUES,
  missingChecks,
  type ScheduledCheck,
} from "./gates";
import { isTerminal } from "./order-machine";
import { resolveReads } from "./slots";
import { reduce } from "./state";
import type { BotRecord, BurrowAction, Clock, DatasetIndex, OrderRecord, Workbench } from "./types";

export interface ChecksRunnerDeps {
  /** The build's dataset, or its canon v2 index (indexed once here otherwise). */
  dataset: DatasetWorld | CanonIndex;
  /** Stamps `queuedAt` on engine orders. */
  clock: Pick<Clock, "now">;
  canon?: typeof checkCanonV2;
  tester?: (bp: Blueprint) => TestResult;
  /** The blueprint to check; default: the `blueprint` slot parsed as a `Blueprint`. */
  assemble?: (wb: Workbench) => Blueprint | { error: string };
  /** The deterministic playtest; without it the playtest gate is never run here. */
  playtest?: (bp: Blueprint) => Promise<PlaytestResult>;
}

export interface ChecksRunner {
  afterWrite(wb: Workbench, slot: Slot, byOrder: OrderId): Promise<BurrowAction[]>;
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
 * The tester's solver needs a whole Blueprint, so the full solve runs after assembly, not here.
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

// ── The runner ──────────────────────────────────────────────────────────────────────────────────

const isAssembled = (r: Blueprint | { error: string }): r is Blueprint =>
  !("error" in r && typeof (r as { error?: unknown }).error === "string");

/** The default assembler: the `blueprint` slot, parsed as a `Blueprint`. */
function parseBlueprintSlot(wb: Workbench): Blueprint | { error: string } {
  const slot = wb.slots.blueprint;
  if (!slot) return { error: "there is no blueprint yet" };
  const parsed = Blueprint.safeParse(slot.value);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  const where = issue && issue.path.length > 0 ? ` at ${issue.path.join(".")}` : "";
  return {
    error: `the blueprint doesn't match the schema${where}${issue ? `: ${issue.message}` : ""}`,
  };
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
  const tester = deps.tester ?? testBlueprint;
  const assemble = deps.assemble ?? parseBlueprintSlot;

  /** Canon over the claims and the assembled blueprint (when a blueprint slot exists). */
  function runCanon(
    wb: Workbench,
    built?: Blueprint | { error: string },
  ): { report: CanonV2Report; claims: ClaimSource[] } {
    const claims = collectClaims(wb);
    const bp = wb.slots.blueprint ? (built ?? assemble(wb)) : undefined;
    const report = canon(idx, {
      ...(bp && isAssembled(bp) ? { blueprint: bp } : {}),
      claims: claims.map((c) => c.claim),
    });
    return { report, claims };
  }

  /** Tester (+ playtest when it passes and one is injected) on the assembled blueprint. */
  async function runTester(
    wb: Workbench,
    built: Blueprint | { error: string },
    withPlaytest: boolean,
  ): Promise<BurrowAction[]> {
    const v = wb.version;
    if (!isAssembled(built)) {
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

  async function runPlaytest(wb: Workbench, bp: Blueprint): Promise<BurrowAction[]> {
    if (!deps.playtest) return [];
    const result = await deps.playtest(bp);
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
    const built = wb.slots.blueprint ? assemble(wb) : undefined;
    const { report, claims } = runCanon(wb, built);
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
      out.push(...(await runTester(wb, built ?? assemble(wb), true)));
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
      return isAssembled(built) ? runPlaytest(wb, built) : [];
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

  async function onFinishRefused(
    wb: Workbench,
    missing?: readonly GateMiss[],
    directorHint?: string,
  ): Promise<BurrowAction[]> {
    if (wb.status !== "running") return [];
    const allowed = missing ? new Set(missing.map((m) => m.gate)) : undefined;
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

  return { afterWrite, onFinishRefused };
}
