import { describe, expect, it } from "vitest";
import { HostCommand, HostMessage } from "../src/main/host-protocol";

const account = { accountId: "work", env: { FOO: "bar" } };
const status = { installed: true, checkedAt: 1 };

describe("HostCommand", () => {
  it("the legacy start and answers commands are gone (R5)", () => {
    expect(
      HostCommand.safeParse({ kind: "start", buildId: "b1", prompt: "a", worldId: "w" }).success,
    ).toBe(false);
    expect(HostCommand.safeParse({ kind: "answers", buildId: "b1", answers: [] }).success).toBe(
      false,
    );
  });

  const start = {
    kind: "studioStart",
    requestId: "r1",
    buildId: "b1",
    prompt: "a game",
    worldId: "w",
  };

  it("parses start without an account", () => {
    expect(HostCommand.safeParse(start).success).toBe(true);
  });

  it("parses start with an account", () => {
    const r = HostCommand.safeParse({
      ...start,
      account: { ...account, binaryPath: "C:\\bin\\claude.exe" },
    });
    expect(r.success).toBe(true);
  });

  it("rejects a bad env name", () => {
    const r = HostCommand.safeParse({
      ...start,
      account: { accountId: "work", env: { "BAD NAME": "x" } },
    });
    expect(r.success).toBe(false);
  });

  it("bounds the number of env entries at 96", () => {
    const env = (n: number) =>
      Object.fromEntries(Array.from({ length: n }, (_, i) => [`V${i}`, "x"]));
    const ok = HostCommand.safeParse({ ...start, account: { accountId: "work", env: env(96) } });
    const bad = HostCommand.safeParse({ ...start, account: { accountId: "work", env: env(97) } });
    expect(ok.success).toBe(true);
    expect(bad.success).toBe(false);
  });

  it("round-trips the account commands", () => {
    const cmds = [
      { kind: "accountStatus", requestId: "r1", account },
      { kind: "signIn", requestId: "r2", method: "claudeai", account },
      { kind: "signInCancel", accountId: "work" },
      { kind: "signOut", requestId: "r3", account },
    ];
    for (const cmd of cmds) expect(HostCommand.parse(cmd)).toEqual(cmd);
  });

  it("parses a customer chat message, with or without a bot tag", () => {
    const msg = { kind: "message", buildId: "b1", text: "make it faster" };
    expect(HostCommand.parse(msg)).toEqual(msg);
    const tagged = { ...msg, botId: "scribe-2" };
    expect(HostCommand.parse(tagged)).toEqual(tagged);
  });

  it("rejects blank or over-long message text and a bad botId", () => {
    const msg = { kind: "message", buildId: "b1", text: "hi" };
    expect(HostCommand.safeParse({ ...msg, text: "   " }).success).toBe(false);
    expect(HostCommand.safeParse({ ...msg, text: "" }).success).toBe(false);
    expect(HostCommand.safeParse({ ...msg, text: "x".repeat(2001) }).success).toBe(false);
    expect(HostCommand.safeParse({ ...msg, botId: "Bad Id" }).success).toBe(false);
    expect(HostCommand.safeParse({ ...msg, extra: 1 }).success).toBe(false);
  });

  it("parses a Claude usage command (with its account) and a Codex one (without)", () => {
    const claude = { kind: "usage", requestId: "u1", provider: "claude", account };
    const codex = { kind: "usage", requestId: "u2", provider: "codex" };
    expect(HostCommand.parse(claude)).toEqual(claude);
    expect(HostCommand.parse(codex)).toEqual(codex);
  });

  it("rejects malformed usage commands", () => {
    const usage = { kind: "usage", requestId: "u1" };
    const bad = [
      { ...usage, provider: "claude" }, // no account
      { ...usage, provider: "codex", account }, // codex takes none
      { ...usage, provider: "gemini" },
      { ...usage, provider: "codex", extra: 1 },
      { kind: "usage", provider: "codex" }, // no requestId
    ];
    for (const cmd of bad) expect(HostCommand.safeParse(cmd).success).toBe(false);
  });

  it("rejects signIn with an unknown method", () => {
    const r = HostCommand.safeParse({
      kind: "signIn",
      requestId: "r2",
      method: "magic",
      account,
    });
    expect(r.success).toBe(false);
  });
});

describe("HostMessage", () => {
  it("round-trips the account replies", () => {
    const msgs = [
      { kind: "accountStatus", requestId: "r1", status },
      {
        kind: "signInProgress",
        requestId: "r2",
        progress: { id: "work", state: "waiting-for-browser", url: "https://claude.ai/login" },
      },
      { kind: "signOutResult", requestId: "r3", ok: false, error: "not implemented" },
      { kind: "signOutResult", requestId: "r3", ok: true },
    ];
    for (const msg of msgs) expect(HostMessage.parse(msg)).toEqual(msg);
  });

  describe("usageResult", () => {
    const window = {
      id: "five_hour",
      kind: "session",
      label: "Session",
      usedPercent: 42,
      resetsAt: 1_800_000_000_000,
      windowMins: 300,
    };
    const full = { checkedAt: 5, windows: [window], plan: "max", resetCredits: 2 };
    const msg = (result: unknown) => ({ kind: "usageResult", requestId: "u1", result });

    it("round-trips numbers-only results, including an unavailable one", () => {
      const results = [
        full,
        { checkedAt: 5, windows: [] },
        { checkedAt: 5, windows: [], unavailable: { reason: "signed-out", message: "Sign in." } },
      ];
      for (const result of results) expect(HostMessage.parse(msg(result))).toEqual(msg(result));
    });

    it("rejects anything that is not a probe result field", () => {
      const extras = [
        { ...full, accountId: "work" },
        { ...full, env: { SECRET: "x" } },
        { ...full, stale: true },
        { ...full, windows: [{ ...window, env: "x" }] },
      ];
      for (const result of extras) expect(HostMessage.safeParse(msg(result)).success).toBe(false);
      expect(HostMessage.safeParse({ ...msg(full), env: {} }).success).toBe(false);
    });

    it("holds the contract's rules: valid windows, unique ids, no live windows when unavailable", () => {
      const bad = [
        { checkedAt: 5, windows: [{ ...window, usedPercent: 101 }] },
        { checkedAt: 5, windows: [window, window] },
        { checkedAt: 5, windows: [window], unavailable: { reason: "probe-failed" } },
        { checkedAt: 5, windows: [], unavailable: { reason: "bogus" } },
      ];
      for (const result of bad) expect(HostMessage.safeParse(msg(result)).success).toBe(false);
    });
  });

  it("rejects extra keys such as env", () => {
    const r = HostMessage.safeParse({
      kind: "accountStatus",
      requestId: "r1",
      status,
      env: { SECRET: "x" },
    });
    expect(r.success).toBe(false);
  });
});
