import {
  type AccountStatus,
  type ClaudeAccount,
  type ClaudeAccountInput,
  IpcChannels,
  type SignInProgress,
} from "@ce/contracts";
import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ safeStorage: {} }));

import {
  type AccountsEngine,
  type AccountsIpcDeps,
  registerAccountsIpc,
} from "../src/main/accounts-ipc";
import { type AccountsStore, AccountUnavailableError } from "../src/main/accounts-store";

const SENTINEL = "sk-SENTINEL-123";

type Resolved = Awaited<ReturnType<AccountsStore["resolveAccountEnv"]>>;

const resolved: Resolved = {
  accountId: "work",
  binaryPath: "C:\\bin\\claude.exe",
  env: { ANTHROPIC_API_KEY: SENTINEL, CLAUDE_CONFIG_DIR: "C:\\cfg" },
};

const account: ClaudeAccount = {
  id: "work",
  driver: "claude",
  displayName: "Work",
  enabled: true,
  managedConfigDir: false,
  env: [{ name: "ANTHROPIC_API_KEY", sensitive: true, hasSecret: true }],
};

const input: ClaudeAccountInput = {
  id: "work",
  driver: "claude",
  displayName: "Work",
  enabled: true,
  managedConfigDir: false,
  env: [{ name: "ANTHROPIC_API_KEY", sensitive: true, value: SENTINEL }],
};

const okStatus: AccountStatus = { installed: true, loggedIn: true, checkedAt: 5 };

function setup(over: Partial<AccountsIpcDeps> = {}) {
  const handlers = new Map<string, (payload: unknown) => unknown>();
  const handle = vi.fn((channel: string, handler: (payload: unknown) => unknown) => {
    handlers.set(channel, handler);
  });
  const store = {
    list: vi.fn(async () => ({ accounts: [account], defaultAccountId: "work" })),
    upsert: vi.fn(async (_a: ClaudeAccountInput) => account),
    remove: vi.fn(async () => undefined),
    setDefault: vi.fn(async () => undefined),
    rescan: vi.fn(async () => []),
    ensureFirstRun: vi.fn(async () => undefined),
    resolveAccountEnv: vi.fn(async () => resolved),
  } satisfies AccountsStore;
  const engine = {
    accountStatus: vi.fn<AccountsEngine["accountStatus"]>(async () => okStatus),
    signIn: vi.fn<AccountsEngine["signIn"]>(async () => undefined),
    signInCancel: vi.fn<AccountsEngine["signInCancel"]>(),
    signOut: vi.fn<AccountsEngine["signOut"]>(async () => ({ ok: true })),
  } satisfies AccountsEngine;
  const sendProgress = vi.fn();
  const pickDir = vi.fn(async (): Promise<string | undefined> => "C:\\picked");
  registerAccountsIpc({ handle, store, engine, pickDir, sendProgress, ...over });
  const call = async (channel: string, payload?: unknown): Promise<unknown> => {
    const handler = handlers.get(channel);
    if (!handler) throw new Error(`no handler for ${channel}`);
    return await handler(payload);
  };
  return { handlers, handle, store, engine, sendProgress, pickDir, call };
}

const CHANNELS = [
  IpcChannels.accountsList,
  IpcChannels.accountsUpsert,
  IpcChannels.accountsRemove,
  IpcChannels.accountsSetDefault,
  IpcChannels.accountsStatus,
  IpcChannels.accountsSignIn,
  IpcChannels.accountsSignInCancel,
  IpcChannels.accountsSignOut,
  IpcChannels.accountsPickDir,
  IpcChannels.accountsRescan,
];

