/**
 * WO12.B1a: the pure file store — the per-order overlay, read entries, read-set staleness, the commit check for
 * `order.complete`, engine writes (`files.engine`) and `projectView` (Phase N §2.2, §8).
 */
import { FILE_LIMITS, type PathGlob, type ProjectPath, type Sha256 } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import {
  applyEngineWrites,
  type CommitResult,
  checkCommit,
  discardOverlay,
  emptyOverlay,
  existingFolded,
  type FileTable,
  listTree,
  liveTotals,
  MAX_READ_ENTRIES,
  MAX_STALE_PATHS,
  MAX_WRITES,
  type Overlay,
  overlayWrites,
  projectView,
  readFile,
  recordRead,
  stage,
  staleReads,
  treeEntry,
  viewFile,
} from "../../src/burrow/files";
import type { FileRecord, FileWrite, ReadEntry } from "../../src/burrow/types";

const h = (n: number): Sha256 => n.toString(16).padStart(64, "0");

function rec(path: string, version: number, extra: Partial<FileRecord> = {}): FileRecord {
  return { path, hash: h(version), bytes: 10, version, by: "engine", ...extra };
}

function table(...records: FileRecord[]): FileTable {
  return Object.fromEntries(records.map((r) => [r.path.toLowerCase(), r]));
}

const put = (path: string, bytes = 10, hash = h(999)): FileWrite => ({ path, hash, bytes });
const del = (path: string): FileWrite => ({ path, deleted: true });

const base = table(
  rec("src/main.ts", 3),
  rec("src/player.ts", 5),
  rec("src/old.ts", 6, { deleted: true }),
  rec("design.md", 2),
  rec("src/ce/index.ts", 1),
  rec("game.json", 1),
);
const VERSION = 6;

function commit(
  writes: FileWrite[],
  opts: { reads?: ReadEntry[]; leases?: PathGlob[]; files?: FileTable; version?: number } = {},
): CommitResult {
  return checkCommit({
    files: opts.files ?? base,
    version: opts.version ?? VERSION,
    writes,
    reads: opts.reads ?? [],
    leases: opts.leases ?? ["src/**"],
    by: "order-1",
  });
}

function refusal(r: CommitResult) {
  if (r.ok) throw new Error("expected a refusal");
  return r.refusal;
}

function okOf(r: CommitResult) {
  if (!r.ok) throw new Error(`expected ok, got ${r.refusal.code}: ${r.refusal.message}`);
  return r;
}

