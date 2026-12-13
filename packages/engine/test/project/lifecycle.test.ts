/**
 * WO12.W5: the game folder layout, game ids, head.json, create/open, verify before replay, and GC (finished play dist
 * kept; never while an order runs).
 */
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BuildResult, ProjectRef, Sha256 } from "@ce/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { nodeFs } from "../../src/project/fs-deps";
import {
  newGameId,
  projectDirs,
  randomSuffix,
  readHead,
  slugTitle,
  writeHead,
} from "../../src/project/layout";
import {
  collectGarbage,
  createGame,
  distsToKeep,
  namedHashes,
  openProject,
  ProjectError,
  verifyProjectFiles,
} from "../../src/project/lifecycle";
import { makeOrder } from "../burrow/helpers";

const enc = (s: string) => new TextEncoder().encode(s);
const h = (c: string): Sha256 => c.repeat(64);
const ref: ProjectRef = { worldId: "quillbarrow", gameId: "harvest-fair-20261206-abc123" };

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "ce-games-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("layout", () => {
  it("names a game <slug ≤ 40>-<yyyymmdd>-<6 base36>", () => {
    const now = new Date("2026-12-06T23:59:00Z");
    expect(newGameId("The Clerk's Copper Jar!", now, () => "a1b2c3")).toBe(
      "the-clerk-s-copper-jar-20261206-a1b2c3",
    );
    expect(newGameId("Ça, été — Ñ", now, () => "000000")).toBe("ca-ete-n-20261206-000000");
    expect(newGameId("!!!", now, () => "zzzzzz")).toBe("game-20261206-zzzzzz");
    expect(slugTitle(`${"x".repeat(39)} yz`)).toBe("x".repeat(39));
    expect(() => newGameId("t", now, () => "ABCDEF")).toThrow(/base36/);
    for (let i = 0; i < 50; i++) expect(randomSuffix()).toMatch(/^[0-9a-z]{6}$/);
  });

  it("refuses ids that are not path segments", () => {
    expect(projectDirs(root, ref).journal).toBe(
      join(root, "quillbarrow", "harvest-fair-20261206-abc123", "journal.jsonl"),
    );
    expect(() => projectDirs(root, { ...ref, gameId: "../x" })).toThrow();
    expect(() => projectDirs(root, { ...ref, worldId: "a\\b" })).toThrow();
  });

  it("retries a busy head rename, then gives up cleanly on a persistent EBUSY", async () => {
    const { dirs } = await openProject(root, ref, "create");
    const head = { seq: 1, version: 1, files: [] };
    let renames = 0;
    const busy = (times: number) => ({
      ...nodeFs,
      rename: async (a: string, b: string) => {
        renames++;
        if (renames <= times) throw Object.assign(new Error("busy"), { code: "EBUSY" });
        return nodeFs.rename(a, b);
      },
    });
    await writeHead(dirs, head, busy(2));
    expect(renames).toBe(3);
    expect(await readHead(dirs)).toEqual(head);

    renames = 0;
    await expect(writeHead(dirs, { ...head, seq: 2 }, busy(99))).rejects.toMatchObject({
      code: "EBUSY",
    });
    expect(renames).toBe(4); // the first try and 3 retries
    expect(await readdir(dirs.tmp)).toEqual([]);
    expect(await readHead(dirs)).toEqual(head);
  });

  it("writes head.json atomically and treats a bad one as absent", async () => {
    const { dirs } = await openProject(root, ref, "create");
    expect(await readHead(dirs)).toBeNull();
    const head = {
      seq: 7,
      version: 3,
      files: [{ path: "src/main.ts", hash: h("a"), bytes: 4, version: 3, by: "engine" }],
    };
    await writeHead(dirs, head);
    expect(await readHead(dirs)).toEqual(head);
    expect(await readdir(dirs.tmp)).toEqual([]);
    await writeFile(dirs.head, '{"schema":1,"seq":-1');
    expect(await readHead(dirs)).toBeNull();
  });
});

