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
});