describe("read entries", () => {
  it("records a file read once, first read wins, version 0 when missing or deleted", () => {
    let o = emptyOverlay("order-1");
    const a = readFile(base, o, "src/main.ts");
    if (!a.ok) throw new Error("refused");
    expect(a.file?.entry.version).toBe(3);
    o = a.overlay;
    const b = readFile(base, o, "src/nope.ts");
    if (!b.ok) throw new Error("refused");
    expect(b.file).toBeNull();
    o = b.overlay;
    const c = readFile(base, o, "src/old.ts");
    if (!c.ok) throw new Error("refused");
    expect(c.file).toBeNull();
    o = c.overlay;
    // Second read of a different spelling of the same file: first read wins.
    const moved = { ...base, "src/main.ts": rec("src/main.ts", 9) };
    const d = readFile(moved, o, "SRC/main.ts");
    if (!d.ok) throw new Error("refused");
    expect(d.overlay.reads).toEqual([
      { kind: "file", path: "src/main.ts", version: 3 },
      { kind: "file", path: "src/nope.ts", version: 0 },
      { kind: "file", path: "src/old.ts", version: 0 },
    ]);
  });

  it("a tree entry counts tombstones in maxVersion and live files in count", () => {
    expect(treeEntry(base, "src/**")).toEqual({
      kind: "tree",
      glob: "src/**",
      maxVersion: 6,
      count: 3,
    });
    expect(treeEntry(base, "assets/**")).toEqual({
      kind: "tree",
      glob: "assets/**",
      maxVersion: 0,
      count: 0,
    });
    expect(treeEntry(base, "design.md")).toMatchObject({ maxVersion: 2, count: 1 });
  });

  it("listTree records one tree entry per glob and lists live files, staged ones merged", () => {
    const s = stage(base, emptyOverlay("order-1"), put("src/new.ts"));
    if (!s.ok) throw new Error("refused");
    const s2 = stage(base, s.overlay, del("src/player.ts"));
    if (!s2.ok) throw new Error("refused");
    const l = listTree(base, s2.overlay, "src/**");
    if (!l.ok) throw new Error("refused");
    expect(l.files.map((f) => [f.path, f.staged])).toEqual([
      ["src/ce/index.ts", false],
      ["src/main.ts", false],
      ["src/new.ts", true],
    ]);
    // The entry is on committed files only: own staged changes are not recorded.
    expect(l.overlay.reads).toEqual([{ kind: "tree", glob: "src/**", maxVersion: 6, count: 3 }]);
    const again = listTree(base, l.overlay, "SRC/**");
    if (!again.ok) throw new Error("refused");
    expect(again.overlay.reads).toHaveLength(1);
  });

  it("listTree(null) records every project root", () => {
    const l = listTree(base, emptyOverlay("order-1"), null);
    if (!l.ok) throw new Error("refused");
    expect(l.files).toHaveLength(5);
    expect(l.overlay.reads.map((r) => (r.kind === "tree" ? r.glob : r.path))).toEqual([
      "game.json",
      "brief.md",
      "design.md",
      "lore/**",
      "src/**",
      "assets/**",
      "sounds/**",
      "dist/**",
    ]);
  });

  it("refuses a read past the read-set cap, but a repeat read still works", () => {
    let o: Overlay = emptyOverlay("order-1");
    for (let i = 0; i < MAX_READ_ENTRIES; i++) {
      const r = recordRead(o, { kind: "file", path: `src/f${i}.ts`, version: 0 });
      if (!r.ok) throw new Error(`refused at ${i}`);
      o = r.overlay;
    }
    const full = readFile(base, o, "src/main.ts");
    expect(full.ok).toBe(false);
    if (!full.ok) expect(full.refusal.code).toBe("read-set-full");
    expect(readFile(base, o, "src/f7.ts").ok).toBe(true);
  });
});

describe("the overlay", () => {
  it("an order reads its own staged file, and it is not recorded", () => {
    const s = stage(base, emptyOverlay("order-1"), put("src/main.ts", 42, h(77)));
    if (!s.ok) throw new Error("refused");
    const r = readFile(base, s.overlay, "src/main.ts");
    if (!r.ok) throw new Error("refused");
    expect(r.file).toMatchObject({ path: "src/main.ts", staged: true });
    expect(r.file?.entry).toMatchObject({ hash: h(77), bytes: 42, by: "order-1" });
    expect(r.overlay.reads).toEqual([]);
    // A staged delete reads as missing, also unrecorded.
    const d = stage(base, r.overlay, del("src/player.ts"));
    if (!d.ok) throw new Error("refused");
    const gone = readFile(base, d.overlay, "src/player.ts");
    if (!gone.ok) throw new Error("refused");
    expect(gone.file).toBeNull();
    expect(gone.overlay.reads).toEqual([]);
  });

  it("deleting a file staged but never committed just drops it; deleting nothing is refused", () => {
    const s = stage(base, emptyOverlay("order-1"), put("src/tmp.ts"));
    if (!s.ok) throw new Error("refused");
    const d = stage(base, s.overlay, del("src/tmp.ts"));
    if (!d.ok) throw new Error("refused");
    expect(overlayWrites(d.overlay)).toEqual([]);
    const missing = stage(base, d.overlay, del("src/old.ts"));
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.refusal.code).toBe("not-found");
  });

  it("overlayWrites is the commit payload, sorted, last change per path", () => {
    let o = emptyOverlay("order-1");
    for (const w of [
      put("src/z.ts", 1),
      put("src/a.ts", 1),
      put("src/z.ts", 2),
      del("src/main.ts"),
    ]) {
      const s = stage(base, o, w);
      if (!s.ok) throw new Error("refused");
      o = s.overlay;
    }
    expect(overlayWrites(o)).toEqual([put("src/a.ts", 1), del("src/main.ts"), put("src/z.ts", 2)]);
  });

  it("refuses staging past the write cap", () => {
    let o = emptyOverlay("order-1");
    for (let i = 0; i < MAX_WRITES; i++) {
      const s = stage(base, o, put(`src/f${i}.ts`));
      if (!s.ok) throw new Error(`refused at ${i}`);
      o = s.overlay;
    }
    const over = stage(base, o, put("src/one-more.ts"));
    expect(over.ok).toBe(false);
    if (!over.ok) expect(over.refusal.code).toBe("too-many-writes");
    expect(stage(base, o, put("src/f3.ts", 5)).ok).toBe(true);
  });

  it("is discarded whole: the committed table never changes and staged hashes are returned", () => {
    const before = structuredClone(base);
    const s = stage(base, emptyOverlay("order-1"), put("src/new.ts", 10, h(500)));
    if (!s.ok) throw new Error("refused");
    const s2 = stage(base, s.overlay, del("src/main.ts"));
    if (!s2.ok) throw new Error("refused");
    const r = readFile(base, s2.overlay, "src/player.ts");
    if (!r.ok) throw new Error("refused");
    const d = discardOverlay(r.overlay);
    expect(d.orphanHashes).toEqual([h(500)]);
    expect(d.overlay).toEqual(emptyOverlay("order-1"));
    expect(base).toEqual(before);
    expect(viewFile(base, d.overlay, "src/new.ts")).toBeNull();
    expect(viewFile(base, d.overlay, "src/main.ts")?.staged).toBe(false);
  });

  it("existingFolded and liveTotals see committed ∪ staged minus staged deletes", () => {
    let o = emptyOverlay("order-1");
    for (const w of [put("src/New.ts", 100), del("src/main.ts")]) {
      const s = stage(base, o, w);
      if (!s.ok) throw new Error("refused");
      o = s.overlay;
    }
    const idx = existingFolded(base, o);
    expect(idx.get("src/new.ts")).toBe("src/New.ts");
    expect(idx.has("src/main.ts")).toBe(false);
    expect(idx.has("src/old.ts")).toBe(false);
    expect(liveTotals(base)).toEqual({ files: 5, bytes: 50 });
    expect(liveTotals(base, o)).toEqual({ files: 5, bytes: 140 });
  });
});

