/** Append-only journal I/O: a serialised JSONL writer that fsyncs at order boundaries, and a reader. */
import { mkdir, open, readFile, truncate } from "node:fs/promises";
import { dirname } from "node:path";
import { decode, encode } from "./journal-codec";
import type { JournalRecord } from "./types";

/** The part of a `FileHandle` the writer uses (injectable so tests can spy on `sync`). */
export interface JournalHandle {
  appendFile(data: string): Promise<void>;
  sync(): Promise<void>;
  close(): Promise<void>;
}

export interface JournalWriterDeps {
  /** Opens `path` for appending. Defaults to `fs.open(path, "a")`. */
  openHandle?(path: string): Promise<JournalHandle>;
}

function isNotFound(e: unknown): boolean {
  return typeof e === "object" && e !== null && (e as { code?: unknown }).code === "ENOENT";
}

/** Reads and decodes a journal file. A missing file is an empty journal. */
export async function readJournal(
  path: string,
): Promise<{ records: JournalRecord[]; tornTail: boolean }> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (e) {
    if (isNotFound(e)) return { records: [], tornTail: false };
    throw e;
  }
  return decode(text);
}

/**
 * Repairs a torn tail so the next append starts on its own line: drops the corrupt last line, or
 * adds the missing newline after a complete last line.
 */
async function repair(path: string): Promise<void> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (e) {
    if (isNotFound(e)) return;
    throw e;
  }
  const { tornTail } = decode(text); // also refuses to append to a corrupt journal
  if (tornTail) {
    const body = text.endsWith("\n") ? text.slice(0, -1) : text;
    const good = body.slice(0, body.lastIndexOf("\n") + 1);
    await truncate(path, Buffer.byteLength(good, "utf8"));
  } else if (text !== "" && !text.endsWith("\n")) {
    const handle = await open(path, "a");
    try {
      await handle.appendFile("\n");
      await handle.sync();
    } finally {
      await handle.close();
    }
  }
}

export class JournalWriter {
  private queue: Promise<void> = Promise.resolve();
  private closed = false;

  private constructor(private readonly handle: JournalHandle) {}

  /** Opens `path` for appending, creating its directories and repairing a torn last line first. */
  static async open(path: string, deps: JournalWriterDeps = {}): Promise<JournalWriter> {
    await mkdir(dirname(path), { recursive: true });
    await repair(path);
    const handle = await (deps.openHandle ?? ((p) => open(p, "a")))(path);
    return new JournalWriter(handle);
  }

  /** Appends one record (in call order); with `opts.sync` it resolves only after an fsync. */
  append(r: JournalRecord, opts: { sync?: boolean } = {}): Promise<void> {
    if (this.closed) return Promise.reject(new Error("journal is closed"));
    const line = `${encode(r)}\n`;
    const run = async (): Promise<void> => {
      await this.handle.appendFile(line);
      if (opts.sync) await this.handle.sync();
    };
    // A failed append must not poison the appends queued behind it.
    const result = this.queue.then(run);
    this.queue = result.catch(() => {});
    return result;
  }

  /** Waits for queued appends, then closes the file. Idempotent. */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.queue;
    await this.handle.close();
  }
}
