import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type BotRunOutcome, createFileMemo, memoKey } from "../../src/burrow";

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