describe("read-set staleness (§2.2)", () => {
  const cases: { name: string; reads: ReadEntry[]; files: FileTable; stale: string[] }[] = [
    {
      name: "unchanged file",
      reads: [{ kind: "file", path: "src/main.ts", version: 3 }],
      files: base,
      stale: [],
    },
    {
      name: "file moved",
      reads: [{ kind: "file", path: "src/main.ts", version: 3 }],
      files: { ...base, "src/main.ts": rec("src/main.ts", 7) },
      stale: ["src/main.ts"],
    },
    {
      name: "file read under another spelling moved",
      reads: [{ kind: "file", path: "SRC/Main.ts", version: 3 }],
      files: { ...base, "src/main.ts": rec("src/main.ts", 7) },
      stale: ["SRC/Main.ts"],
    },
    {
      name: "missing file was created",
      reads: [{ kind: "file", path: "src/new.ts", version: 0 }],
      files: { ...base, "src/new.ts": rec("src/new.ts", 7) },
      stale: ["src/new.ts"],
    },
    {
      name: "read file was deleted (tombstone)",
      reads: [{ kind: "file", path: "src/main.ts", version: 3 }],
      files: { ...base, "src/main.ts": rec("src/main.ts", 7, { deleted: true }) },
      stale: ["src/main.ts"],
    },
    {
      name: "missing file is still missing behind a newer tombstone",
      reads: [{ kind: "file", path: "src/old.ts", version: 0 }],
      files: { ...base, "src/old.ts": rec("src/old.ts", 9, { deleted: true }) },
      stale: [],
    },
    {
      name: "file created under a listed glob",
      reads: [{ kind: "tree", glob: "src/**", maxVersion: 6, count: 3 }],
      files: { ...base, "src/enemy.ts": rec("src/enemy.ts", 7) },
      stale: ["src/enemy.ts"],
    },
    {
      name: "file deleted under a listed glob (its tombstone counts)",
      reads: [{ kind: "tree", glob: "src/**", maxVersion: 6, count: 3 }],
      files: { ...base, "src/player.ts": rec("src/player.ts", 7, { deleted: true }) },
      stale: ["src/player.ts"],
    },
    {
      name: "change outside the listed glob",
      reads: [{ kind: "tree", glob: "src/**", maxVersion: 6, count: 3 }],
      files: { ...base, "design.md": rec("design.md", 7) },
      stale: [],
    },
    {
      name: "src/cell is not under src/ce/**",
      reads: [{ kind: "tree", glob: "src/ce/**", maxVersion: 1, count: 1 }],
      files: { ...base, "src/cell/x.ts": rec("src/cell/x.ts", 7) },
      stale: [],
    },
  ];
  it.each(cases)("$name", ({ reads, files, stale }) => {
    expect(staleReads(files, reads)).toEqual(stale);
    const r = commit([put("src/out.ts")], { reads, files, version: 9 });
    if (stale.length === 0) okOf(r);
    else expect(refusal(r)).toMatchObject({ code: "stale", stalePaths: stale });
  });

  it("caps stalePaths at 20, deduped", () => {
    const files: Record<string, FileRecord> = { ...base };
    const reads: ReadEntry[] = [];
    for (let i = 0; i < 30; i++) {
      files[`src/f${i}.ts`] = rec(`src/f${i}.ts`, 10);
      reads.push({ kind: "file", path: `src/f${i}.ts`, version: 0 });
    }
    reads.push({ kind: "tree", glob: "src/**", maxVersion: 6, count: 3 });
    const r = refusal(commit([], { reads, files, version: 10 }));
    if (r.code !== "stale") throw new Error(r.code);
    expect(r.stalePaths).toHaveLength(MAX_STALE_PATHS);
    expect(new Set(r.stalePaths).size).toBe(MAX_STALE_PATHS);
  });
});

