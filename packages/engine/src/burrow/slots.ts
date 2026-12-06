/**
 * Write-slot derivation, read sets and the engine-held write-lease table (WO11.B2a1). Pure: no `node:*`,
 * no timers. Spec §4.3 "Ownership = engine-held leases"; decisions 2 and 6.
 */
import { type MakerBotType, type OrderId, type OrderSpec, Slot } from "@ce/contracts";
import { slotKind } from "./constants";
import type { LeaseTable, SlotKind, Workbench } from "./types";

/**
 * The slot kinds each maker type may write. Critics write none (decision 6: findings are engine-owned).
 * Partial: a role the engine has no entry for yet is refused (`hasRole`, `writeSlotsOf`), never guessed at.
 */
export const WRITE_SLOTS: Partial<Record<MakerBotType, readonly SlotKind[] | null>> = {
  archivist: ["lore"],
  planner: ["case", "board"],
  scribe: ["dialogue"],
  artist: ["art"],
  tinker: ["blueprint"],
  tuner: ["tuning"],
  inspector: ["report"],
  critic: null,
};

/** A read-set entry: a whole slot kind (`"case"`) or every slot of a keyed kind (`"dialogue/*"`). */
export type SlotPattern = Exclude<SlotKind, "dialogue" | "art"> | "dialogue/*" | "art/*";

/**
 * What each maker type reads besides its own write slot, in summary order. Reads are leased only for
 * stale detection; they never block writers (decision 2).
 * - archivist: nothing (it reads the dataset through `refs`).
 * - planner: the lore cards.
 * - scribe: lore, case, board (its own `dialogue/<slug>` is its write slot).
 * - artist: lore, case, board and every dialogue (to depict what is said).
 * - tinker: case, board, every dialogue and art, tuning — the inputs it assembles into the blueprint.
 * - tuner: case, board, blueprint.
 * - inspector: every content slot (it audits all of it; its own write is `report`).
 * - critic: the playable result: case, board, dialogue, art, blueprint, tuning, and the Inspector's report.
 */
export const READ_SLOTS: Partial<Record<MakerBotType, readonly SlotPattern[]>> = {
  archivist: [],
  planner: ["lore"],
  scribe: ["lore", "case", "board"],
  artist: ["lore", "case", "board", "dialogue/*"],
  tinker: ["case", "board", "dialogue/*", "art/*", "tuning"],
  tuner: ["case", "board", "blueprint"],
  inspector: ["lore", "case", "board", "dialogue/*", "art/*", "blueprint", "tuning"],
  critic: ["case", "board", "dialogue/*", "art/*", "blueprint", "tuning", "report"],
};

/** A bot type the engine has no table entry for yet (roles arrive in waves). Refused, never guessed at. */
export class UnknownRoleError extends Error {
  constructor(readonly role: string) {
    super(`role not available yet: ${role}`);
    this.name = "UnknownRoleError";
  }
}

/** Whether the engine's slot tables know `type`. A type with no entry is refused ("role not available yet"). */
export const hasRole = (type: string): boolean =>
  Object.hasOwn(WRITE_SLOTS, type) && Object.hasOwn(READ_SLOTS, type);

/** The slot kinds `type` may write (`null` = none); throws `UnknownRoleError` for a role with no entry. */
export function writeSlotsOf(type: MakerBotType): readonly SlotKind[] | null {
  const kinds = Object.hasOwn(WRITE_SLOTS, type) ? WRITE_SLOTS[type] : undefined;
  if (kinds === undefined) throw new UnknownRoleError(type);
  return kinds;
}

/** The read set of `type`; throws `UnknownRoleError` for a role with no entry. */
export function readSlotsOf(type: MakerBotType): readonly SlotPattern[] {
  const reads = Object.hasOwn(READ_SLOTS, type) ? READ_SLOTS[type] : undefined;
  if (reads === undefined) throw new UnknownRoleError(type);
  return reads;
}

export type DerivedSlot = { slot: Slot | null } | { error: string };

function keyed(kind: "dialogue" | "art", id: string): Slot | null {
  const s = `${kind}/${id}`;
  return Slot.safeParse(s).success ? s : null;
}

