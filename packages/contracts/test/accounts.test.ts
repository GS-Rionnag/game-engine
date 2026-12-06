import { describe, expect, it } from "vitest";
import {
  AccountId,
  AccountIdRequest,
  AccountRemoveRequest,
  ClaudeAccount,
  ClaudeAccountInput,
  EnvVar,
  EnvVarInput,
  EnvVarName,
  isDeniedAccountEnvName,
  SignInProgress,
} from "../src/accounts";

const account = {
  id: "work",
  driver: "claude" as const,
  displayName: "Work",
  enabled: true,
  managedConfigDir: false,
  env: [],
};

describe("AccountId", () => {
  it("accepts slugs and rejects anything else", () => {
    for (const ok of ["a", "work", "work-2", "0abc"])
      expect(AccountId.safeParse(ok).success).toBe(true);
    for (const bad of ["", "-a", "A", "a_b", "a/b", "..", "a".repeat(65)]) {
      expect(AccountId.safeParse(bad).success, bad).toBe(false);
    }
    expect(AccountId.safeParse("a".repeat(64)).success).toBe(true);
  });
});

describe("env var names", () => {
  it("denies dangerous names case-insensitively", () => {
    for (const bad of [
      "NODE_OPTIONS",
      "path",
      "Path",
      "PATHEXT",
      "SystemRoot",
      "COMSPEC",
      "CLAUDE_CONFIG_DIR",
      "Electron_Run_As_Node",
      "ELECTRON_X",
      "LD_PRELOAD",
      "dyld_insert_libraries",
    ]) {
      expect(isDeniedAccountEnvName(bad), bad).toBeTruthy();
      expect(EnvVarInput.safeParse({ name: bad, sensitive: false, value: "x" }).success, bad).toBe(
        false,
      );
    }
  });
  it("explains CLAUDE_CONFIG_DIR in plain words", () => {
    expect(isDeniedAccountEnvName("CLAUDE_CONFIG_DIR")).toBe("Use the config folder field instead");
  });
  it("allows ANTHROPIC_* and CLAUDE_CODE_USE_*", () => {
    expect(isDeniedAccountEnvName("ANTHROPIC_API_KEY")).toBeUndefined();
    expect(isDeniedAccountEnvName("CLAUDE_CODE_USE_BEDROCK")).toBeUndefined();
    expect(
      EnvVarInput.safeParse({ name: "ANTHROPIC_API_KEY", sensitive: true, value: "k" }).success,
    ).toBe(true);
  });
  it("checks the name shape", () => {
    expect(EnvVarName.safeParse("1A").success).toBe(false);
    expect(EnvVarName.safeParse("A B").success).toBe(false);
    expect(EnvVarName.safeParse("_A1").success).toBe(true);
  });
});

describe("EnvVar", () => {
  it("never carries a value when sensitive", () => {
    expect(EnvVar.safeParse({ name: "K", sensitive: true, value: "s" }).success).toBe(false);
    expect(EnvVar.safeParse({ name: "K", sensitive: true, hasSecret: true }).success).toBe(true);
    expect(EnvVar.safeParse({ name: "K", sensitive: false, value: "v" }).success).toBe(true);
  });
  it("hasSecret only means something when sensitive", () => {
    expect(EnvVar.safeParse({ name: "K", sensitive: false, hasSecret: true }).success).toBe(false);
  });
  it("rejects unknown keys and oversized values", () => {
    expect(EnvVar.safeParse({ name: "K", sensitive: false, extra: 1 }).success).toBe(false);
    expect(EnvVar.safeParse({ name: "K", sensitive: false, value: "x".repeat(8193) }).success).toBe(
      false,
    );
  });
});

describe("EnvVarInput", () => {
  it("supports replace, keep and clear", () => {
    expect(EnvVarInput.safeParse({ name: "K", sensitive: true, value: "new" }).success).toBe(true);
    expect(EnvVarInput.safeParse({ name: "K", sensitive: true }).success).toBe(true);
    expect(EnvVarInput.safeParse({ name: "K", sensitive: true, clear: true }).success).toBe(true);
    expect(
      EnvVarInput.safeParse({ name: "K", sensitive: true, value: "x".repeat(8193) }).success,
    ).toBe(false);
  });
});

describe("ClaudeAccount", () => {
  it("parses a minimal account", () => {
    expect(ClaudeAccount.safeParse(account).success).toBe(true);
  });
  it("trims displayName and rejects blank", () => {
    expect(ClaudeAccount.parse({ ...account, displayName: "  Work  " }).displayName).toBe("Work");
    expect(ClaudeAccount.safeParse({ ...account, displayName: "   " }).success).toBe(false);
    expect(ClaudeAccount.safeParse({ ...account, displayName: "x".repeat(61) }).success).toBe(
      false,
    );
  });
  it("rejects an empty configDir or binaryPath", () => {
    expect(ClaudeAccount.safeParse({ ...account, configDir: "" }).success).toBe(false);
    expect(ClaudeAccount.safeParse({ ...account, binaryPath: "" }).success).toBe(false);
    expect(ClaudeAccount.safeParse({ ...account, configDir: "C:/x" }).success).toBe(true);
  });
  it("rejects duplicate env names case-insensitively", () => {
    const env = [
      { name: "FOO", sensitive: false, value: "1" },
      { name: "foo", sensitive: false, value: "2" },
    ];
    expect(ClaudeAccount.safeParse({ ...account, env }).success).toBe(false);
    expect(ClaudeAccountInput.safeParse({ ...account, env }).success).toBe(false);
  });
  it("enforces the deny list inside env and at most 64 vars", () => {
    const env = [{ name: "PATH", sensitive: false, value: "1" }];
    expect(ClaudeAccount.safeParse({ ...account, env }).success).toBe(false);
    const many = Array.from({ length: 65 }, (_, i) => ({
      name: `V${i}`,
      sensitive: false,
      value: "1",
    }));
    expect(ClaudeAccount.safeParse({ ...account, env: many }).success).toBe(false);
  });
  it("rejects a wrong driver", () => {
    expect(ClaudeAccount.safeParse({ ...account, driver: "codex" }).success).toBe(false);
  });
});

describe("requests and progress", () => {
  it("SignInProgress url must be a URL", () => {
    expect(
      SignInProgress.safeParse({ id: "work", state: "waiting-for-browser", url: "not a url" })
        .success,
    ).toBe(false);
    expect(
      SignInProgress.safeParse({
        id: "work",
        state: "waiting-for-browser",
        url: "https://claude.ai/x",
      }).success,
    ).toBe(true);
    expect(SignInProgress.safeParse({ id: "work", state: "bogus" }).success).toBe(false);
  });
  it("AccountRemoveRequest and AccountIdRequest validate ids", () => {
    expect(AccountRemoveRequest.safeParse({ id: "work", deleteManagedDir: true }).success).toBe(
      true,
    );
    expect(AccountRemoveRequest.safeParse({ id: "work" }).success).toBe(false);
    expect(AccountIdRequest.safeParse({ id: "../x" }).success).toBe(false);
  });
});
