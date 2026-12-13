/**
 * WO12.W7: `fs_read` pages by lines and caps each result at 24 KiB of text; `fs_list` and `fs_search` truncate by bytes
 * and say so; an engine write makes a reader `stale`.
 */
import { describe, expect, it } from "vitest";
import { MAX_RESULT_TEXT_BYTES } from "../../../src/mcp/protocol";
import { FS_READ_TOOLS } from "../../../src/mcp/tools/fs-read";
import { memoryProject } from "../../fixtures/memory-fs-port";
import { toolSession } from "./helpers";

const bytes = (s: string) => new TextEncoder().encode(s).length;
const numbered = (n: number, width = 0) =>
  Array.from({ length: n }, (_, i) => `line ${i + 1}${"x".repeat(width)}`).join("\n");

function setup(seed: Record<string, string | Uint8Array>) {
  const project = memoryProject(seed);
  return { project, ...toolSession(FS_READ_TOOLS, project.port({ role: "coder" })) };
}

describe("fs_read", () => {
  it("reads a whole small file with a header", async () => {
    const { call } = setup({ "src/a.ts": "one\ntwo\n" });
    expect(await call("fs_read", { path: "src/a.ts" })).toEqual({
      text: "src/a.ts (version 1, 2 lines, 8 bytes), lines 1–2:\none\ntwo",
      isError: false,
    });
  });

  it("pages by offset and limit and says where to continue", async () => {
    const { call } = setup({ "src/a.ts": numbered(10) });
    const r = await call("fs_read", { path: "src/a.ts", offset: 3, limit: 2 });
    expect(r.text.split("\n")).toEqual([
      expect.stringMatching(/, lines 3–4:$/),
      "line 3",
      "line 4",
      "[lines 5–10 not shown; call fs_read with offset 5]",
    ]);
    const past = await call("fs_read", { path: "src/a.ts", offset: 11 });
    expect(past).toEqual({
      text: 'invalid-input: offset 11 is past the end of "src/a.ts" (10 lines)',
      isError: true,
    });
  });

  it("caps a page at 24 KiB of text, then continues where it stopped", async () => {
    const { call } = setup({ "src/big.ts": numbered(1500, 60) }); // ~100 KB
    const first = await call("fs_read", { path: "src/big.ts" });
    expect(bytes(first.text)).toBeLessThanOrEqual(MAX_RESULT_TEXT_BYTES);
    const next = /call fs_read with offset (\d+)\]$/.exec(first.text)?.[1];
    expect(next).toBeDefined();
    const second = await call("fs_read", { path: "src/big.ts", offset: Number(next) });
    expect(second.text.split("\n")[1]).toBe(`line ${next}${"x".repeat(60)}`);
    expect(first.text).not.toContain("[output truncated");
  });

  it("shows the start of a line longer than the cap", async () => {
    const { call } = setup({ "src/min.ts": `${"é".repeat(40_000)}\nnext` });
    const r = await call("fs_read", { path: "src/min.ts" });
    expect(bytes(r.text)).toBeLessThanOrEqual(MAX_RESULT_TEXT_BYTES);
    expect(r.text).toContain("[line 1 is too long to show whole");
    expect(r.text).toContain("call fs_read with offset 2]");
    expect(r.text).not.toContain("�");
  });

  it("passes the port's refusals through with their codes", async () => {
    const { call } = setup({ "assets/a.png": new Uint8Array([1, 2]) });
    expect((await call("fs_read", { path: "src/none.ts" })).text).toMatch(/^not-found: /);
    expect((await call("fs_read", { path: "assets/a.png" })).text).toMatch(/^binary: /);
    expect((await call("fs_read", { path: "../x.ts" })).text).toMatch(/^invalid-path: /);
    expect((await call("fs_read", { path: "" })).text).toMatch(/^invalid-input: path: /);
  });
});

describe("fs_list and fs_search", () => {
  it("lists files with bytes and versions, truncating by bytes", async () => {
    const { call } = setup({ "src/a.ts": "a", "src/game/b.ts": "bb", "design.md": "d" });
    expect((await call("fs_list", { under: "src/game" })).text).toBe(
      "1 files under src/game:\nsrc/game/b.ts\t2 B\tv1",
    );
    expect((await call("fs_list", { under: "src/none" })).text).toBe("No files under src/none.");

    const big = setup({});
    for (let chunk = 0; chunk < 2; chunk++) {
      const files: Record<string, string> = {};
      for (let i = chunk * 200; i < (chunk + 1) * 200; i++) {
        files[`src/${"long-folder-name/".repeat(5)}file-${i}.ts`] = "x";
      }
      big.project.commit(files);
    }
    const r = await big.call("fs_list");
    expect(bytes(r.text)).toBeLessThanOrEqual(MAX_RESULT_TEXT_BYTES);
    expect(r.text).toMatch(/^400 files in the project:/);
    expect(r.text).toMatch(/\[\d+ more not shown: the list is too long; list a narrower folder\]$/);
  });

  it("finds literal text and says when it truncated", async () => {
    const { call } = setup({ "src/a.ts": "const Tamsin = 1;\ntamsin();\n", "src/b.ts": "nobody" });
    expect((await call("fs_search", { text: "tamsin" })).text).toBe(
      "2 matches:\nsrc/a.ts:1: const Tamsin = 1;\nsrc/a.ts:2: tamsin();",
    );
    expect((await call("fs_search", { text: "Tamsin", caseSensitive: true })).text).toBe(
      "1 matches:\nsrc/a.ts:1: const Tamsin = 1;",
    );
    expect((await call("fs_search", { text: ".*" })).text).toBe("No matches.");

    const line = `hit ${"y".repeat(190)}`;
    const many = setup({
      [`src/${"deeply-nested-folder/".repeat(4)}hits.ts`]: Array(150).fill(line).join("\n"),
    });
    const r = await many.call("fs_search", { text: "hit" });
    expect(bytes(r.text)).toBeLessThanOrEqual(MAX_RESULT_TEXT_BYTES);
    expect(r.text).toMatch(/^100\+ matches:/);
    expect(r.text).toContain("[truncated: ");
    expect(r.text).toMatch(/\[the search stopped at 100 matches; narrow it to see the rest\]$/);
  });
});

describe("staleness", () => {
  it("an engine write after a read makes the reader stale", async () => {
    const { project, call, session } = setup({ "src/a.ts": "v1", "brief.md": "# Brief" });
    await call("fs_read", { path: "src/a.ts" });
    await call("fs_list", { under: "src" });
    expect(session.stale).toBe(false);

    project.commit({ "src/a.ts": "v2" }); // the engine (or another order) commits
    const r = await call("fs_search", { text: "v" });
    expect(r).toEqual({ text: expect.stringMatching(/^stale: .*src\/a\.ts/), isError: true });
    expect(session.stale).toBe(true);
  });
});