describe("registerAccountsIpc", () => {
  it("registers every accounts channel exactly once", () => {
    const { handle } = setup();
    const registered = handle.mock.calls.map(([channel]) => channel);
    expect([...registered].sort()).toEqual([...CHANNELS].sort());
    expect(new Set(registered).size).toBe(registered.length);
  });

  it("rejects invalid payloads on every channel that takes one", async () => {
    const { call, store, engine, sendProgress } = setup();
    const bad: [string, unknown][] = [
      [IpcChannels.accountsUpsert, undefined],
      [IpcChannels.accountsUpsert, { account: { id: "Bad Id" } }],
      [IpcChannels.accountsRemove, { id: "work" }],
      [IpcChannels.accountsRemove, { id: "../x", deleteManagedDir: false }],
      [IpcChannels.accountsSetDefault, { id: "" }],
      [IpcChannels.accountsSetDefault, null],
      [IpcChannels.accountsStatus, { id: 7 }],
      [IpcChannels.accountsSignIn, { id: "work", method: "password" }],
      [IpcChannels.accountsSignIn, { id: "work" }],
      [IpcChannels.accountsSignInCancel, "work"],
      [IpcChannels.accountsSignOut, {}],
    ];
    for (const [channel, payload] of bad) {
      await expect(Promise.resolve().then(() => call(channel, payload))).rejects.toThrow(Error);
    }
    expect(store.upsert).not.toHaveBeenCalled();
    expect(store.remove).not.toHaveBeenCalled();
    expect(store.setDefault).not.toHaveBeenCalled();
    expect(store.resolveAccountEnv).not.toHaveBeenCalled();
    expect(engine.signIn).not.toHaveBeenCalled();
    expect(engine.signInCancel).not.toHaveBeenCalled();
    expect(engine.signOut).not.toHaveBeenCalled();
    expect(sendProgress).not.toHaveBeenCalled();
  });

  it("an invalid payload's error never quotes a value", async () => {
    const { call } = setup();
    const err = await Promise.resolve()
      .then(() =>
        call(IpcChannels.accountsUpsert, {
          account: {
            ...input,
            id: "Bad Id",
            env: [{ name: "PATH", sensitive: true, value: SENTINEL }],
          },
        }),
      )
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(String((err as Error).message)).not.toContain(SENTINEL);
  });

  it("list, upsert, remove, set-default, rescan and pick-dir go through the store", async () => {
    const { call, store, pickDir } = setup();
    expect(await call(IpcChannels.accountsList)).toEqual({
      accounts: [account],
      defaultAccountId: "work",
    });
    expect(await call(IpcChannels.accountsUpsert, { account: input })).toEqual(account);
    expect(store.upsert).toHaveBeenCalledWith(input);
    expect(await call(IpcChannels.accountsRemove, { id: "work", deleteManagedDir: true })).toBe(
      undefined,
    );
    expect(store.remove).toHaveBeenCalledWith("work", { deleteManagedDir: true });
    expect(await call(IpcChannels.accountsSetDefault, { id: "work" })).toBe(undefined);
    expect(store.setDefault).toHaveBeenCalledWith("work");
    expect(await call(IpcChannels.accountsRescan)).toEqual({ candidates: [] });
    expect(await call(IpcChannels.accountsPickDir)).toEqual({ path: "C:\\picked" });
    pickDir.mockResolvedValueOnce(undefined);
    expect(await call(IpcChannels.accountsPickDir)).toEqual({});
  });

  it("store rejections of list-less mutations reach the caller", async () => {
    const { call, store } = setup();
    store.setDefault.mockRejectedValueOnce(new Error("That account doesn't exist"));
    await expect(call(IpcChannels.accountsSetDefault, { id: "gone" })).rejects.toThrow(
      "That account doesn't exist",
    );
  });

  describe("status", () => {
    it("resolves the account, then asks the engine about it", async () => {
      const { call, store, engine } = setup();
      expect(await call(IpcChannels.accountsStatus, { id: "work" })).toEqual(okStatus);
      expect(store.resolveAccountEnv).toHaveBeenCalledWith("work");
      expect(engine.accountStatus).toHaveBeenCalledWith(resolved);
    });

    it("answers an unavailable account with its message, not a missing CLI", async () => {
      const { call, store, engine } = setup();
      store.resolveAccountEnv.mockRejectedValueOnce(
        new AccountUnavailableError("Work is turned off in Settings"),
      );
      const before = Date.now();
      const status = (await call(IpcChannels.accountsStatus, { id: "work" })) as AccountStatus;
      expect(status).toMatchObject({ installed: true, error: "Work is turned off in Settings" });
      expect(status.checkedAt).toBeGreaterThanOrEqual(before);
      expect(engine.accountStatus).not.toHaveBeenCalled();
    });

    it("turns any other failure into a generic error string", async () => {
      const { call, engine } = setup();
      engine.accountStatus.mockRejectedValueOnce(new Error(`boom ${SENTINEL}`));
      const status = (await call(IpcChannels.accountsStatus, { id: "work" })) as AccountStatus;
      expect(typeof status.error).toBe("string");
      expect(JSON.stringify(status)).not.toContain(SENTINEL);
    });
  });

  describe("sign-in", () => {
    it("returns before the engine's sign-in settles and forwards its progress", async () => {
      let finish: () => void = () => undefined;
      const { call, engine, sendProgress } = setup();
      engine.signIn.mockImplementationOnce(
        (_account, _method, onProgress) =>
          new Promise<void>((resolve) => {
            onProgress({ id: "work", state: "waiting-for-browser", url: "https://claude.com/x" });
            finish = () => {
              onProgress({ id: "work", state: "signed-in" });
              resolve();
            };
          }),
      );
      const out = await call(IpcChannels.accountsSignIn, { id: "work", method: "claudeai" });
      expect(out).toBe(undefined);
      expect(engine.signIn).toHaveBeenCalledWith(resolved, "claudeai", expect.any(Function));
      expect(sendProgress.mock.calls.map(([p]) => p)).toEqual([
        { id: "work", state: "waiting-for-browser", url: "https://claude.com/x" },
      ]);
      finish();
      await Promise.resolve();
      expect(sendProgress).toHaveBeenLastCalledWith({ id: "work", state: "signed-in" });
    });

    it("reports one failed progress when the account can't be resolved", async () => {
      const { call, store, engine, sendProgress } = setup();
      store.resolveAccountEnv.mockRejectedValueOnce(
        new AccountUnavailableError("That account doesn't exist anymore"),
      );
      const out = await call(IpcChannels.accountsSignIn, { id: "work", method: "sso" });
      expect(out).toBe(undefined);
      expect(sendProgress).toHaveBeenCalledTimes(1);
      expect(sendProgress).toHaveBeenCalledWith({
        id: "work",
        state: "failed",
        error: "That account doesn't exist anymore",
      });
      expect(engine.signIn).not.toHaveBeenCalled();
    });

    it("reports a failed progress when the engine rejects, without its message", async () => {
      const { call, engine, sendProgress } = setup();
      engine.signIn.mockRejectedValueOnce(new Error(`spawn failed ${SENTINEL}`));
      await call(IpcChannels.accountsSignIn, { id: "work", method: "console" });
      await new Promise((r) => setTimeout(r, 0));
      expect(sendProgress).toHaveBeenCalledTimes(1);
      const progress = sendProgress.mock.calls[0]?.[0] as SignInProgress;
      expect(progress).toMatchObject({ id: "work", state: "failed" });
      expect(JSON.stringify(progress)).not.toContain(SENTINEL);
    });

    it("survives an engine whose sign-in throws synchronously", async () => {
      const { call, engine, sendProgress } = setup();
      engine.signIn.mockImplementationOnce(() => {
        throw new Error("sync boom");
      });
      expect(await call(IpcChannels.accountsSignIn, { id: "work", method: "claudeai" })).toBe(
        undefined,
      );
      await new Promise((r) => setTimeout(r, 0));
      expect(sendProgress).toHaveBeenCalledTimes(1);
      expect(sendProgress).toHaveBeenCalledWith(expect.objectContaining({ state: "failed" }));
    });
  });

  it("sign-in-cancel tells the engine which account to stop", async () => {
    const { call, engine } = setup();
    expect(await call(IpcChannels.accountsSignInCancel, { id: "work" })).toBe(undefined);
    expect(engine.signInCancel).toHaveBeenCalledWith("work");
  });

  describe("sign-out", () => {
    it("resolves the account and signs it out", async () => {
      const { call, engine } = setup();
      expect(await call(IpcChannels.accountsSignOut, { id: "work" })).toEqual({ ok: true });
      expect(engine.signOut).toHaveBeenCalledWith(resolved);
    });

    it("passes the engine's failure message through", async () => {
      const { call, engine } = setup();
      engine.signOut.mockResolvedValueOnce({ ok: false, error: "Not signed in" });
      expect(await call(IpcChannels.accountsSignOut, { id: "work" })).toEqual({
        ok: false,
        error: "Not signed in",
      });
    });

    it("answers ok:false with the message when the account can't be resolved", async () => {
      const { call, store, engine } = setup();
      store.resolveAccountEnv.mockRejectedValueOnce(
        new AccountUnavailableError("Work is turned off in Settings"),
      );
      expect(await call(IpcChannels.accountsSignOut, { id: "work" })).toEqual({
        ok: false,
        error: "Work is turned off in Settings",
      });
      expect(engine.signOut).not.toHaveBeenCalled();
    });

    it("answers ok:false when the engine throws", async () => {
      const { call, engine } = setup();
      engine.signOut.mockRejectedValueOnce(new Error(`boom ${SENTINEL}`));
      const out = await call(IpcChannels.accountsSignOut, { id: "work" });
      expect(out).toMatchObject({ ok: false });
      expect(JSON.stringify(out)).not.toContain(SENTINEL);
    });
  });

  it("no response or progress carries a resolved env value", async () => {
    const leaky = { env: resolved.env, ...okStatus };
    const { call, engine, store, sendProgress } = setup();
    // A misbehaving engine or store that echoes the resolved account is stripped to the contract.
    engine.accountStatus.mockResolvedValue(leaky);
    engine.signOut.mockResolvedValue({ ok: true, env: resolved.env } as { ok: boolean });
    engine.signIn.mockImplementation(async (_a, _m, onProgress) => {
      onProgress({ id: "work", state: "starting", env: resolved.env } as SignInProgress);
    });
    store.upsert.mockResolvedValue({ ...account, env: resolved.env } as unknown as ClaudeAccount);
    const responses: unknown[] = [
      await call(IpcChannels.accountsList),
      await call(IpcChannels.accountsStatus, { id: "work" }),
      await call(IpcChannels.accountsSignIn, { id: "work", method: "claudeai" }),
      await call(IpcChannels.accountsSignInCancel, { id: "work" }),
      await call(IpcChannels.accountsSignOut, { id: "work" }),
      await call(IpcChannels.accountsPickDir),
      await call(IpcChannels.accountsRescan),
      await call(IpcChannels.accountsRemove, { id: "work", deleteManagedDir: false }),
      await call(IpcChannels.accountsSetDefault, { id: "work" }),
      await call(IpcChannels.accountsUpsert, { account: input }).catch((e: unknown) => e),
    ];
    await new Promise((r) => setTimeout(r, 0));
    for (const r of responses) {
      expect(JSON.stringify(r instanceof Error ? r.message : r) ?? "").not.toContain(SENTINEL);
    }
    expect(sendProgress).toHaveBeenCalled();
    expect(JSON.stringify(sendProgress.mock.calls)).not.toContain(SENTINEL);
  });
});
