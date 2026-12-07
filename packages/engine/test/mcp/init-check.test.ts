/** WO12.W3: the startup check fails loudly on anything but exactly `ce`, connected, with exactly the role's tools. */
import { describe, expect, it } from "vitest";
import { BOT_ALLOWED_BUILTINS, checkMcpInit, checkNoToolInit } from "../../src/mcp/init-check";

const session = { toolPermissions: () => ["mcp__ce__fs_read", "mcp__ce__fs_write"] };
const ce = { name: "ce", status: "connected" };
const tools = ["mcp__ce__fs_read", "mcp__ce__fs_write"];

describe("checkMcpInit", () => {
  it("passes exactly one connected ce server with the role's tools", () => {
    expect(checkMcpInit({ mcpServers: [ce], tools }, session, [])).toEqual({ ok: true });
    expect(
      checkMcpInit({ mcpServers: [ce], tools: [...tools, "StructuredOutput"] }, session, [
        "StructuredOutput",
      ]),
    ).toEqual({ ok: true });
  });

  it.each([
    ["two servers", [ce, { name: "plugin_x", status: "connected" }], /exactly one .* got 2/],
    ["no server", [], /got 0/],
    ["another name", [{ name: "cee", status: "connected" }], /unexpected MCP server "cee"/],
    ["pending", [{ ...ce, status: "pending" }], /is "pending"/],
    ["failed", [{ ...ce, status: "failed" }], /is "failed"/],
    ["needs-auth", [{ ...ce, status: "needs-auth" }], /is "needs-auth"/],
  ])("fails on %s", (_label, mcpServers, reason) => {
    const r = checkMcpInit({ mcpServers, tools }, session, []);
    expect(r.ok).toBe(false);
    expect(r.ok === false && r.reason).toMatch(reason);
  });

  it("a bot run allows StructuredOutput only, and only builtin plugins (S1 rows 2c, 4)", () => {
    // the exact init.tools S1 saw with --tools "" and --json-schema
    const s1 = ["StructuredOutput", ...tools];
    expect(
      checkMcpInit(
        { mcpServers: [ce], tools: s1, nonBuiltinPlugins: [] },
        session,
        BOT_ALLOWED_BUILTINS,
      ),
    ).toEqual({
      ok: true,
    });
    expect(
      checkMcpInit({ mcpServers: [ce], tools: [...s1, "Bash"] }, session, BOT_ALLOWED_BUILTINS),
    ).toEqual({ ok: false, reason: 'tools not allowed for a bot: "Bash"' });
    expect(
      checkMcpInit(
        { mcpServers: [ce], tools: s1, nonBuiltinPlugins: ["my-plugin"] },
        session,
        BOT_ALLOWED_BUILTINS,
      ),
    ).toEqual({ ok: false, reason: 'plugins not allowed for a bot: "my-plugin"' });
  });

  it("fails when any skill or slash command reached the run (a config-dir or plugin leak)", () => {
    const clean = { mcpServers: [ce], tools, skills: [], slashCommands: [], nonBuiltinPlugins: [] };
    expect(checkMcpInit(clean, session, [])).toEqual({ ok: true });
    expect(checkMcpInit({ ...clean, skills: ["ce-s1-canary"] }, session, [])).toEqual({
      ok: false,
      reason: 'skills not allowed for a bot: "ce-s1-canary"',
    });
    expect(checkMcpInit({ ...clean, slashCommands: ["review"] }, session, [])).toEqual({
      ok: false,
      reason: 'slash commands not allowed for a bot: "review"',
    });
  });

  it("checkNoToolInit (the Director): no MCP, only StructuredOutput, no skills, commands or plugins", () => {
    const clean = { mcpServers: [], tools: ["StructuredOutput"], skills: [], slashCommands: [] };
    expect(checkNoToolInit(clean)).toEqual({ ok: true });
    expect(checkNoToolInit({ ...clean, mcpServers: [ce] }).ok).toBe(false);
    expect(checkNoToolInit({ ...clean, tools: ["StructuredOutput", "Bash"] }).ok).toBe(false);
    expect(checkNoToolInit({ ...clean, skills: ["x"] }).ok).toBe(false);
    expect(checkNoToolInit({ ...clean, slashCommands: ["x"] }).ok).toBe(false);
    expect(checkNoToolInit({ ...clean, nonBuiltinPlugins: ["x"] }).ok).toBe(false);
  });

  it("fails on a built-in outside the allow list (WebFetch, Bash)", () => {
    for (const extra of ["WebFetch", "Bash"]) {
      const r = checkMcpInit({ mcpServers: [ce], tools: [...tools, extra] }, session, ["Read"]);
      expect(r).toEqual({ ok: false, reason: `tools not allowed for a bot: "${extra}"` });
    }
  });

  it("fails on a plugin's MCP tool and on a missing role tool", () => {
    const plugin = checkMcpInit(
      { mcpServers: [ce], tools: [...tools, "mcp__plugin_x__search"] },
      session,
      [],
    );
    expect(plugin).toEqual({ ok: false, reason: 'unexpected MCP tools: "mcp__plugin_x__search"' });
    const missing = checkMcpInit({ mcpServers: [ce], tools: ["mcp__ce__fs_read"] }, session, []);
    expect(missing).toEqual({ ok: false, reason: "MCP tools not loaded: mcp__ce__fs_write" });
  });

  it("clips names it did not choose", () => {
    const r = checkMcpInit(
      { mcpServers: [{ name: "x".repeat(500), status: "connected" }], tools },
      session,
      [],
    );
    expect(r.ok === false && r.reason.length).toBeLessThan(120);
  });
});
