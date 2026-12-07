/**
 * WO12.W8: `fs_write`, `fs_edit`, `fs_delete` stage into the order's overlay through FsPort, with the policy's refusals
 * passed through by code; edits are atomic; content never reaches the safe log.
 */
import { describe, expect, it } from "vitest";
import { createMcpSessions, type SafeLogEntry } from "../../../src/mcp/sessions";
import { FS_READ_TOOLS } from "../../../src/mcp/tools/fs-read";
import { FS_WRITE_TOOLS } from "../../../src/mcp/tools/fs-write";
import { memoryProject } from "../../fixtures/memory-fs-port";
import { toolSession } from "./helpers";

const TOOLS = [...FS_READ_TOOLS, ...FS_WRITE_TOOLS];

function setup(seed: Record<string, string> = {}, role: "coder" | "designer" = "coder") {
  const project = memoryProject(seed);
  const port = project.port({ role });
  return { project, port, ...toolSession(TOOLS, port) };
}

describe("fs_write", () => {
  it("stages a new file and a replacement; nothing is committed", async () => {
    const { call, project, port } = setup({ "src/a.ts": "old" });
    expect(await call("fs_write", { path: "src/b.ts", content: "new\n" })).toEqual({
      text: "Created src/b.ts (4 bytes, staged).",
      isError: false,
    });
    expect((await call("fs_write", { path: "src/a.ts", content: "next" })).text).toBe(
      "Replaced src/a.ts (4 bytes, staged).",
    );
    expect((await call("fs_read", { path: "src/a.ts" })).text).toContain("your staged copy");
    expect(Object.keys(project.files())).toEqual(["src/a.ts"]);
    expect(
      port
        .outcome()
        .writes.map((w) => w.path)
        .sort(),
    ).toEqual(["src/a.ts", "src/b.ts"]);
  });

  it("passes the write policy's refusals through by code", async () => {
    const { call } = setup();
    const refusal = async (path: string, content = "x") =>
      (await call("fs_write", { path, content })).text.split(":")[0];
    expect(await refusal("src/ce/index.ts")).toBe("read-only");
    expect(await refusal("src/CE/index.ts")).toBe("read-only");
    expect(await refusal("design.md")).toBe("outside-role");
    expect(await refusal("src/a.png")).toBe("extension-not-allowed");
    expect(await refusal("src/data.json", "{")).toBe("invalid-json");
    expect(await refusal("src/bad.ts", "a\u0000b")).toBe("invalid-text");
    expect(await refusal("../x.ts")).toBe("invalid-path");
    expect((await call("fs_write", { path: "src/a.ts" })).text).toMatch(
      /^invalid-input: content: /,
    );
  });

  it("gives the designer only design.md and no edit or delete", async () => {
    const { call } = setup({}, "designer");
    expect((await call("fs_write", { path: "design.md", content: "# D" })).isError).toBe(false);
    expect((await call("fs_write", { path: "src/a.ts", content: "x" })).text).toMatch(
      /^outside-role: /,
    );
    expect((await call("fs_edit", { path: "design.md", edits: [] })).text).toBe(
      "unknown-tool: no such tool",
    );
    expect((await call("fs_delete", { path: "design.md" })).text).toBe(
      "unknown-tool: no such tool",
    );
  });
});

describe("fs_edit", () => {
  it("replaces exact text, once or all", async () => {
    const { call } = setup({ "src/a.ts": "let a = 1;\nlet b = 1;\n" });
    expect(
      (
        await call("fs_edit", {
          path: "src/a.ts",
          edits: [
            { old: "let a", new: "const a" },
            { old: "= 1", new: "= 2", all: true },
          ],
        })
      ).text,
    ).toBe("Edited src/a.ts (2 edits, now 24 bytes, staged).");
    expect((await call("fs_read", { path: "src/a.ts" })).text).toContain(
      "const a = 2;\nlet b = 2;",
    );
  });

  it("is atomic: a failing edit leaves the file as it was", async () => {
    const { call, port } = setup({ "src/a.ts": "x x y" });
    const ambiguous = await call("fs_edit", {
      path: "src/a.ts",
      edits: [
        { old: "y", new: "z" },
        { old: "x", new: "w" },
      ],
    });
    expect(ambiguous.text).toMatch(/^edit-ambiguous: Edit 2: .* occurs 2 times/);
    const missing = await call("fs_edit", { path: "src/a.ts", edits: [{ old: "q", new: "r" }] });
    expect(missing.text).toMatch(/^edit-no-match: /);
    expect(port.outcome().writes).toEqual([]);
    expect((await call("fs_read", { path: "src/a.ts" })).text).toMatch(/\nx x y$/);
    expect((await call("fs_edit", { path: "src/a.ts", edits: [] })).text).toMatch(
      /^invalid-input: edits: /,
    );
    expect(
      (await call("fs_edit", { path: "src/none.ts", edits: [{ old: "a", new: "b" }] })).text,
    ).toMatch(/^not-found: /);
  });
});

describe("fs_delete", () => {
  it("stages a deletion, and refuses a missing or read-only file", async () => {
    const { call, port } = setup({ "src/a.ts": "a", "src/ce/index.ts": "kit" });
    expect((await call("fs_delete", { path: "src/a.ts" })).text).toBe("Deleted src/a.ts (staged).");
    expect(port.outcome().writes).toEqual([{ path: "src/a.ts", deleted: true }]);
    expect((await call("fs_read", { path: "src/a.ts" })).text).toMatch(/^not-found: /);
    expect((await call("fs_delete", { path: "src/none.ts" })).text).toMatch(/^not-found: /);
    expect((await call("fs_delete", { path: "src/ce/index.ts" })).text).toMatch(/^read-only: /);
  });

  it("answers stale once a file it read was changed by the engine", async () => {
    const { call, project, session } = setup({ "src/a.ts": "a" });
    await call("fs_read", { path: "src/a.ts" });
    project.commit({ "src/a.ts": "b" });
    expect((await call("fs_write", { path: "src/c.ts", content: "c" })).text).toMatch(/^stale: /);
    expect(session.stale).toBe(true);
  });
});

it("never logs written content (canary)", async () => {
  const log: SafeLogEntry[] = [];
  const port = memoryProject({ "src/a.ts": "a" }).port({ role: "coder" });
  const sessions = createMcpSessions({
    url: () => "http://127.0.0.1:1/mcp/x",
    tools: TOOLS,
    log: (e) => log.push(e),
  });
  const s = sessions.open({ runId: "r", role: "coder", port });
  const canary = "CANARY-c0ffee-91";
  const call = (name: string, args: unknown) =>
    sessions.lookup(s.sid)?.protocol.handleBody(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
      { protocolVersion: "2025-11-25", signal: new AbortController().signal },
    );
  await call("fs_write", { path: "src/b.ts", content: canary });
  await call("fs_edit", { path: "src/a.ts", edits: [{ old: "a", new: canary }] });
  await call("fs_write", { path: "src/ce/x.ts", content: canary });
  await call("fs_write", { path: canary, content: "x" });
  s.close();
  expect(log.filter((e) => e.method === "tools/call")).toHaveLength(4);
  expect(JSON.stringify(log)).not.toContain(canary);
});
