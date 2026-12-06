/* A bounded line diff for the Peek panel's file view (studio builds: what a bot's write changed). Pure and
   deterministic: the same two texts always give the same rows. Text only; the content is untrusted bot output and
   is never interpreted here.

   Algorithm: strip the common head and tail, then Myers' O(ND) shortest edit script on what is left. The edit
   distance is capped (MAX_EDIT): past it the middle is shown as "all removed, then all added", which is still a
   correct diff, only not a minimal one, and memory stays O(MAX_EDIT^2). Inputs over MAX_DIFF_LINES lines or
   MAX_DIFF_BYTES bytes (either side) are not compared at all. CRLF and LF compare equal; one final newline is
   ignored. Context is 3 lines; longer unchanged runs collapse into a gap row. */

export const MAX_DIFF_LINES = 5000;
export const MAX_DIFF_BYTES = 512 * 1024;
/** The most rows a view renders; the rest is counted in `omitted`. */
export const MAX_DIFF_ROWS = 2000;
const DIFF_CONTEXT = 3;
/** The most edits (insertions + deletions) Myers searches for before giving up on minimality. */
const MAX_EDIT = 1200;

export type FileDiffRow =
  | { kind: "ctx"; text: string; oldNo: number; newNo: number }
  | { kind: "add"; text: string; newNo: number }
  | { kind: "del"; text: string; oldNo: number }
  /** `hidden` unchanged lines are collapsed here. */
  | { kind: "gap"; hidden: number };

export type FileDiff =
  | { kind: "unchanged" }
  | { kind: "too-large" }
  | {
      kind: "diff";
      rows: readonly FileDiffRow[];
      added: number;
      removed: number;
      /** The write created the file: every line is an addition. */
      created: boolean;
      /** Changed or context lines cut by MAX_DIFF_ROWS (0 when everything fits). */
      omitted: number;
    };

/** A project file as the provider hands it over (Phase U maps `readProjectFile` onto this). */
export type FileContent =
  | { kind: "text"; text: string }
  | { kind: "binary"; bytes: number; mime?: string };

/** What the panel shows for one file change. */
export type FileChange =
  | FileDiff
  /** Same lines; only how the text is stored differs (CRLF vs LF, or the final newline). */
  | { kind: "unchanged-whitespace"; only: "line-endings" | "final-newline" }
  /** The earlier version could not be had: the new text is shown whole, with no +/- marks. */
  | { kind: "no-earlier"; rows: readonly FileDiffRow[]; omitted: number }
  | { kind: "deleted" }
  | { kind: "empty" }
  | { kind: "binary"; bytes?: number; mime?: string };

/** Lines of a text: CRLF and LF alike, and one final newline does not start another line. */
export function splitLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

/* ---------- Myers ---------- */

type Op = 0 | 1 | 2; // 0 same, 1 delete (from a), 2 insert (from b)

/** The shortest edit script from `a` to `b` as ops, or null when it needs more than MAX_EDIT edits. */
function myers(a: readonly string[], b: readonly string[]): Op[] | null {
  const n = a.length;
  const m = b.length;
  const max = Math.min(n + m, MAX_EDIT);
  const o = max + 1; // index of diagonal k = 0
  const v = new Int32Array(2 * max + 3);
  /** trace[d] is v[-d-1 .. d+1] as it was at the start of round d. */
  const trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= max && found < 0; d++) {
    trace.push(v.slice(o - d - 1, o + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (k === -d || (k !== d && (v[o + k - 1] as number) < (v[o + k + 1] as number))) {
        x = v[o + k + 1] as number;
      } else {
        x = (v[o + k - 1] as number) + 1;
      }
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[o + k] = x;
      if (x >= n && y >= m) {
        found = d;
        break;
      }
    }
  }
  if (found < 0) return null;

  const ops: Op[] = [];
  let x = n;
  let y = m;
  for (let d = found; d > 0; d--) {
    const t = trace[d] as Int32Array;
    const at = (k: number) => t[k + d + 1] as number;
    const k = x - y;
    const prevK = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
    const prevX = at(prevK);
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      ops.push(0);
      x--;
      y--;
    }
    ops.push(x === prevX ? 2 : 1);
    x = prevX;
    y = prevY;
  }
  while (x > 0 && y > 0) {
    ops.push(0);
    x--;
    y--;
  }
  return ops.reverse();
}

/** Ops for the whole files: common head and tail stripped, Myers (or the capped fallback) in the middle. */
function editScript(a: readonly string[], b: readonly string[]): Op[] {
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  ) {
    tail++;
  }
  const midA = a.slice(head, a.length - tail);
  const midB = b.slice(head, b.length - tail);
  const mid =
    myers(midA, midB) ?? ([...midA.map((): Op => 1), ...midB.map((): Op => 2)] satisfies Op[]);
  return [
    ...Array.from({ length: head }, (): Op => 0),
    ...mid,
    ...Array.from({ length: tail }, (): Op => 0),
  ];
}

/* ---------- rows ---------- */