/** The `id` of each entry of the case file's `cast` list, if the case slot has one. */
function castIds(wb: Workbench): Set<string> | null {
  const cast = wb.slots.case?.value.cast;
  if (!Array.isArray(cast)) return null;
  const ids = new Set<string>();
  for (const c of cast) {
    const id = (c as { id?: unknown } | null)?.id;
    if (typeof id === "string") ids.add(id);
  }
  return ids;
}

/**
 * The write slot of an order, derived by the engine; the Director's `spec.slot` is only a hint and must
 * agree. Fixed kinds give the kind itself (planner: the hint picks `case` or `board`, default `case`).
 * A scribe writes `dialogue/<slug>`: the slug comes from the hint, else from its one `refs` entry that
 * is in the case file's cast (all refs when there is no cast list yet). An artist writes `art/<id>`:
 * from the hint, else its one ref, else the order id. Critics write nothing.
 */
export function deriveSlot(type: MakerBotType, spec: OrderSpec, wb: Workbench): DerivedSlot {
  const kinds = writeSlotsOf(type);
  const hint = spec.slot;
  if (kinds === null) {
    return hint === undefined ? { slot: null } : { error: `${type} writes no slot, hint ${hint}` };
  }
  if (hint !== undefined && !kinds.includes(slotKind(hint))) {
    return { error: `${type} writes ${kinds.join(" or ")}, not the hinted slot ${hint}` };
  }
  const refs = spec.refs ?? [];
  if (kinds.includes("dialogue")) {
    if (hint !== undefined) return { slot: hint };
    const cast = castIds(wb);
    const candidates = cast ? refs.filter((r) => cast.has(r)) : refs;
    if (candidates.length !== 1) {
      return {
        error: `scribe needs exactly one cast slug (slot hint dialogue/<slug> or refs), got ${candidates.length}`,
      };
    }
    const slot = keyed("dialogue", candidates[0] as string);
    return slot
      ? { slot }
      : { error: `cast slug ${candidates[0]} is not a valid dialogue slot id` };
  }
  if (kinds.includes("art")) {
    if (hint !== undefined) return { slot: hint };
    const fromRef = refs.length === 1 ? keyed("art", refs[0] as string) : null;
    const slot = fromRef ?? keyed("art", spec.id);
    return slot ? { slot } : { error: `no valid art id for order ${spec.id}` };
  }
  return { slot: hint ?? (kinds[0] as Slot) };
}

/** The type's read set, resolved against the slots that exist: kinds in table order, keyed slots sorted. */
export function resolveReads(type: MakerBotType, wb: Workbench): Slot[] {
  const existing = Object.keys(wb.slots).sort();
  const out: Slot[] = [];
  for (const p of readSlotsOf(type)) {
    if (p.endsWith("/*")) {
      const prefix = p.slice(0, -1);
      for (const s of existing) if (s.startsWith(prefix)) out.push(s);
    } else if (p in wb.slots) {
      out.push(p);
    }
  }
  return out;
}

export class LeaseHeld extends Error {
  constructor(
    readonly slot: Slot,
    readonly holder: OrderId,
    readonly wanted: OrderId,
  ) {
    super(`slot ${slot} is held by order ${holder}; ${wanted} cannot write it`);
    this.name = "LeaseHeld";
  }
}

/** Whether a writer may take `slot`. A null slot (critics) is always free. */
export function canAcquire(l: LeaseTable, slot: Slot | null): boolean {
  return slot === null || l.writers[slot] === undefined;
}

/** The table with `id` holding `slot`; idempotent for the holder; throws `LeaseHeld` for another order. */
export function acquire(l: LeaseTable, slot: Slot | null, id: OrderId): LeaseTable {
  if (slot === null) return l;
  const holder = l.writers[slot];
  if (holder === id) return l;
  if (holder !== undefined) throw new LeaseHeld(slot, holder, id);
  return { writers: { ...l.writers, [slot]: id } };
}

/** The table without any slot `id` held. */
export function releaseAll(l: LeaseTable, id: OrderId): LeaseTable {
  const writers: Record<string, OrderId> = {};
  for (const [slot, holder] of Object.entries(l.writers)) if (holder !== id) writers[slot] = holder;
  return { writers };
}