describe("open and create", () => {
  it("creates exclusively, opens only what exists, and clears a stale tmp/", async () => {
    const created = await openProject(root, ref, "create");
    expect((await readdir(created.dirs.root)).sort()).toEqual(["blobs", "dist", "tmp"]);
    await expect(openProject(root, ref, "create")).rejects.toMatchObject({ code: "exists" });
    await expect(
      openProject(root, { ...ref, gameId: "missing-20261206-000000" }, "open"),
    ).rejects.toBeInstanceOf(ProjectError);

    await writeFile(join(created.dirs.tmp, "head-torn.json"), "{");
    const opened = await openProject(root, ref, "open");
    expect(await readdir(opened.dirs.tmp)).toEqual([]);
  });

  it("retries a clashing id", async () => {
    const ids = ["aaaaaa", "aaaaaa", "bbbbbb"];
    const now = new Date("2026-12-06T00:00:00Z");
    const rand = () => ids.shift() ?? "cccccc";
    const a = await createGame(root, "w", "Tea", now, nodeFs, rand);
    const b = await createGame(root, "w", "Tea", now, nodeFs, rand);
    expect([a.ref.gameId, b.ref.gameId]).toEqual(["tea-20261206-aaaaaa", "tea-20261206-bbbbbb"]);
  });
});

describe("verify and GC", () => {
  it("verifies live files only, naming missing and corrupt blobs", async () => {
    const { blobs, dirs } = await openProject(root, ref, "create");
    const a = await blobs.put(enc("alpha"));
    const b = await blobs.put(enc("beta"));
    const files = [
      { hash: a.hash },
      { hash: b.hash },
      { hash: h("c") },
      { hash: h("d"), deleted: true as const },
    ];
    expect(await verifyProjectFiles(files, blobs)).toEqual([h("c")]);
    await writeFile(join(dirs.blobs, b.hash.slice(0, 2), b.hash.slice(2)), "tampered");
    expect(await verifyProjectFiles(files, blobs)).toEqual([b.hash, h("c")]);
  });

  it("collects every hash a record names, at any depth", () => {
    const records = [
      { t: "order.complete", writes: [{ path: "a.ts", hash: h("a"), bytes: 1 }] },
      { t: "strings.result", capturedHash: h("b"), report: { key: h("c") } },
      { t: "note", text: "not a hash", n: 3, nothing: undefined },
    ];
    expect([...namedHashes(records)].sort()).toEqual([h("a"), h("b"), h("c")]);
  });

  const result = (mode: BuildResult["mode"], key?: string): BuildResult => ({
    mode,
    key: h("0"),
    ok: true,
    diagnostics: [],
    counts: { errors: 0, warnings: 0 },
    truncated: false,
    durationMs: 1,
    ...(key ? { dist: { key: h(key), bytes: 1 } } : {}),
  });

  it("keeps referenced dists, the newest 2 test dists and a finished game's play dist", () => {
    const history = [
      result("test", "1"),
      result("play", "2"),
      result("test", "3"),
      result("test", "4"),
      result("test", "5"),
    ];
    const wb = { status: "running" as const, build: { test: result("test", "5") } };
    expect([...distsToKeep(wb, history)].sort()).toEqual([h("4"), h("5")]);
    expect([...distsToKeep({ ...wb, status: "finished" }, history)].sort()).toEqual([
      h("2"),
      h("4"),
      h("5"),
    ]);
  });

  it("removes dead blobs and dists, never while an order runs", async () => {
    const project = await openProject(root, ref, "create");
    const keep = await project.blobs.put(enc("keep"));
    const dead = await project.blobs.put(enc("dead"));
    for (const k of ["1", "2", "3"]) await mkdir(join(project.dirs.dist, h(k)));
    const live = new Set([keep.hash]);
    const keepDists = new Set([h("2")]);

    const running = { orders: { o1: makeOrder({ id: "o1", state: "running" }) } };
    await expect(collectGarbage({ project, wb: running, live, keepDists })).rejects.toMatchObject({
      code: "orders-running",
    });
    expect(await project.blobs.has(dead.hash)).toBe(true);

    const done = { orders: { o1: makeOrder({ id: "o1", state: "completed" }) } };
    expect(await collectGarbage({ project, wb: done, live, keepDists })).toEqual({
      blobs: 1,
      dists: 2,
    });
    expect(await project.blobs.has(dead.hash)).toBe(false);
    expect(await project.blobs.has(keep.hash)).toBe(true);
    expect(await readdir(project.dirs.dist)).toEqual([h("2")]);
  });
});