describe("checkCommit", () => {
  it("commits atomically: one version bump, tombstones for deletes, created flags", () => {
    const r = okOf(
      commit([put("src/main.ts", 20, h(1000)), put("src/enemy.ts", 30), del("src/player.ts")]),
    );
    expect(r.version).toBe(7);
    expect(r.files["src/main.ts"]).toEqual({
      path: "src/main.ts",
      hash: h(1000),
      bytes: 20,
      version: 7,
      by: "order-1",
    });
    expect(r.files["src/player.ts"]).toMatchObject({ deleted: true, version: 7, by: "order-1" });
    expect(r.changes.map((c) => [c.path, c.created, c.entry.deleted ?? false])).toEqual([
      ["src/main.ts", false, false],
      ["src/enemy.ts", true, false],
      ["src/player.ts", false, true],
    ]);
    expect(base["src/main.ts"]?.version).toBe(3);
  });

  it("recreates a deleted file (tombstone) as created, under a new spelling", () => {
    const r = okOf(commit([put("src/Old.ts")]));
    expect(r.files["src/old.ts"]).toMatchObject({ path: "src/Old.ts", version: 7 });
    expect(r.changes[0]?.created).toBe(true);
  });

  it("a commit without writes changes nothing", () => {
    const r = okOf(commit([], { reads: [{ kind: "file", path: "src/main.ts", version: 3 }] }));
    expect(r.version).toBe(VERSION);
    expect(r.files).toBe(base);
    expect(r.changes).toEqual([]);
  });

  const refuse: { name: string; writes: FileWrite[]; code: string; leases?: PathGlob[] }[] = [
    {
      name: "outside the leased globs",
      writes: [put("src/main.ts")],
      leases: ["src/game/**"],
      code: "not-leased",
    },
    {
      name: "a lease on src/ce/** does not cover src/cell",
      writes: [put("src/cell/a.ts")],
      leases: ["src/ce/**"],
      code: "not-leased",
    },
    { name: "invalid path", writes: [put("src/../x.ts")], code: "invalid-path" },
    { name: "not a project root", writes: [put("node_modules/x.ts")], code: "invalid-path" },
    {
      name: "node_modules folder",
      writes: [put("src/node_modules/x.ts")],
      code: "reserved-folder",
    },
    { name: "config file", writes: [put("src/game/package.json")], code: "config-file" },
    { name: "shadows the bridge", writes: [put("src/ce.ts")], code: "shadows-bridge" },
    {
      name: "case collision with a committed file",
      writes: [put("src/Main.ts")],
      code: "case-collision",
    },
    {
      name: "case collision with an earlier write's folder",
      writes: [put("src/CE2/x.ts"), put("src/ce2/y.ts")],
      code: "case-collision",
    },
    { name: "extension not allowed", writes: [put("src/a.js")], code: "extension-not-allowed" },
    { name: "engine-owned src/ce", writes: [put("src/ce/index.ts")], code: "read-only" },
    { name: "engine-owned, folded", writes: [put("src/CE/bridge.ts")], code: "read-only" },
    {
      name: "engine-owned game.json",
      writes: [put("game.json")],
      leases: ["game.json"],
      code: "read-only",
    },
    {
      name: "uploads",
      writes: [put("assets/uploads/a.png")],
      leases: ["assets/**"],
      code: "read-only",
    },
    {
      name: "folded duplicates A.ts / a.ts",
      writes: [put("src/A.ts"), put("src/a.ts")],
      code: "folded-duplicate",
    },
    {
      name: "the same path twice",
      writes: [put("src/a.ts"), put("src/a.ts")],
      code: "folded-duplicate",
    },
    {
      name: "a put and a delete folding together",
      writes: [put("src/Main2.ts"), del("src/main2.ts")],
      code: "folded-duplicate",
    },
    {
      name: "file then folder in one commit",
      writes: [put("src/x.ts"), put("src/x.ts/y.ts")],
      code: "file-folder-clash",
    },
    {
      name: "folder then file in one commit",
      writes: [put("src/x.ts/y.ts"), put("src/x.ts")],
      code: "file-folder-clash",
    },
    { name: "deleting a missing file", writes: [del("src/nope.ts")], code: "not-found" },
    { name: "deleting a deleted file", writes: [del("src/old.ts")], code: "not-found" },
    { name: "deleting engine-owned", writes: [del("src/ce/index.ts")], code: "read-only" },
    { name: "a negative size", writes: [put("src/a.ts", -1)], code: "invalid-size" },
  ];
  it.each(refuse)("refuses $name ($code)", ({ writes, code, leases }) => {
    const r = refusal(commit(writes, leases ? { leases } : {}));
    expect(r.code).toBe(code);
    expect(r.message.length).toBeGreaterThan(0);
  });

  it("refuses more than MAX_WRITES writes and more than MAX_READ_ENTRIES reads", () => {
    const writes = Array.from({ length: MAX_WRITES + 1 }, (_, i) => put(`src/f${i}.ts`));
    expect(refusal(commit(writes)).code).toBe("too-many-writes");
    okOf(commit(writes.slice(0, MAX_WRITES)));
    const reads: ReadEntry[] = Array.from({ length: MAX_READ_ENTRIES + 1 }, (_, i) => ({
      kind: "file",
      path: `src/r${i}.ts`,
      version: 0,
    }));
    expect(refusal(commit([], { reads })).code).toBe("read-set-full");
    okOf(commit([], { reads: reads.slice(0, MAX_READ_ENTRIES) }));
  });
});

