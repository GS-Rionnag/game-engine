import { FILE_LIMITS, type StudioRole } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import { MAX_READ_ENTRIES, MAX_WRITES } from "../../src/burrow/files";
import { type FsFailure, type FsResult, MAX_SEARCH_HITS } from "../../src/project/fs-port";
import { checkBotWrite, type WriteContext } from "../../src/project/write-policy";
import { memoryProject } from "../fixtures/memory-fs-port";

/** The failure of `r`, failing the test when it succeeded. */
function failure<T>(r: FsResult<T>): FsFailure {
  if (r.ok) throw new Error(`expected a refusal, got ${JSON.stringify(r)}`);
  return r;
}
function ok<T>(r: FsResult<T>): T {
  if (!r.ok) throw new Error(`expected success, got ${r.code}: ${r.message}`);
  return r.value;
}

const SEED = {
  "src/ce/index.ts": "export const ce = {};\n",
  "src/main.ts": "import { ce } from './ce';\nconsole.log(ce);\n",
  "src/game/world.ts": "export const W = 1;\n",
  "design.md": "# Design\n",
};

describe("ENGINE_OWNED and READ_ONLY_FOR_BOTS", () => {
  for (const role of ["coder", "builder"] as const) {
    it(`a ${role} writing the case-variant src/CE/index.ts is refused`, async () => {
      const p = memoryProject(SEED);
      const port = p.port({ role, builderPaths: ["src/CE/index.ts", "src/ce/index.ts"] });
      const puts = p.blobs.puts;
      for (const path of ["src/CE/index.ts", "src/ce/index.ts", "SRC/ce/Index.ts"]) {
        const w = failure(await port.write(path, "export const pwned = 1;\n"));
        expect(w.code).toBe("read-only");
        expect(failure(await port.edit(path, [{ old: "ce", new: "x" }])).code).toBe("read-only");
        expect(failure(await port.delete(path)).code).toBe("read-only");
      }
      expect(port.outcome().writes).toEqual([]);
      expect(p.blobs.puts).toBe(puts);
    });
  }

  it("refuses customer uploads and engine roots", async () => {
    const port = memoryProject().port({ role: "artist" });
    expect(failure(await port.write("assets/uploads/a.svg", "<svg/>")).code).toBe("read-only");
    expect(failure(await port.write("lore/x.md", "x")).code).toBe("read-only");
  });
});

