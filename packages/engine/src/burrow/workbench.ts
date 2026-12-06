/**
 * The workbench (WO11.B2a2): atomic patch application with per-field merge rules, version bumping,
 * stale detection and read slices. Pure: no `node:*`, no timers; inputs are never mutated.
 * Spec §4.1 (versions, stale, atomic apply), §4.3 (merge rules), §4.7 (unlocking the case); decisions 2–4.
 */
import type { OrderId, Slot } from "@ce/contracts";
import { slotKind } from "./constants";
import { isTerminal } from "./order-machine";
import type {
  BurrowConfig,
  MergeRule,
  OrderRecord,
  Patch,
  SlotEntry,
  SlotKind,
  Workbench,
  WorkbenchSlice,
} from "./types";

/**
 * Per slot kind, the fields a patch may write and how they merge. Any other field is a conflict
 * ("unknown field"). `append` fields take `append`/`remove` ops and merge with concurrent writers
 * (dedupe by `id`, first one wins); `owned` fields take `set` and conflict when written after the
 * order read its slot (the Director re-routes the bounce).
 *
 * | kind      | append                    | owned                                                   |
 * |-----------|---------------------------|---------------------------------------------------------|
 * | lore      | cards                     | —                                                       |
 * | case      | cast, clues, redHerrings, | title, logline, playerCharacter, culprit, motive,       |
 * |           | art (art requests)        | means, opportunity, whoIsWhere                          |
 * | board     | rooms                     | layout                                                  |
 * | dialogue  | nodes                     | voice                                                   |
 * | art       | —                         | prompt, style, palette, asset                           |
 * | blueprint | —                         | gameType, meta, cast, places, objects, dialogue, logic, |
 * |           |                           | art, mystery, explore (the game's top-level keys)       |
 * | tuning    | —                         | difficulty, hints, params                               |
 * | report    | —                         | verdict, summary, issues, suspicions                    |
 *
 * `locked` is not a field: `{op:"set", field:"locked", value:boolean}` is the lock op (see `LOCK_FIELD`).
 */
export const MERGE_RULES: Record<SlotKind, Record<string, MergeRule>> = {
  lore: { cards: "append" },
  case: {
    cast: "append",
    clues: "append",
    redHerrings: "append",
    art: "append",
    title: "owned",
    logline: "owned",
    playerCharacter: "owned",
    culprit: "owned",
    motive: "owned",
    means: "owned",
    opportunity: "owned",
    whoIsWhere: "owned",
  },
  board: { rooms: "append", layout: "owned" },
  dialogue: { nodes: "append", voice: "owned" },
  art: { prompt: "owned", style: "owned", palette: "owned", asset: "owned" },
  blueprint: {
    gameType: "owned",
    meta: "owned",
    cast: "owned",
    places: "owned",
    objects: "owned",
    dialogue: "owned",
    logic: "owned",
    art: "owned",
    mystery: "owned",
    explore: "owned",
  },
  tuning: { difficulty: "owned", hints: "owned", params: "owned" },
  report: { verdict: "owned", summary: "owned", issues: "owned", suspicions: "owned" },
};

/**
 * The lock op's field. `{op:"set", field:"locked", value:false}` unlocks a locked slot (and `true` locks
 * one); only orders of origin `"engine"` may send it. A locked slot rejects every patch that doesn't
 * unlock it. Unlocking is part of a content patch, so it bumps the version like any other write.
 */
export const LOCK_FIELD = "locked";

/** Slot kinds whose writes don't bump `Workbench.version` (decision 3). */
const NON_CONTENT: ReadonlySet<SlotKind> = new Set<SlotKind>(["report"]);

/** Why a patch was rejected; `field` names the offending field when there is one. @public */
export interface PatchConflict {
  reason: string;
  field?: string;
}

/** A part of an accepted patch that had no effect: a duplicate append or a remove of a missing id. @public */
export interface IgnoredItem {
  field: string;
  id: string;
  reason: "duplicate" | "missing";
}

export type ApplyResult =
  | { ok: true; wb: Workbench; ignored: IgnoredItem[] }
  | { ok: false; conflict: PatchConflict };

const fail = (reason: string, field?: string): ApplyResult => ({
  ok: false,
  conflict: field === undefined ? { reason } : { reason, field },
});

function itemId(item: unknown): string | undefined {
  const id = (item as { id?: unknown } | null)?.id;
  return typeof id === "string" ? id : undefined;
}

/** The list in `value[field]` (absent → empty); `null` when the field holds something else. */
function listOf(value: Record<string, unknown>, field: string): unknown[] | null {
  const cur = value[field];
  if (cur === undefined) return [];
  return Array.isArray(cur) ? cur : null;
}

/**
 * Applies `patch` from `order` atomically: either every op applies or nothing does. The patch must
 * target the order's write slot. An owned `set` conflicts when that field's last write is newer than
 * `order.readVersions[slot]` (absent → 0), so the engine records the write slot's version in
 * `readVersions` too. An accepted content patch bumps `version` exactly once (a `report` patch doesn't)
 * and stamps the slot's `version`, the touched fields' `fieldVersions` and `by`; every accepted patch
 * counts in `appliedWrites`. Canon claims are not applied here.
 */
