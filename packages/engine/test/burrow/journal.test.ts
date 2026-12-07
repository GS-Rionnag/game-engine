import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type BurrowAction,
  decode,
  encode,
  JournalCorrupt,
  type JournalHandle,
  type JournalRecord,
  JournalWriter,
  needsSync,
  readJournal,
} from "../../src/burrow";
import { makeBot, makeConfig, makeOrder } from "./helpers";

const actions: BurrowAction[] = [
  { t: "build.start", buildId: "b-1", prompt: "a game\nwith a newline", config: makeConfig() },
  {
    t: "answers",
    round: 1,
    answers: [{ questionId: "q1", answer: { kind: "text", value: "yes" } }],
  },
  { t: "customer.message", text: 'quote " and unicode ✓   line sep' },
  {
    t: "director.turn",
    turn: {
      assessment: { satisfied: false, progressing: true, looping: false, note: "ok" },
      say: "hello",
    },
    rejections: [{ path: "orders[2]", reason: "bad slot" }],
    forced: false,
  },
  { t: "director.failed", reason: "timeout" },
  { t: "bot.spawn", bot: makeBot() },
  { t: "bot.retire", botId: "archivist-1", reason: "done" },
  { t: "order.create", order: makeOrder() },
  { t: "order.admit", orderId: "o-1" },
  { t: "order.start", orderId: "o-1", attempt: 1, readVersions: { lore: 0 } },
  { t: "order.wait", orderId: "o-1", reason: "quota" },
  { t: "order.complete", orderId: "o-1", noop: "nothing to change", costUsd: 0.12, memoKey: "k" },
  { t: "order.end", orderId: "o-1", to: "failed", reason: "boom" },
  { t: "order.retry", orderId: "o-1", kind: "overloaded", delayMs: 500 },
  { t: "order.requeue", orderId: "o-1" },
  { t: "gate.result", gate: "canon", atVersion: 2, passed: true, detail: { n: 1 } },
  {
    t: "message",
    msg: { from: "customer", to: "archivist-1", kind: "say", text: "hi", orderId: "o-1" },
  },
  { t: "crew.pause", reason: "quota", resumesAt: 1234 },
  { t: "crew.resume" },
  { t: "build.finish", title: "T", pitch: "P" },
  { t: "build.fail", reason: "cap" },
];

const ephemeral: JournalRecord = {
  seq: 1,
  at: 5,
  ephemeral: {
    type: "order.progress",
    orderId: "o-1",
    fieldPath: "lore.text",
    textDelta: "line one\nline two",
  },
};

/** Records with consecutive seqs starting at `from`. */
function seqRecords(n: number, from = 1): JournalRecord[] {
  return Array.from({ length: n }, (_, i) => ({
    seq: from + i,
    at: 100 + i,
    a: { t: "customer.message", text: `m${i}` } as const,
  }));
}

const jsonl = (rs: JournalRecord[]) => rs.map((r) => `${encode(r)}\n`).join("");

