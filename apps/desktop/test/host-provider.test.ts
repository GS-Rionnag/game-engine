import { describe, expect, it } from "vitest";
import { providerOptionsFor, type ResolvedAccount } from "../src/main/host-provider";

const account = (over: Partial<ResolvedAccount> = {}): ResolvedAccount => ({
  accountId: "acct-1",
  env: {},
  ...over,
});

describe("providerOptionsFor", () => {
  it("returns {} for no account (a plain provider keeps the process's own config dir)", () => {
    expect(providerOptionsFor(undefined)).toEqual({});
  });

  it("splits CLAUDE_CONFIG_DIR into configDir and removes it from env", () => {
    const opts = providerOptionsFor(
      account({ env: { CLAUDE_CONFIG_DIR: "C:\\acct\\one", FOO: "bar" } }),
    );
    expect(opts.configDir).toBe("C:\\acct\\one");
    expect(opts.env).toEqual({ FOO: "bar" });
  });

  it("splits a lowercase or mixed-case key too", () => {
    for (const key of ["claude_config_dir", "Claude_Config_Dir"]) {
      const opts = providerOptionsFor(account({ env: { [key]: "/a/b", KEEP: "1" } }));
      expect(opts.configDir).toBe("/a/b");
      expect(opts.env).toEqual({ KEEP: "1" });
    }
  });

  it("omits configDir for an empty or whitespace-only value but still removes the key", () => {
    for (const value of ["", "   ", "\t\n"]) {
      const opts = providerOptionsFor(account({ env: { CLAUDE_CONFIG_DIR: value, KEEP: "1" } }));
      expect(opts).not.toHaveProperty("configDir");
      expect(opts.env).toEqual({ KEEP: "1" });
    }
  });

  it("keeps other env keys with their case", () => {
    const env = { ANTHROPIC_API_KEY: "k", Path: "p", lower: "l" };
    expect(providerOptionsFor(account({ env })).env).toEqual(env);
  });

  it("maps binaryPath to executable", () => {
    expect(providerOptionsFor(account({ binaryPath: "C:\\bin\\claude.exe" })).executable).toBe(
      "C:\\bin\\claude.exe",
    );
    expect(providerOptionsFor(account())).not.toHaveProperty("executable");
  });

  it("does not mutate its input", () => {
    const input = account({ env: { CLAUDE_CONFIG_DIR: "/x", A: "1" }, binaryPath: "/bin/claude" });
    const snapshot = structuredClone(input);
    providerOptionsFor(input);
    expect(input).toEqual(snapshot);
  });
});
