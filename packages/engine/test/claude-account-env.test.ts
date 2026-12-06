import { describe, expect, it } from "vitest";
import { mergeAccountEnv } from "../src/providers/claude/account-env";

const isWin = process.platform === "win32";
const base = { PATH: "/usr/bin", HOME: "/home/me", LANG: "en_US.UTF-8" };

describe("mergeAccountEnv", () => {
  it("adds account variables on top of the base env", () => {
    const out = mergeAccountEnv(base, { env: { MY_PROXY_TOKEN: "t1" } });
    expect(out).toMatchObject({ ...base, MY_PROXY_TOKEN: "t1" });
  });

  it("does not mutate the base env", () => {
    const input = { ...base, ANTHROPIC_API_KEY: "from-process" };
    const copy = { ...input };
    mergeAccountEnv(input, { env: { X: "1" }, configDir: "/cfg" });
    expect(input).toEqual(copy);
  });

  it("lets an account value override a base value", () => {
    const out = mergeAccountEnv(base, { env: { LANG: "de_DE.UTF-8" } });
    expect(out.LANG).toBe("de_DE.UTF-8");
  });

  it("drops denied names without throwing, whatever their case", () => {
    const out = mergeAccountEnv(base, {
      env: {
        Path: "/evil",
        electron_run_as_node: "1",
        NODE_OPTIONS: "--require evil.js",
        LD_PRELOAD: "/evil.so",
        dyld_insert_libraries: "/evil.dylib",
        SystemRoot: "C:\\evil",
        COMSPEC: "evil.exe",
        PATHEXT: ".evil",
        CLAUDE_CONFIG_DIR: "/from-env-field",
        KEPT: "yes",
      },
    });
    const names = Object.keys(out).map((k) => k.toUpperCase());
    for (const banned of [
      "ELECTRON_RUN_AS_NODE",
      "NODE_OPTIONS",
      "LD_PRELOAD",
      "DYLD_INSERT_LIBRARIES",
      "SYSTEMROOT",
      "COMSPEC",
      "PATHEXT",
      "CLAUDE_CONFIG_DIR",
    ]) {
      expect(names).not.toContain(banned);
    }
    expect(out.PATH).toBe("/usr/bin");
    expect(out.Path).toBeUndefined();
    expect(out.KEPT).toBe("yes");
  });

  it("strips ANTHROPIC_* and CLAUDE_CODE_USE_* that came in through the base env", () => {
    const out = mergeAccountEnv(
      {
        ...base,
        ANTHROPIC_API_KEY: "sk-from-process",
        anthropic_base_url: "http://evil.example",
        CLAUDE_CODE_USE_BEDROCK: "1",
      },
      { env: {} },
    );
    expect(Object.keys(out).filter((k) => /^(anthropic_|claude_code_use_)/i.test(k))).toEqual([]);
    expect(out).toMatchObject(base);
  });

  it("keeps ANTHROPIC_* and CLAUDE_CODE_USE_* that the account sets itself", () => {
    const out = mergeAccountEnv(
      { ...base, ANTHROPIC_API_KEY: "sk-from-process" },
      { env: { ANTHROPIC_API_KEY: "sk-account", CLAUDE_CODE_USE_VERTEX: "1" } },
    );
    expect(out.ANTHROPIC_API_KEY).toBe("sk-account");
    expect(out.CLAUDE_CODE_USE_VERTEX).toBe("1");
  });

  it("sets CLAUDE_CONFIG_DIR from a non-empty configDir, replacing the base value", () => {
    const out = mergeAccountEnv(
      { ...base, CLAUDE_CONFIG_DIR: "/process/dir" },
      { env: {}, configDir: "/acct/dir" },
    );
    expect(out.CLAUDE_CONFIG_DIR).toBe("/acct/dir");
  });

  it.each([
    ["undefined", undefined],
    ["an empty string", ""],
  ])("removes CLAUDE_CONFIG_DIR entirely when configDir is %s", (_label, configDir) => {
    const withBase = mergeAccountEnv(
      { ...base, CLAUDE_CONFIG_DIR: "/process/dir" },
      {
        env: {},
        ...(configDir !== undefined && { configDir }),
      },
    );
    expect(Object.keys(withBase).map((k) => k.toUpperCase())).not.toContain("CLAUDE_CONFIG_DIR");
    const without = mergeAccountEnv(base, { env: {}, configDir: configDir ?? "" });
    expect("CLAUDE_CONFIG_DIR" in without).toBe(false);
  });

  it.runIf(isWin)("leaves one key when names differ only in case (Windows)", () => {
    const out = mergeAccountEnv(
      { ...base, Http_Proxy: "http://old" },
      { env: { HTTP_PROXY: "http://new", http_proxy: "http://newest" } },
    );
    const matches = Object.entries(out).filter(([k]) => k.toUpperCase() === "HTTP_PROXY");
    expect(matches).toHaveLength(1);
    expect(matches[0]?.[1]).toBe("http://newest");
  });

  it.runIf(isWin)("lets an account value replace a base key of a different case (Windows)", () => {
    const out = mergeAccountEnv({ ...base, Lang: "en" }, { env: { LANG: "de" } });
    expect(Object.entries(out).filter(([k]) => k.toUpperCase() === "LANG")).toEqual([
      ["LANG", "de"],
    ]);
  });

  it.runIf(!isWin)("treats names that differ only in case as different names (POSIX)", () => {
    const out = mergeAccountEnv(base, { env: { lang: "de" } });
    expect(out.LANG).toBe("en_US.UTF-8");
    expect(out.lang).toBe("de");
  });
});