export function applyPatch(wb: Workbench, order: OrderRecord, patch: Patch): ApplyResult {
  const slot = patch.slot;
  if (order.slot === null) return fail(`order ${order.id} writes no slot, patch targets ${slot}`);
  if (slot !== order.slot) {
    return fail(`patch targets slot ${slot}, order ${order.id} writes ${order.slot}`);
  }
  if (patch.ops.length === 0) return fail("empty patch");
  const kind = slotKind(slot);
  const rules = MERGE_RULES[kind];
  if (!rules) return fail(`unknown slot kind ${kind}`);

  const cur = wb.slots[slot];
  let locked = cur?.locked === true;
  const lockOps = patch.ops.filter((op) => op.field === LOCK_FIELD);
  for (const op of lockOps) {
    if (order.origin !== "engine") {
      return fail(`only the engine may lock or unlock ${slot}`, LOCK_FIELD);
    }
    if (op.op !== "set" || typeof op.value !== "boolean") {
      return fail(`the lock op is set ${LOCK_FIELD} to a boolean`, LOCK_FIELD);
    }
  }
  if (locked && !lockOps.some((op) => op.op === "set" && op.value === false)) {
    return fail(`slot ${slot} is locked`, LOCK_FIELD);
  }

  const readVersion = order.readVersions?.[slot] ?? 0;
  const value: Record<string, unknown> = { ...(cur?.value ?? {}) };
  const touched = new Set<string>();
  const ignored: IgnoredItem[] = [];

  for (const op of patch.ops) {
    const field = op.field;
    if (field === LOCK_FIELD) {
      if (op.op === "set") locked = op.value === true;
      continue;
    }
    const rule = Object.hasOwn(rules, field) ? rules[field] : undefined;
    if (rule === undefined) return fail(`unknown field ${field} for ${kind}`, field);

    if (rule === "owned") {
      if (op.op !== "set") return fail(`field ${field} is owned: use set, not ${op.op}`, field);
      const written = cur?.fieldVersions[field] ?? 0;
      if (written > readVersion) {
        return fail(
          `field ${field} of ${slot} was written at v${written} after this order read v${readVersion}`,
          field,
        );
      }
      value[field] = op.value;
      touched.add(field);
      continue;
    }

    // append-only list
    if (op.op === "set") {
      return fail(`field ${field} is append-only: use append or remove, not set`, field);
    }
    const list = listOf(value, field);
    if (list === null) return fail(`field ${field} of ${slot} is not a list`, field);
    if (op.op === "append") {
      const ids = new Set<string>();
      for (const item of list) {
        const id = itemId(item);
        if (id !== undefined) ids.add(id);
      }
      const next = [...list];
      for (const item of op.items) {
        const id = itemId(item);
        if (id === undefined)
          return fail(`append to ${field}: every item needs a string id`, field);
        if (ids.has(id)) {
          ignored.push({ field, id, reason: "duplicate" });
          continue;
        }
        ids.add(id);
        next.push(item);
      }
      value[field] = next;
    } else {
      const drop = new Set(op.ids);
      const present = new Set<string>();
      const next = list.filter((item) => {
        const id = itemId(item);
        if (id === undefined || !drop.has(id)) return true;
        present.add(id);
        return false;
      });
      for (const id of op.ids) {
        if (!present.has(id)) ignored.push({ field, id, reason: "missing" });
      }
      value[field] = next;
    }
    touched.add(field);
  }

  const version = NON_CONTENT.has(kind) ? wb.version : wb.version + 1;
  const fieldVersions = { ...(cur?.fieldVersions ?? {}) };
  for (const f of touched) fieldVersions[f] = version;
  const next: SlotEntry = { value, version, fieldVersions, by: order.id };
  if (locked) next.locked = true;
  return {
    ok: true,
    wb: {
      ...wb,
      version,
      appliedWrites: wb.appliedWrites + 1,
      slots: { ...wb.slots, [slot]: next },
    },
    ignored,
  };
}

function readVersion(o: OrderRecord, slot: Slot): number {
  return o.readVersions?.[slot] ?? 0;
}

function slotVersion(wb: Workbench, slot: Slot): number {
  return wb.slots[slot]?.version ?? 0;
}

/**
 * Live (non-terminal) orders that already read `changed` (they have `readVersions`) at an older version
 * than the slot has now, by `createdSeq` then id. Queued orders haven't read anything yet, so they never
 * count.
 */
export function staleDependents(wb: Workbench, changed: Slot): OrderId[] {
  const now = slotVersion(wb, changed);
  return Object.values(wb.orders)
    .filter(
      (o) =>
        !isTerminal(o.state) &&
        o.readVersions !== undefined &&
        o.reads.includes(changed) &&
        readVersion(o, changed) < now,
    )
    .sort((a, b) => a.createdSeq - b.createdSeq || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((o) => o.id);
}

/** Whether any slot `o` reads changed since its run started (a missing read version counts as 0). */
export function isStaleAtCompletion(wb: Workbench, o: OrderRecord): boolean {
  return o.reads.some((s) => slotVersion(wb, s) > readVersion(o, s));
}

/** What a run of `o` sees: the version, the values of its read slots and its own slot (those that exist), its refs. */
export function sliceFor(wb: Workbench, o: OrderRecord): WorkbenchSlice {
  const slots: WorkbenchSlice["slots"] = {};
  const wanted = o.slot === null ? o.reads : [...o.reads, o.slot];
  for (const s of wanted) {
    const e = wb.slots[s];
    if (e) slots[s] = e.value;
  }
  return { version: wb.version, slots, refs: [...(o.spec.refs ?? [])] };
}

/**
 * A fresh workbench for a new build: version 0, the prompt with no answers, nothing else. The studio records
 * (`files`, `questions`, `brief`, …) and `leases.held` start absent: the first action that needs one creates it.
 */
export function emptyWorkbench(buildId: string, prompt: string, config: BurrowConfig): Workbench {
  return {
    buildId,
    version: 0,
    seq: 0,
    status: "running",
    request: { prompt, answers: [] },
    config,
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
  };
}