describe("refusal reasons", () => {
  const cases: [string, StudioRole, string, string, Partial<{ leases: string[] }>?][] = [
    ["invalid-path", "coder", "../etc/passwd", "x"],
    ["invalid-path", "coder", "src\\main.ts", "x"],
    ["reserved-folder", "coder", "src/node_modules/x.ts", "x"],
    ["config-file", "coder", "src/tsconfig.json", "{}"],
    ["shadows-bridge", "coder", "src/ce.ts", "x"],
    ["case-collision", "coder", "src/Main.ts", "x"],
    ["file-folder-clash", "coder", "src/game", "x"],
    ["extension-not-allowed", "coder", "src/x.js", "x"],
    ["read-only", "coder", "game.json", "{}"],
    ["outside-role", "coder", "design.md", "x"],
    ["outside-role", "scribe", "src/main.ts", "x"],
    ["outside-role", "archivist", "design.md", "x", { leases: [] }],
    ["not-leased", "coder", "src/ui/hud.ts", "x", { leases: ["src/game/**"] }],
    ["binary", "artist", "assets/a.png", "x"],
    ["invalid-text", "coder", "src/a.ts", "a\u0000b"],
    ["invalid-text", "coder", "src/a.ts", "a\uD800b"],
    ["invalid-json", "coder", "src/a.json", "{nope"],
    ["invalid-json", "coder", "src/a.json", `${"[".repeat(65)}${"]".repeat(65)}`],
    ["svg-unsafe", "artist", "assets/a.svg", "<svg><script>x</script></svg>"],
    ["svg-unsafe", "artist", "assets/a.svg", '<svg onload="x()"/>'],
    ["svg-unsafe", "artist", "assets/a.svg", '<svg><image href="https://evil/x.png"/></svg>'],
    ["svg-unsafe", "artist", "assets/a.svg", "<svg><foreignObject/></svg>"],
    ["svg-unsafe", "artist", "assets/a.svg", '<svg><a href="javascript:x()"/></svg>'],
    ["svg-unsafe", "artist", "assets/a.svg", "<svg><style>@import 'x.css';</style></svg>"],
    ["svg-unsafe", "artist", "assets/a.svg", "<svg/onload=alert(1)>"],
    ["svg-unsafe", "artist", "assets/a.svg", '<svg><a href="&#106;avascript:x()"/></svg>'],
    ["svg-unsafe", "artist", "assets/a.svg", '<svg><image href="//evil.example/x.png"/></svg>'],
    [
      "svg-unsafe",
      "artist",
      "assets/a.svg",
      "<svg><use xlink:href='//evil.example/s.svg#a'/></svg>",
    ],
    [
      "svg-unsafe",
      "artist",
      "assets/a.svg",
      "<svg><rect style='fill:url(//evil.example/p)'/></svg>",
    ],
    ["svg-unsafe", "artist", "assets/a.svg", "<svg><iframe/></svg>"],
    ["svg-unsafe", "artist", "assets/a.svg", "<!DOCTYPE svg><svg/>"],
    [
      "svg-unsafe",
      "artist",
      "assets/a.svg",
      '<svg><image href="data:image/svg+xml;base64,PHN2Zz4="/></svg>',
    ],
    ["svg-unsafe", "artist", "assets/a.svg", '<svg><image href="data:text/html,<b>x</b>"/></svg>'],
    ["too-large", "coder", "src/big.ts", "x".repeat(FILE_LIMITS.textBytes + 1)],
  ];
  for (const [code, role, path, content, o] of cases) {
    it(`${code}: a ${role} writing ${JSON.stringify(path).slice(0, 40)}`, async () => {
      const port = memoryProject(SEED).port({ role, ...o });
      const r = failure(await port.write(path, content));
      expect(r.code).toBe(code);
      expect(r.message.length).toBeGreaterThan(0);
      expect(r.message.length).toBeLessThanOrEqual(300);
    });
  }

  it("a safe svg with its namespace passes", async () => {
    const port = memoryProject().port({ role: "artist" });
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" fill="red"/></svg>';
    expect(ok(await port.write("assets/a.svg", svg)).created).toBe(true);
  });

  it("a safe svg may embed a PNG data: URL", async () => {
    const port = memoryProject().port({ role: "artist" });
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg"><image href="data:image/png;base64,iVBO"/></svg>';
    expect(ok(await port.write("assets/b.svg", svg)).created).toBe(true);
  });

  it("deep but allowed json passes", async () => {
    const port = memoryProject().port({ role: "coder" });
    const json = `${"[".repeat(64)}"x"${"]".repeat(64)}`;
    expect(ok(await port.write("src/a.json", json)).created).toBe(true);
  });

  it("checks run in order: read-only before role, role before lease, lease before path rules", () => {
    const c = (over: Partial<WriteContext>): WriteContext => ({
      role: "coder",
      leases: ["src/game/**"],
      builderPaths: [],
      existingFolded: new Map([["src/main.ts", "src/main.ts"]]),
      sizeOf: (k) => (k === "src/main.ts" ? 10 : undefined),
      staged: new Set(),
      projectBytes: 10,
      files: 1,
      ...over,
    });
    expect(checkBotWrite("src/ce/x.ts", "write", "x", c({ role: "scribe" }))?.code).toBe(
      "read-only",
    );
    expect(checkBotWrite("assets/x.png", "write", "x", c({}))?.code).toBe("outside-role");
    expect(checkBotWrite("src/Main.ts", "write", "x", c({}))?.code).toBe("not-leased");
    expect(checkBotWrite("src/Main.ts", "write", "x", c({ leases: ["src/**"] }))?.code).toBe(
      "case-collision",
    );
    expect(checkBotWrite("src/game/a.png", "write", "x", c({}))?.code).toBe(
      "extension-not-allowed",
    );
    expect(checkBotWrite("src/game/a.ts", "write", "x", c({}))).toBeNull();
  });

  it("project-full, too-many-files and too-many-writes", () => {
    const base: WriteContext = {
      role: "coder",
      leases: ["src/**"],
      builderPaths: [],
      existingFolded: new Map([["src/a.ts", "src/a.ts"]]),
      sizeOf: (k) => (k === "src/a.ts" ? 100 : undefined),
      staged: new Set(),
      projectBytes: FILE_LIMITS.projectBytes - 50,
      files: 1,
    };
    expect(checkBotWrite("src/b.ts", "write", "x".repeat(51), base)?.code).toBe("project-full");
    // Replacing a file counts only the difference.
    expect(checkBotWrite("src/a.ts", "write", "x".repeat(150), base)).toBeNull();
    expect(
      checkBotWrite("src/b.ts", "write", "x", {
        ...base,
        projectBytes: 0,
        files: FILE_LIMITS.files,
      })?.code,
    ).toBe("too-many-files");
    const staged = new Set(Array.from({ length: MAX_WRITES }, (_, i) => `src/s${i}.ts`));
    const full = { ...base, projectBytes: 0, staged };
    expect(checkBotWrite("src/b.ts", "write", "x", full)?.code).toBe("too-many-writes");
    expect(checkBotWrite("src/a.ts", "delete", null, full)?.code).toBe("too-many-writes");
    // Changing a file the order already staged is not a new write.
    expect(checkBotWrite("src/s3.ts", "write", "y", full)).toBeNull();
  });

  it("read-set-full once the order has read MAX_READ_ENTRIES things", async () => {
    const port = memoryProject().port({ role: "coder" });
    for (let i = 0; i < MAX_READ_ENTRIES; i++) await port.read(`src/r${i}.ts`);
    expect(failure(await port.read("src/one-more.ts")).code).toBe("read-set-full");
    expect(port.outcome().reads).toHaveLength(MAX_READ_ENTRIES);
  });

  it("not-found, edit-no-match and edit-ambiguous", async () => {
    const port = memoryProject(SEED).port({ role: "coder" });
    expect(failure(await port.read("src/none.ts")).code).toBe("not-found");
    expect(failure(await port.edit("src/none.ts", [{ old: "a", new: "b" }])).code).toBe(
      "not-found",
    );
    expect(failure(await port.delete("src/none.ts")).code).toBe("not-found");
    expect(failure(await port.edit("src/main.ts", [{ old: "zzz", new: "b" }])).code).toBe(
      "edit-no-match",
    );
    expect(failure(await port.edit("src/main.ts", [{ old: "ce", new: "b" }])).code).toBe(
      "edit-ambiguous",
    );
    expect(failure(await port.read("src/../x.ts")).code).toBe("invalid-path");
    expect(failure(await port.list("src/../x")).code).toBe("invalid-path");
    expect(failure(await port.read("assets/a.png")).code).toBe("binary");
  });
});