function toRows(a: readonly string[], b: readonly string[], ops: readonly Op[]): FileDiffRow[] {
  const all: Exclude<FileDiffRow, { kind: "gap" }>[] = [];
  let i = 0;
  let j = 0;
  for (const op of ops) {
    if (op === 0) {
      all.push({ kind: "ctx", text: a[i] as string, oldNo: i + 1, newNo: j + 1 });
      i++;
      j++;
    } else if (op === 1) {
      all.push({ kind: "del", text: a[i] as string, oldNo: i + 1 });
      i++;
    } else {
      all.push({ kind: "add", text: b[j] as string, newNo: j + 1 });
      j++;
    }
  }
  // Keep every changed line and DIFF_CONTEXT unchanged lines either side of it.
  const keep = new Uint8Array(all.length);
  for (const [idx, row] of all.entries()) {
    if (row.kind === "ctx") continue;
    const from = Math.max(0, idx - DIFF_CONTEXT);
    const to = Math.min(all.length - 1, idx + DIFF_CONTEXT);
    for (let p = from; p <= to; p++) keep[p] = 1;
  }
  const rows: FileDiffRow[] = [];
  for (let p = 0; p < all.length; ) {
    if (keep[p]) {
      rows.push(all[p] as FileDiffRow);
      p++;
      continue;
    }
    let q = p;
    while (q < all.length && !keep[q]) q++;
    // A gap row costs a line of its own: it only earns its place over two or more hidden lines.
    if (q - p >= 2) rows.push({ kind: "gap", hidden: q - p });
    else rows.push(all[p] as FileDiffRow);
    p = q;
  }
  return rows;
}

/** The first MAX_DIFF_ROWS rows, and how many text lines (not gap rows) were cut. */
function capRows(rows: FileDiffRow[]): { rows: FileDiffRow[]; omitted: number } {
  if (rows.length <= MAX_DIFF_ROWS) return { rows, omitted: 0 };
  const cut = rows.slice(MAX_DIFF_ROWS);
  return {
    rows: rows.slice(0, MAX_DIFF_ROWS),
    omitted: cut.filter((r) => r.kind !== "gap").length,
  };
}

const encoder = new TextEncoder();
const tooBig = (text: string) =>
  text.length > MAX_DIFF_BYTES || encoder.encode(text).length > MAX_DIFF_BYTES;

/** Compare two texts. `before` is null when there is no earlier version (a new file). */
export function diffFileTexts(before: string | null, after: string): FileDiff {
  if ((before !== null && tooBig(before)) || tooBig(after)) return { kind: "too-large" };
  const b = splitLines(after);
  const a = before === null ? [] : splitLines(before);
  if (a.length > MAX_DIFF_LINES || b.length > MAX_DIFF_LINES) return { kind: "too-large" };
  const ops = editScript(a, b);
  const added = ops.filter((o) => o === 2).length;
  const removed = ops.filter((o) => o === 1).length;
  if (before !== null && added === 0 && removed === 0) return { kind: "unchanged" };
  const { rows, omitted } = capRows(toRows(a, b, ops));
  return { kind: "diff", rows, added, removed, created: before === null, omitted };
}

const hasNul = (text: string) => text.includes("\u0000");

/**
 * What the panel shows for a file change: `before` is the earlier version (null: none, a new file), `after` is the
 * new version or "deleted". Deleted and binary files get a plain note; nothing is compared.
 */
export function compareFiles(
  before: FileContent | null,
  after: FileContent | "deleted",
): FileChange {
  if (after === "deleted") return { kind: "deleted" };
  const binary = (c: FileContent | null): c is FileContent =>
    c !== null && (c.kind === "binary" || hasNul(c.text));
  const side = binary(after) ? after : binary(before) ? before : null;
  if (side) {
    return side.kind === "binary"
      ? { kind: "binary", bytes: side.bytes, ...(side.mime ? { mime: side.mime } : {}) }
      : { kind: "binary" };
  }
  // Neither side is binary, so both are text (or absent).
  const afterText = (after as { text: string }).text;
  if (before === null && afterText === "") return { kind: "empty" };
  const beforeText = before === null ? null : (before as { text: string }).text;
  const diff = diffFileTexts(beforeText, afterText);
  if (diff.kind === "unchanged" && beforeText !== null && beforeText !== afterText) {
    const lf = (t: string) => t.replace(/\r\n/g, "\n");
    const only = lf(beforeText) === lf(afterText) ? "line-endings" : "final-newline";
    return { kind: "unchanged-whitespace", only };
  }
  return diff;
}

/**
 * The new text as plain lines, for a write whose earlier version is not available: nothing to compare, so no
 * added or removed marks. Binary, empty and oversized files get the same notes as in `compareFiles`.
 */
export function plainFile(after: FileContent): FileChange {
  if (after.kind === "binary" || hasNul(after.text)) {
    return after.kind === "binary"
      ? { kind: "binary", bytes: after.bytes, ...(after.mime ? { mime: after.mime } : {}) }
      : { kind: "binary" };
  }
  if (after.text === "") return { kind: "empty" };
  if (tooBig(after.text)) return { kind: "too-large" };
  const lines = splitLines(after.text);
  if (lines.length > MAX_DIFF_LINES) return { kind: "too-large" };
  const rows = lines.map(
    (text, i): FileDiffRow => ({ kind: "ctx", text, oldNo: i + 1, newNo: i + 1 }),
  );
  const capped = capRows(rows);
  return { kind: "no-earlier", rows: capped.rows, omitted: capped.omitted };
}