describe("limits at their boundaries", () => {
  it("text files: textBytes passes, one more is too large", () => {
    okOf(commit([put("src/a.ts", FILE_LIMITS.textBytes)]));
    expect(refusal(commit([put("src/a.ts", FILE_LIMITS.textBytes + 1)])).code).toBe("too-large");
    expect(
      refusal(commit([put("assets/a.svg", FILE_LIMITS.textBytes + 1)], { leases: ["assets/**"] }))
        .code,
    ).toBe("too-large");
  });

  it("binary files: binaryBytes passes, one more is too large", () => {
    const opts = { leases: ["assets/**"] as PathGlob[] };
    okOf(commit([put("assets/a.png", FILE_LIMITS.binaryBytes)], opts));
    expect(refusal(commit([put("assets/a.png", FILE_LIMITS.binaryBytes + 1)], opts)).code).toBe(
      "too-large",
    );
  });

  it("project bytes: exactly full passes, one byte over is refused (deletes free space)", () => {
    const files = table(
      rec("src/big.ts", 1, { bytes: FILE_LIMITS.projectBytes - 100 }),
      rec("src/a.ts", 1, { bytes: 100 }),
    );
    // Overwriting counts the new size only.
    okOf(commit([put("src/a.ts", 100)], { files, version: 1 }));
    expect(refusal(commit([put("src/a.ts", 101)], { files, version: 1 })).code).toBe(
      "project-full",
    );
    expect(refusal(commit([put("src/b.ts", 1)], { files, version: 1 })).code).toBe("project-full");
    okOf(commit([put("src/b.ts", 101), del("src/big.ts")], { files, version: 1 }));
  });

  it("file count: exactly the limit passes, one more is refused (tombstones don't count)", () => {
    const records: FileRecord[] = [];
    for (let i = 0; i < FILE_LIMITS.files - 1; i++)
      records.push(rec(`src/f${i}.ts`, 1, { bytes: 1 }));
    records.push(rec("src/gone.ts", 1, { deleted: true }));
    const files = table(...records);
    okOf(commit([put("src/a.ts")], { files, version: 1 }));
    expect(refusal(commit([put("src/a.ts"), put("src/b.ts")], { files, version: 1 })).code).toBe(
      "too-many-files",
    );
    okOf(commit([put("src/a.ts"), put("src/b.ts"), del("src/f0.ts")], { files, version: 1 }));
  });

  it("asset files per order: 10 pass, 11 are refused", () => {
    const opts = { leases: ["assets/**", "sounds/**"] as PathGlob[] };
    const ten = Array.from({ length: FILE_LIMITS.assetFilesPerOrder }, (_, i) =>
      put(i % 2 ? `assets/a${i}.png` : `sounds/s${i}.wav`),
    );
    okOf(commit(ten, opts));
    expect(refusal(commit([...ten, put("assets/x.png")], opts)).code).toBe("too-many-assets");
  });
});

