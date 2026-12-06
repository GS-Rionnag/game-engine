/* The Peek panel's patch diff (Burrow spec section 6, "Peek panel"): a Tinker's Patch turned into rows a person can
   read: what was added, what was removed, what changed, each under its path. Pure: no React, no DOM, no engine
   import (the renderer may not import the engine, so the engine's `FieldOp` / `Patch` shapes are restated
   structurally here and any engine `Patch` satisfies `PatchLike`). `before` is the slot's value when the order read
   it; without it every `set` reads as an addition and a `remove` as a removal of an unseen item. */

/** Structural copy of the engine's `FieldOp`. */
type FieldOpLike =
  | { op: "set"; field: string; value: unknown }
  | { op: "append"; field: string; items: { id: string }[] }
  | { op: "remove"; field: string; ids: string[] };

/** Structural copy of the engine's `Patch` (the claims are not shown here). */
export interface PatchLike {
  slot: string;
  ops: readonly FieldOpLike[];
}

export type DiffKind = "added" | "removed" | "changed";

export interface DiffRow {
  kind: DiffKind;
  /** `layout`, `layout.rooms`, `rooms[kitchen]`. */
  path: string;
  /** The old value, readable. Absent for an addition (and for a removal of an item the diff never saw). */
  before?: string;
  /** The new value, readable. Absent for a removal. */
  after?: string;
}

export interface PatchDiff {
  slot: string;
  rows: DiffRow[];
  counts: Record<DiffKind, number>;
  /** Ops that changed nothing: a `set` to the value already there, a duplicate append, a remove of a missing id. */
  unchanged: number;
}

const VALUE_MAX = 140;
/** How far a `set` of an object is opened into one row per key. */
const MAX_DEPTH = 3;
/** Keys that name an item better than its JSON does, in order of preference. */
const LABEL_KEYS = ["name", "title", "label", "text", "summary", "id"] as const;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function clip(text: string, max = VALUE_MAX): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1).trimEnd()}…`;
}

/** A value as one short line: strings as they are, lists and objects by what they hold. */
export function describeValue(value: unknown, max = VALUE_MAX): string {
  if (value === null) return "none";
  if (value === undefined) return "unset";
  if (typeof value === "string") return value === "" ? "(empty)" : clip(value, max);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return "(empty list)";
    if (value.every((v) => typeof v === "string" || typeof v === "number"))
      return clip(value.join(", "), max);
    return `${value.length} ${value.length === 1 ? "item" : "items"}`;
  }
  if (isRecord(value)) {
    for (const key of LABEL_KEYS) {
      const label = value[key];
      if (typeof label === "string" && label.trim()) return clip(label, max);
    }
    return clip(JSON.stringify(value), max);
  }
  return clip(String(value), max);
}

/** Structural equality for JSON-ish values (key order does not matter). */
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((v, i) => same(v, b[i]));
  if (isRecord(a) && isRecord(b)) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of keys) if (!same(a[k], b[k])) return false;
    return true;
  }
  return false;
}

const idOf = (item: unknown): string | undefined =>
  isRecord(item) && typeof item.id === "string" ? item.id : undefined;

/** Rows for one `set`: nested objects open into a row per changed key, anything else is one row. */
function setRows(path: string, before: unknown, after: unknown, depth: number, out: DiffRow[]) {
  if (same(before, after)) return;
  if (depth < MAX_DEPTH && isRecord(before) && isRecord(after)) {
    const keys = [...new Set([...Object.keys(after), ...Object.keys(before)])];
    for (const key of keys) {
      const sub = `${path}.${key}`;
      if (!(key in before))
        out.push({ kind: "added", path: sub, after: describeValue(after[key]) });
      else if (!(key in after))
        out.push({ kind: "removed", path: sub, before: describeValue(before[key]) });
      else setRows(sub, before[key], after[key], depth + 1, out);
    }
    return;
  }
  out.push({
    kind: "changed",
    path,
    before: describeValue(before),
    after: describeValue(after),
  });
}

/**
 * Turns a patch into rows, in the order the ops ran.
 * - `set` -> added (the field was empty or unseen), changed (a different value), or nothing (the same value);
 *   an object that replaces an object opens into one row per key that differs.
 * - `append` -> one added row per item (`rooms[kitchen]`); an id already in the list is skipped (the engine dedupes).
 * - `remove` -> one removed row per id; an id that is not in a list the diff can see is skipped.
 */
export function diffPatch(patch: PatchLike, before?: Readonly<Record<string, unknown>>): PatchDiff {
  const rows: DiffRow[] = [];
  let unchanged = 0;
  for (const op of patch.ops) {
    const old = before?.[op.field];
    const start = rows.length;
    if (op.op === "set") {
      if (before !== undefined && op.field in before) setRows(op.field, old, op.value, 0, rows);
      else rows.push({ kind: "added", path: op.field, after: describeValue(op.value) });
      if (rows.length === start) unchanged += 1;
    } else if (op.op === "append") {
      const have = Array.isArray(old) ? old : undefined;
      for (const item of op.items) {
        if (have?.some((h) => idOf(h) === item.id)) {
          unchanged += 1;
          continue;
        }
        rows.push({ kind: "added", path: `${op.field}[${item.id}]`, after: describeValue(item) });
      }
    } else {
      const have = Array.isArray(old) ? old : undefined;
      for (const id of op.ids) {
        const was = have?.find((h) => idOf(h) === id);
        if (have && was === undefined) {
          unchanged += 1;
          continue;
        }
        rows.push({
          kind: "removed",
          path: `${op.field}[${id}]`,
          ...(was === undefined ? null : { before: describeValue(was) }),
        });
      }
    }
  }
  const counts: Record<DiffKind, number> = { added: 0, removed: 0, changed: 0 };
  for (const r of rows) counts[r.kind] += 1;
  return { slot: patch.slot, rows, counts, unchanged };
}

/** "2 added · 1 changed · 1 removed", or "no changes" (zero counts are left out). */
export function diffSummary(diff: PatchDiff): string {
  const parts = (["added", "changed", "removed"] as const)
    .filter((k) => diff.counts[k] > 0)
    .map((k) => `${diff.counts[k]} ${k}`);
  return parts.length > 0 ? parts.join(" · ") : "no changes";
}
