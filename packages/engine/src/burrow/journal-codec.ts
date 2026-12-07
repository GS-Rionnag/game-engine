/** Pure JSONL codec for the Burrow journal: one `JournalRecord` per line. No I/O, no Node modules. */
import type { JournalRecord } from "./types";

/** A journal that cannot be trusted: a corrupt line before the tail, or a `seq` gap or duplicate. */
export class JournalCorrupt extends Error {
  /** 1-based line number of the offending line. */
  readonly line: number;

  constructor(line: number, detail: string) {
    super(`journal corrupt at line ${line}: ${detail}`);
    this.name = "JournalCorrupt";
    this.line = line;
  }
}

/** One line (no trailing newline). `JSON.stringify` escapes every newline inside strings. */
export function encode(r: JournalRecord): string {
  return JSON.stringify(r);
}

function parseLine(line: string): JournalRecord | string {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return "not valid JSON";
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return "not a record object";
  }
  const o = value as Record<string, unknown>;
  if (typeof o.seq !== "number" || !Number.isInteger(o.seq)) return "missing integer seq";
  if (typeof o.at !== "number") return "missing numeric at";
  const hasAction = typeof o.a === "object" && o.a !== null;
  const hasEphemeral = typeof o.ephemeral === "object" && o.ephemeral !== null;
  if (hasAction === hasEphemeral) return "needs exactly one of `a` and `ephemeral`";
  return value as JournalRecord;
}

/**
 * Decodes a journal. The LAST line (the one a crash can tear) is dropped with `tornTail: true` when
 * it is partial or corrupt; a corrupt line anywhere else, or a `seq` that is not the previous one +1,
 * throws `JournalCorrupt`. Empty text gives no records. The first record's `seq` is not constrained.
 */
export function decode(text: string): { records: JournalRecord[]; tornTail: boolean } {
  if (text === "") return { records: [], tornTail: false };
  const lines = text.split("\n");
  // A well-formed journal ends with "\n", leaving one empty piece after the last line.
  if (lines[lines.length - 1] === "") lines.pop();

  const records: JournalRecord[] = [];
  let tornTail = false;
  for (let i = 0; i < lines.length; i++) {
    const parsed = parseLine(lines[i] ?? "");
    if (typeof parsed === "string") {
      if (i === lines.length - 1) {
        tornTail = true;
        break;
      }
      throw new JournalCorrupt(i + 1, parsed);
    }
    const prev = records[records.length - 1];
    if (prev && parsed.seq !== prev.seq + 1) {
      throw new JournalCorrupt(
        i + 1,
        parsed.seq <= prev.seq
          ? `duplicate or out-of-order seq ${parsed.seq} after ${prev.seq}`
          : `seq gap: ${prev.seq} then ${parsed.seq}`,
      );
    }
    records.push(parsed);
  }
  return { records, tornTail };
}

/** Whether a record must be fsynced before the caller proceeds (an order or build boundary). */
export function needsSync(r: JournalRecord): boolean {
  if (!("a" in r)) return false;
  switch (r.a.t) {
    case "order.admit":
    case "order.start":
    case "order.complete":
    case "order.end":
    case "order.requeue":
    case "director.turn":
    case "director.start":
      return true;
    default:
      return r.a.t.startsWith("build.");
  }
}