describe("journal codec", () => {
  it.each(actions.map((a) => [a.t, a] as const))("round-trips %s", (_t, a) => {
    const rec: JournalRecord = { seq: 7, at: 99, a };
    const line = encode(rec);
    expect(line).not.toContain("\n");
    expect(line).not.toContain("\r");
    expect(decode(`${line}\n`)).toEqual({ records: [rec], tornTail: false });
  });

  it("round-trips an ephemeral record", () => {
    const line = encode(ephemeral);
    expect(line).not.toContain("\n");
    expect(decode(`${line}\n`)).toEqual({ records: [ephemeral], tornTail: false });
  });

  it("decodes empty text to no records", () => {
    expect(decode("")).toEqual({ records: [], tornTail: false });
  });

  it("accepts a complete last line without a trailing newline", () => {
    const rs = seqRecords(2);
    expect(decode(jsonl(rs).trimEnd())).toEqual({ records: rs, tornTail: false });
  });

  it("drops a partial last line with tornTail", () => {
    const rs = seqRecords(3);
    const text = jsonl(rs.slice(0, 2)) + encode(rs[2] as JournalRecord).slice(0, 15);
    expect(decode(text)).toEqual({ records: rs.slice(0, 2), tornTail: true });
  });

  it("drops a corrupt last line that ends in a newline", () => {
    const rs = seqRecords(2);
    expect(decode(`${jsonl(rs)}{"seq":3,garbage\n`)).toEqual({ records: rs, tornTail: true });
  });

  it("drops a last line that parses but is not a record", () => {
    const rs = seqRecords(1);
    expect(decode(`${jsonl(rs)}{"seq":2}\n`)).toEqual({ records: rs, tornTail: true });
  });

  it("throws JournalCorrupt with the line number for a corrupt middle line", () => {
    const rs = seqRecords(3);
    const text = `${encode(rs[0] as JournalRecord)}\n{oops\n${jsonl(rs.slice(1))}`;
    const err = (() => {
      try {
        decode(text);
      } catch (e) {
        return e;
      }
    })();
    expect(err).toBeInstanceOf(JournalCorrupt);
    expect((err as JournalCorrupt).line).toBe(2);
    expect((err as JournalCorrupt).message).toContain("line 2");
  });

  it("throws on a blank line in the middle", () => {
    const rs = seqRecords(2);
    const text = `${encode(rs[0] as JournalRecord)}\n\n${encode(rs[1] as JournalRecord)}\n`;
    expect(() => decode(text)).toThrow(JournalCorrupt);
  });

  it("throws on a seq gap, naming the line", () => {
    const text = jsonl([...seqRecords(2), ...seqRecords(1, 4)]);
    expect(() => decode(text)).toThrow(JournalCorrupt);
    expect(() => decode(text)).toThrow(/line 3/);
  });

  it("throws on a duplicate seq", () => {
    const rs = seqRecords(2);
    expect(() => decode(jsonl([rs[0] as JournalRecord, rs[0] as JournalRecord]))).toThrow(
      /line 2.*duplicate/,
    );
  });

  it("checks seq across action and ephemeral records alike", () => {
    const text = jsonl([ephemeral, { seq: 2, at: 6, a: { t: "crew.resume" } }]);
    expect(decode(text).records).toHaveLength(2);
  });
});

describe("needsSync", () => {
  const at = 0;
  const rec = (a: BurrowAction): JournalRecord => ({ seq: 1, at, a });
  const synced: BurrowAction["t"][] = [
    "order.admit",
    // Write-ahead before a CLI is spawned (Z-fix4): the run's share must survive a crash.
    "order.start",
    "order.complete",
    "order.end",
    "order.requeue",
    "director.turn",
    "director.start",
    "build.start",
    "build.finish",
    "build.fail",
  ];

  it.each(actions.map((a) => [a.t, a] as const))("%s", (t, a) => {
    expect(needsSync(rec(a))).toBe(synced.includes(t));
  });

  it("is false for ephemeral records", () => {
    expect(needsSync(ephemeral)).toBe(false);
  });
});

