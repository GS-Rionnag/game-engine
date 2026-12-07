/** WO12.W3: the startup check fails loudly on anything but exactly `ce`, connected, with exactly the role's tools. */
import { describe, expect, it } from "vitest";
import { checkMcpInit } from "../../src/mcp/init-check";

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