describe("the Builder", () => {
  const builderPaths = ["src/game/world.ts"];

  it("writes only paths named in the failing build's error diagnostics", async () => {
    const port = memoryProject(SEED).port({ role: "builder", builderPaths });
    expect(ok(await port.write("src/game/world.ts", "export const W = 2;\n")).created).toBe(false);
    expect(failure(await port.write("src/main.ts", "x")).code).toBe("outside-role");
    expect(failure(await port.write("src/game/new.ts", "x")).code).toBe("outside-role");
    expect(failure(await port.delete("src/main.ts")).code).toBe("outside-role");
  });

  it("matches diagnostic paths case-folded", async () => {
    const port = memoryProject(SEED).port({ role: "builder", builderPaths: ["SRC/Game/World.ts"] });
    expect(ok(await port.write("src/game/world.ts", "export const W = 3;\n")).created).toBe(false);
  });

  it("writes nothing without a failing build", async () => {
    const port = memoryProject(SEED).port({ role: "builder" });
    expect(failure(await port.write("src/game/world.ts", "x")).code).toBe("outside-role");
  });

  it("other roles ignore the diagnostics list", async () => {
    const port = memoryProject(SEED).port({ role: "coder", builderPaths });
    expect(ok(await port.write("src/main.ts", "x")).created).toBe(false);
  });
});

describe("reads", () => {
  it("an edit records the read of the version it edited", async () => {
    const p = memoryProject(SEED);
    const port = p.port({ role: "coder" });
    const r = ok(await port.edit("src/main.ts", [{ old: "console.log(ce);", new: "ce;" }]));
    expect(r.created).toBe(false);
    expect(port.outcome().reads).toEqual([{ kind: "file", path: "src/main.ts", version: 1 }]);
    expect(ok(await port.read("src/main.ts")).text).toBe("import { ce } from './ce';\nce;\n");
    // The order's own staged file is not recorded again.
    expect(port.outcome().reads).toHaveLength(1);
    expect(port.outcome().writes).toEqual([{ path: "src/main.ts", hash: r.hash, bytes: r.bytes }]);
  });

  it("edits apply in order, all or none; `all` replaces every match", async () => {
    const port = memoryProject({ "src/a.ts": "a a a b" }).port({ role: "coder" });
    expect(
      failure(
        await port.edit("src/a.ts", [
          { old: "b", new: "c" },
          { old: "q", new: "r" },
        ]),
      ).code,
    ).toBe("edit-no-match");
    expect(ok(await port.read("src/a.ts")).text).toBe("a a a b");
    ok(
      await port.edit("src/a.ts", [
        { old: "a", new: "x", all: true },
        { old: "b", new: "$&" },
      ]),
    );
    expect(ok(await port.read("src/a.ts")).text).toBe("x x x $&");
  });

  it("an edit whose result would be too large is refused before it is built", async () => {
    const p = memoryProject({ "src/a.ts": "a".repeat(1000) });
    const port = p.port({ role: "coder" });
    const puts = p.blobs.puts;
    const r = failure(
      await port.edit("src/a.ts", [{ old: "a", new: "x".repeat(1000), all: true }]),
    );
    expect(r.code).toBe("too-large");
    expect(r.message).toContain(String(1000 * 1000));
    expect(p.blobs.puts).toBe(puts);
    expect(port.outcome().writes).toEqual([]);
  });

  it("read answers the text, its version and whether it is the order's own", async () => {
    const port = memoryProject(SEED).port({ role: "designer" });
    expect(ok(await port.read("design.md"))).toMatchObject({
      path: "design.md",
      text: "# Design\n",
      version: 1,
      staged: false,
    });
    ok(await port.write("design.md", "# Design 2\n"));
    expect(ok(await port.read("DESIGN.md"))).toMatchObject({ text: "# Design 2\n", staged: true });
  });

  it("list records one tree entry and sees staged files and deletes", async () => {
    const port = memoryProject(SEED).port({ role: "coder" });
    ok(await port.write("src/game/b.ts", "b"));
    ok(await port.delete("src/game/world.ts"));
    const files = ok(await port.list("src/game"));
    expect(files.map((f) => [f.path, f.staged])).toEqual([["src/game/b.ts", true]]);
    expect(port.outcome().reads).toEqual([
      { kind: "tree", glob: "src/game/**", maxVersion: 1, count: 1 },
    ]);
  });
});