describe("JournalWriter", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ce-journal-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  /** A spying `openHandle` that wraps the real file handle. */
  function spy() {
    const calls = { sync: 0, append: 0, close: 0 };
    const openHandle = async (path: string): Promise<JournalHandle> => {
      const { open } = await import("node:fs/promises");
      const fh = await open(path, "a");
      return {
        appendFile: (d) => {
          calls.append++;
          return fh.appendFile(d);
        },
        sync: () => {
          calls.sync++;
          return fh.sync();
        },
        close: () => {
          calls.close++;
          return fh.close();
        },
      };
    };
    return { calls, openHandle };
  }

  it("creates directories and writes one line per record", async () => {
    const path = join(dir, "nested", "deeper", "journal.jsonl");
    const w = await JournalWriter.open(path);
    const rs = seqRecords(3);
    for (const r of rs) await w.append(r);
    await w.close();
    expect(await readFile(path, "utf8")).toBe(jsonl(rs));
    expect(await readJournal(path)).toEqual({ records: rs, tornTail: false });
  });

  it("syncs only when asked", async () => {
    const { calls, openHandle } = spy();
    const w = await JournalWriter.open(join(dir, "j.jsonl"), { openHandle });
    const [a, b, c] = seqRecords(3);
    await w.append(a as JournalRecord);
    expect(calls.sync).toBe(0);
    await w.append(b as JournalRecord, { sync: true });
    expect(calls.sync).toBe(1);
    await w.append(c as JournalRecord, { sync: false });
    expect(calls.sync).toBe(1);
    expect(calls.append).toBe(3);
    await w.close();
    expect(calls.close).toBe(1);
  });

  it("keeps order across concurrent appends", async () => {
    const path = join(dir, "j.jsonl");
    const w = await JournalWriter.open(path);
    const rs = seqRecords(50);
    await Promise.all(rs.map((r, i) => w.append(r, { sync: i % 7 === 0 })));
    await w.close();
    expect((await readJournal(path)).records).toEqual(rs);
  });

  it("a failed append does not block later ones", async () => {
    const path = join(dir, "j.jsonl");
    let fail = true;
    const w = await JournalWriter.open(path, {
      openHandle: async (p) => {
        const { open } = await import("node:fs/promises");
        const fh = await open(p, "a");
        return {
          appendFile: (d) => {
            if (fail) {
              fail = false;
              return Promise.reject(new Error("disk full"));
            }
            return fh.appendFile(d);
          },
          sync: () => fh.sync(),
          close: () => fh.close(),
        };
      },
    });
    const [a, b] = seqRecords(2);
    const first = w.append(a as JournalRecord);
    const second = w.append(b as JournalRecord);
    await expect(first).rejects.toThrow("disk full");
    await second;
    await w.close();
    expect((await readFile(path, "utf8")).trim().split("\n")).toHaveLength(1);
  });

  it("rejects appends after close and closes idempotently", async () => {
    const w = await JournalWriter.open(join(dir, "j.jsonl"));
    await w.close();
    await w.close();
    await expect(w.append(seqRecords(1)[0] as JournalRecord)).rejects.toThrow(/closed/);
  });

  it("open() truncates a partial last line, then appends", async () => {
    const path = join(dir, "j.jsonl");
    const rs = seqRecords(3);
    await writeFile(path, jsonl(rs.slice(0, 2)) + encode(rs[2] as JournalRecord).slice(0, 20));
    expect((await readJournal(path)).tornTail).toBe(true);

    const w = await JournalWriter.open(path);
    await w.append(rs[2] as JournalRecord);
    await w.close();
    expect(await readFile(path, "utf8")).toBe(jsonl(rs));
    expect(await readJournal(path)).toEqual({ records: rs, tornTail: false });
  });

  it("open() truncates a corrupt newline-terminated last line, with multibyte text before it", async () => {
    const path = join(dir, "j.jsonl");
    const first: JournalRecord = {
      seq: 1,
      at: 1,
      a: { t: "customer.message", text: "héllo ✓ 日本語" },
    };
    await writeFile(path, `${encode(first)}\n{"seq":2,bad\n`);
    const w = await JournalWriter.open(path);
    const next: JournalRecord = { seq: 2, at: 2, a: { t: "crew.resume" } };
    await w.append(next);
    await w.close();
    expect(await readJournal(path)).toEqual({ records: [first, next], tornTail: false });
  });

  it("open() keeps a complete last line that lacks its newline", async () => {
    const path = join(dir, "j.jsonl");
    const rs = seqRecords(2);
    await writeFile(path, jsonl(rs).trimEnd());
    const w = await JournalWriter.open(path);
    await w.append(seqRecords(1, 3)[0] as JournalRecord);
    await w.close();
    expect((await readJournal(path)).records.map((r) => r.seq)).toEqual([1, 2, 3]);
  });

  it("open() drops a journal that is only a torn line", async () => {
    const path = join(dir, "j.jsonl");
    await writeFile(path, '{"seq":1,"at"');
    const w = await JournalWriter.open(path);
    await w.close();
    expect(await readFile(path, "utf8")).toBe("");
  });

  it("open() refuses a corrupt journal", async () => {
    const path = join(dir, "j.jsonl");
    await writeFile(path, `{bad\n${jsonl(seqRecords(1))}`);
    await expect(JournalWriter.open(path)).rejects.toThrow(JournalCorrupt);
  });

  it("readJournal treats a missing file as empty", async () => {
    expect(await readJournal(join(dir, "nope.jsonl"))).toEqual({ records: [], tornTail: false });
  });
});