describe("engine writes (files.engine)", () => {
  it("an engine write to src/ce/** is allowed and bumps versions; a bot write is refused", () => {
    const e = applyEngineWrites({
      files: base,
      version: VERSION,
      writes: [put("src/ce/index.ts", 50)],
    });
    if (!e.ok) throw new Error(e.refusal.code);
    expect(e.version).toBe(7);
    expect(e.files["src/ce/index.ts"]).toMatchObject({ version: 7, by: "engine", bytes: 50 });
    expect(refusal(commit([put("src/ce/index.ts", 50)])).code).toBe("read-only");
    expect(refusal(commit([put("src/CE/index.ts", 50)], { leases: ["src/**"] })).code).toBe(
      "read-only",
    );
  });

  it("writes game.json, brief.md and lore without a lease", () => {
    const e = applyEngineWrites({
      files: base,
      version: VERSION,
      writes: [put("game.json"), put("brief.md"), put("lore/tamsin.md"), del("design.md")],
    });
    if (!e.ok) throw new Error(e.refusal.message);
    expect(e.changes.map((c) => c.entry.by)).toEqual(["engine", "engine", "engine", "engine"]);
  });

  const engineRefuse: { name: string; writes: FileWrite[]; code: string }[] = [
    { name: "config file", writes: [put("src/ce/tsconfig.json")], code: "config-file" },
    { name: "bad extension under lore", writes: [put("lore/a.ts")], code: "extension-not-allowed" },
    { name: "case collision", writes: [put("src/CE/index.ts")], code: "case-collision" },
    {
      name: "folded duplicates",
      writes: [put("lore/A.md"), put("lore/a.md")],
      code: "folded-duplicate",
    },
    {
      name: "too large",
      writes: [put("src/ce/a.ts", FILE_LIMITS.textBytes + 1)],
      code: "too-large",
    },
    { name: "invalid path", writes: [put("/abs.ts")], code: "invalid-path" },
  ];
  it.each(engineRefuse)("refuses $name ($code)", ({ writes, code }) => {
    const e = applyEngineWrites({ files: base, version: VERSION, writes });
    expect(e.ok).toBe(false);
    if (!e.ok) expect(e.refusal.code).toBe(code);
  });
});

describe("projectView", () => {
  it("lists live files sorted by folded path, tombstones left out", () => {
    expect(projectView(base).map((f) => f.path)).toEqual([
      "design.md",
      "game.json",
      "src/ce/index.ts",
      "src/main.ts",
      "src/player.ts",
    ]);
  });

  it("narrows to given paths or globs (folded)", () => {
    const only: (ProjectPath | PathGlob)[] = ["SRC/Main.ts", "design.md", "src/ce/**"];
    expect(projectView(base, only).map((f) => f.path)).toEqual([
      "design.md",
      "src/ce/index.ts",
      "src/main.ts",
    ]);
  });
});