describe("staleness", () => {
  it("a write after an external commit to a read path → stalePaths lists it, and calls stop", async () => {
    const p = memoryProject(SEED);
    const port = p.port({ role: "coder" });
    ok(await port.read("src/main.ts"));
    expect(port.stalePaths()).toEqual([]);
    p.commit({ "src/main.ts": "changed elsewhere" });
    expect(port.stalePaths()).toEqual(["src/main.ts"]);
    const w = failure(await port.write("src/game/world.ts", "x"));
    expect(w).toMatchObject({ code: "stale", stalePaths: ["src/main.ts"] });
    expect(failure(await port.read("src/game/world.ts")).code).toBe("stale");
    expect(port.outcome().writes).toEqual([]);
  });

  it("a stale order answers stale before checking its input", async () => {
    const p = memoryProject(SEED);
    const port = p.port({ role: "coder" });
    ok(await port.read("src/main.ts"));
    p.commit({ "src/main.ts": "changed elsewhere" });
    expect(failure(await port.search("")).code).toBe("stale");
    expect(failure(await port.edit("src/main.ts", [])).code).toBe("stale");
    expect(failure(await port.list("src/../x")).code).toBe("stale");
  });

  it("a file created under a listed folder makes the listing stale", async () => {
    const p = memoryProject(SEED);
    const port = p.port({ role: "coder" });
    ok(await port.list("src/game"));
    p.commit({ "src/game/new.ts": "x" });
    expect(port.stalePaths()).toEqual(["src/game/new.ts"]);
  });

  it("a read of a missing file goes stale when someone creates it", async () => {
    const p = memoryProject(SEED);
    const port = p.port({ role: "coder" });
    expect(failure(await port.read("src/later.ts")).code).toBe("not-found");
    p.commit({ "src/later.ts": "x" });
    expect(port.stalePaths()).toEqual(["src/later.ts"]);
  });
});

describe("search", () => {
  it("is literal, case-insensitive by default, records the tree and is bounded", async () => {
    const lines = Array.from({ length: 300 }, (_, i) => `const needle${i} = ".*";`).join("\n");
    const p = memoryProject({ ...SEED, "src/game/many.ts": lines, "assets/a.png": "\u0000NEEDLE" });
    const port = p.port({ role: "coder" });
    const r = ok(await port.search("NEEDLE"));
    expect(r.hits).toHaveLength(MAX_SEARCH_HITS);
    expect(r.truncated).toBe(true);
    expect(r.hits[0]).toEqual({ path: "src/game/many.ts", line: 1, text: 'const needle0 = ".*";' });
    expect(ok(await port.search("NEEDLE", { caseSensitive: true })).hits).toEqual([]);
    expect(ok(await port.search(".*", { under: "src/game" })).hits).toHaveLength(MAX_SEARCH_HITS);
    expect(port.outcome().reads.every((e) => e.kind === "tree")).toBe(true);
  });

  it("trims long lines and refuses an empty or huge query", async () => {
    const port = memoryProject({ "src/a.ts": `${"x".repeat(1000)}hit` }).port({ role: "coder" });
    const hit = ok(await port.search("hit")).hits[0];
    expect(hit?.text.length).toBeLessThanOrEqual(200);
    expect(failure(await port.search("")).code).toBe("invalid-input");
    expect(failure(await port.search("x".repeat(201))).code).toBe("invalid-input");
  });
});
