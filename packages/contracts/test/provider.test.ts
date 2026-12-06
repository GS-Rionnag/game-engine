import { describe, expect, it } from "vitest";
import { z } from "zod";
import { type AgentRunRequest, PermissionMode, type ProviderInit } from "../src/provider";

describe("PermissionMode", () => {
  it("accepts exactly the modes `claude --permission-mode` lists", () => {
    for (const mode of ["acceptEdits", "auto", "bypassPermissions", "manual", "dontAsk", "plan"]) {
      expect(PermissionMode.safeParse(mode).success).toBe(true);
    }
  });

  it("rejects values the CLI does not accept (init reports `default`, the flag does not take it)", () => {
    for (const bad of ["default", "dontask", "", "yolo"]) {
      expect(PermissionMode.safeParse(bad).success).toBe(false);
    }
  });
});

describe("AgentRunRequest bot-run options (additive)", () => {
  it("is still satisfied by a request without any of them", () => {
    const req: AgentRunRequest<string> = {
      stage: "director",
      systemPrompt: "s",
      prompt: "p",
      output: z.string(),
    };
    expect(req.pluginDirs).toBeUndefined();
  });

  it("takes the bot stage and every bot-run option", () => {
    const seen: ProviderInit[] = [];
    const req: AgentRunRequest<string> = {
      stage: "bot",
      systemPrompt: "s",
      prompt: "p",
      output: z.string(),
      pluginDirs: ["studio-kit/plugins/planner"],
      allowedTools: ["Skill(planner:*)"],
      permissionMode: "dontAsk",
      settingSources: "",
      strictMcpConfig: true,
      mcpConfig: {
        servers: { consult: { type: "http", url: "http://127.0.0.1:1/mcp", headers: { A: "b" } } },
      },
      env: { X: "1" },
      onInit: (init) => seen.push(init),
    };
    req.onInit?.({ tools: [], skills: [], plugins: [], mcpServers: [{ name: "n", status: "ok" }] });
    expect(seen).toHaveLength(1);
  });
});
