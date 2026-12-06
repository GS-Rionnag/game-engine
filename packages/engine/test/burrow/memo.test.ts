import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type BotRunOutcome, completionMemoKey, createFileMemo, memoKey } from "../../src/burrow";

const base = {
  promptFileHash: "abc",
  model: "sonnet",
  effort: "low",
  inputSlice: { a: 1, b: [1, 2] },
};

describe("memoKey", () => {
  it("is a sha256 hex digest, stable under key order at every depth", () => {
    const k = memoKey(base);
    expect(k).toMatch(/^[0-9a-f]{64}$/);
    expect(
      memoKey({
        inputSlice: { b: [1, 2], a: 1 },
        effort: "low",
        model: "sonnet",
        promptFileHash: "abc",
      }),
    ).toBe(k);
  });

  it("differs when any input differs", () => {
    const k = memoKey(base);
    expect(memoKey({ ...base, promptFileHash: "abd" })).not.toBe(k);
    expect(memoKey({ ...base, model: "opus" })).not.toBe(k);
    expect(memoKey({ ...base, effort: "high" })).not.toBe(k);
    expect(memoKey({ ...base, inputSlice: { a: 1, b: [2, 1] } })).not.toBe(k);
    expect(memoKey({ ...base, inputSlice: { a: "1", b: [1, 2] } })).not.toBe(k);
  });
});

describe("createFileMemo", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ce-memo-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("round-trips an outcome, overwrites, and misses unknown keys", async () => {
    const memo = createFileMemo(join(dir, "nested"));
    const k = memoKey(base);
    const o: BotRunOutcome = { kind: "done", noop: "nothing to do", costUsd: 0.12 };
    expect(await memo.get(k)).toBeUndefined();
    await memo.put(k, o);
    expect(await memo.get(k)).toEqual(o);
    await memo.put(k, { kind: "declined", reason: "again" });
    expect(await createFileMemo(join(dir, "nested")).get(k)).toEqual({
      kind: "declined",
      reason: "again",
    });
    expect(await readdir(join(dir, "nested"))).toEqual([`${k}.json`]); // no temp files left
  });

  it("treats a corrupt file as a miss", async () => {
    const memo = createFileMemo(dir);
    const k = memoKey(base);
    await writeFile(join(dir, `${k}.json`), '{"kind":"done","cos');
    expect(await memo.get(k)).toBeUndefined();
    await writeFile(join(dir, `${k}.json`), '"just a string"');
    expect(await memo.get(k)).toBeUndefined();
    await writeFile(join(dir, `${k}.json`), '{"kind":"exploded"}');
    expect(await memo.get(k)).toBeUndefined();
  });

  it("rejects keys that are not memo keys", async () => {
    const memo = createFileMemo(dir);
    await expect(memo.put("../escape", { kind: "declined", reason: "x" })).rejects.toThrow();
    expect(await memo.get("../escape")).toBeUndefined();
  });
});

// ── Studio (WO12.B8) ────────────────────────────────────────────────────────────────────────────

const H1 = "1".repeat(64);
const H2 = "2".repeat(64);

describe("memoKey: studio", () => {
  it("is the mystery key until a CLI version is given", () => {
    expect(memoKey({ ...base, cliVersion: undefined })).toBe(memoKey(base));
  });

  it("adds the provider and the CLI version: a new CLI is a miss", () => {
    const k = memoKey({ ...base, cliVersion: "2.1.0" });
    expect(k).not.toBe(memoKey(base));
    expect(memoKey({ ...base, cliVersion: "2.1.0" })).toBe(k);
    expect(memoKey({ ...base, cliVersion: "2.2.0" })).not.toBe(k);
  });
});

describe("createFileMemo: committed writes", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ce-memo-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const made: BotRunOutcome = {
    kind: "done",
    writes: [
      { path: "src/a.ts", hash: H1, bytes: 10 },
      { path: "src/b.ts", hash: H2, bytes: 20 },
      { path: "src/old.ts", deleted: true },
    ],
    reads: [{ kind: "file", path: "design.md", version: 3 }],
    report: { summary: "wrote a and b" },
    costUsd: 0.3,
  };

  it("stores the writes and hits only while every blob exists", async () => {
    const present = new Set([H1, H2]);
    const asked: string[] = [];
    const memo = createFileMemo(dir, {
      hasBlob: async (h) => {
        asked.push(h);
        return present.has(h);
      },
    });
    const k = memoKey({ ...base, cliVersion: "2.1.0" });
    await memo.put(k, made);
    expect(await memo.get(k)).toEqual(made);
    expect(asked.sort()).toEqual([H1, H2]); // a deletion has no blob to check

    present.delete(H2);
    expect(await memo.get(k)).toBeUndefined();
  });

  it("treats a failing blob check as a miss", async () => {
    const memo = createFileMemo(dir, {
      hasBlob: async () => {
        throw new Error("disk gone");
      },
    });
    const k = memoKey(base);
    await memo.put(k, made);
    expect(await memo.get(k)).toBeUndefined();
  });

  it("refuses a result with writes when it cannot check the blobs", async () => {
    const memo = createFileMemo(dir);
    const k = memoKey(base);
    await memo.put(k, made);
    expect(await memo.get(k)).toBeUndefined();
  });

  it("hits a result that wrote nothing without any blob check", async () => {
    const memo = createFileMemo(dir, {
      hasBlob: async () => {
        throw new Error("never asked");
      },
    });
    const k = memoKey(base);
    const noop: BotRunOutcome = { kind: "done", noop: "already done", costUsd: 0.1 };
    await memo.put(k, noop);
    expect(await memo.get(k)).toEqual(noop);
    const onlyDeletes: BotRunOutcome = {
      kind: "done",
      writes: [{ path: "src/x.ts", deleted: true }],
      costUsd: 0,
    };
    await memo.put(k, onlyDeletes);
    expect(await memo.get(k)).toEqual(onlyDeletes);
  });

  it("treats malformed writes as a miss", async () => {
    const memo = createFileMemo(dir, { hasBlob: async () => true });
    const k = memoKey(base);
    for (const writes of [
      "src/a.ts",
      [{ path: "src/a.ts", hash: "nothex", bytes: 1 }],
      [{ path: "src/a.ts", hash: H1 }],
      [{ hash: H1, bytes: 1 }],
      [null],
    ]) {
      await writeFile(join(dir, `${k}.json`), JSON.stringify({ kind: "done", costUsd: 0, writes }));
      expect(await memo.get(k)).toBeUndefined();
    }
  });
});

describe("completionMemoKey", () => {
  it("mystery keeps the first key an order got", () => {
    expect(completionMemoKey({}, "new", false)).toBe("new");
    expect(completionMemoKey({ memoKey: "first" }, "new", false)).toBeUndefined();
  });

  it("studio always records the fresh key: a stale run's key is not reused on the re-run", () => {
    expect(completionMemoKey({ memoKey: "stale-run" }, "fresh", true)).toBe("fresh");
    expect(completionMemoKey({}, "fresh", true)).toBe("fresh");
    expect(completionMemoKey({ memoKey: "stale-run" }, undefined, true)).toBeUndefined();
  });
});
