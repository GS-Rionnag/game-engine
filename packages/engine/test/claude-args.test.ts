import { describe, expect, it } from "vitest";
import { buildClaudeArgs } from "../src/providers/claude/args";

const base = { jsonSchema: { type: "object" }, systemPrompt: "Be brief." };

function pair(args: string[], flag: string): string | undefined {
  const i = args.indexOf(flag);
  return i === -1 ? undefined : args[i + 1];
}

describe("buildClaudeArgs", () => {
  it("includes the required flags", () => {
    const args = buildClaudeArgs(base);
    expect(args).toContain("-p");
    expect(pair(args, "--output-format")).toBe("stream-json");
    expect(args).toContain("--verbose");
    expect(args).toContain("--include-partial-messages");
    expect(pair(args, "--json-schema")).toBe(JSON.stringify(base.jsonSchema));
    expect(pair(args, "--tools")).toBe("");
    expect(args).toContain("--strict-mcp-config");
    expect(pair(args, "--setting-sources")).toBe("");
    expect(args).toContain("--no-session-persistence");
    expect(pair(args, "--append-system-prompt")).toBe("Be brief.");
  });

  it("always disables slash commands and the dynamic system-prompt sections (R1 A2/A6)", () => {
    for (const opts of [base, { ...base, tools: ["Read"] }, { ...base, mcpConfigPath: "x.json" }]) {
      const args = buildClaudeArgs(opts);
      expect(args.filter((a) => a === "--disable-slash-commands")).toHaveLength(1);
      expect(args.filter((a) => a === "--exclude-dynamic-system-prompt-sections")).toHaveLength(1);
    }
  });

  it("always passes --no-session-persistence exactly once", () => {
    const combos = [
      base,
      { ...base, model: "x" },
      { ...base, tools: [] },
      { ...base, tools: ["Read", "Grep"] },
      { ...base, model: "x", tools: ["Read"] },
    ];
    for (const opts of combos) {
      const args = buildClaudeArgs(opts);
      expect(args.filter((a) => a === "--no-session-persistence")).toHaveLength(1);
    }
  });

  it("never passes --bare", () => {
    expect(buildClaudeArgs({ ...base, model: "x", tools: ["Read"] })).not.toContain("--bare");
  });

  it("adds --model only when given", () => {
    expect(buildClaudeArgs(base)).not.toContain("--model");
    expect(pair(buildClaudeArgs({ ...base, model: "x" }), "--model")).toBe("x");
  });

  it("joins tools with commas; empty list means no tools", () => {
    expect(pair(buildClaudeArgs({ ...base, tools: ["Read", "Grep"] }), "--tools")).toBe(
      "Read,Grep",
    );
    expect(pair(buildClaudeArgs({ ...base, tools: [] }), "--tools")).toBe("");
  });

  it("adds --max-turns and --max-budget-usd only when given", () => {
    const plain = buildClaudeArgs(base);
    expect(plain).not.toContain("--max-turns");
    expect(plain).not.toContain("--max-budget-usd");
    const args = buildClaudeArgs({ ...base, maxTurns: 12, maxBudgetUsd: 0.75 });
    expect(pair(args, "--max-turns")).toBe("12");
    expect(pair(args, "--max-budget-usd")).toBe("0.75");
    const onlyTurns = buildClaudeArgs({ ...base, maxTurns: 1 });
    expect(pair(onlyTurns, "--max-turns")).toBe("1");
    expect(onlyTurns).not.toContain("--max-budget-usd");
  });

  describe("bot run options", () => {
    const BOT_FLAGS = ["--plugin-dir", "--allowedTools", "--permission-mode", "--mcp-config"];

    it("emits none of them, and keeps the old defaults, when absent", () => {
      const args = buildClaudeArgs(base);
      for (const flag of BOT_FLAGS) expect(args).not.toContain(flag);
      expect(args.filter((a) => a === "--strict-mcp-config")).toHaveLength(1);
      expect(pair(args, "--setting-sources")).toBe("");
    });

    it("repeats --plugin-dir once per directory", () => {
      const args = buildClaudeArgs({ ...base, pluginDirs: ["kit/planner", "kit/shared dir"] });
      const at = args.flatMap((a, i) => (a === "--plugin-dir" ? [args[i + 1]] : []));
      expect(at).toEqual(["kit/planner", "kit/shared dir"]);
      expect(buildClaudeArgs({ ...base, pluginDirs: [] })).not.toContain("--plugin-dir");
    });

    it("joins allowed tools with commas into one value; an empty list emits nothing", () => {
      const args = buildClaudeArgs({
        ...base,
        allowedTools: ["Skill(planner:*)", "Read(//kit/**)"],
      });
      expect(pair(args, "--allowedTools")).toBe("Skill(planner:*),Read(//kit/**)");
      expect(buildClaudeArgs({ ...base, allowedTools: [] })).not.toContain("--allowedTools");
    });

    it("passes the permission mode", () => {
      expect(
        pair(buildClaudeArgs({ ...base, permissionMode: "dontAsk" }), "--permission-mode"),
      ).toBe("dontAsk");
    });

    it("passes --setting-sources as an explicit empty string argument (no shell, so no quoting)", () => {
      const args = buildClaudeArgs({ ...base, settingSources: "" });
      const i = args.indexOf("--setting-sources");
      expect(args.filter((a) => a === "--setting-sources")).toHaveLength(1);
      expect(args[i + 1]).toBe(""); // its own array element, not dropped and not '""'
      expect(args).not.toContain('""');
    });

    it("passes a non-empty setting-sources value as given", () => {
      expect(pair(buildClaudeArgs({ ...base, settingSources: "user" }), "--setting-sources")).toBe(
        "user",
      );
    });

    it("emits --strict-mcp-config once unless strictMcpConfig is false", () => {
      expect(
        buildClaudeArgs({ ...base, strictMcpConfig: true }).filter(
          (a) => a === "--strict-mcp-config",
        ),
      ).toHaveLength(1);
      expect(buildClaudeArgs({ ...base, strictMcpConfig: false })).not.toContain(
        "--strict-mcp-config",
      );
    });

    it("passes the MCP config file path, never its contents", () => {
      const args = buildClaudeArgs({ ...base, mcpConfigPath: "C:\\Temp\\ce mcp\\mcp.json" });
      expect(pair(args, "--mcp-config")).toBe("C:\\Temp\\ce mcp\\mcp.json");
      expect(args.filter((a) => a === "--mcp-config")).toHaveLength(1);
    });

    it("never passes --bare, whatever is set", () => {
      const args = buildClaudeArgs({
        ...base,
        tools: ["Skill", "Read"],
        pluginDirs: ["a"],
        allowedTools: ["Skill(a:*)"],
        permissionMode: "dontAsk",
        settingSources: "",
        strictMcpConfig: true,
        mcpConfigPath: "m.json",
      });
      expect(args).not.toContain("--bare");
      expect(pair(args, "--tools")).toBe("Skill,Read");
    });
  });
});
