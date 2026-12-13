import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  type AccountStatus,
  type ClaudeAccount,
  IpcChannels,
  type Settings,
  type SignInProgress,
} from "@ce/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ safeStorage: {} }));

import {
  type AccountsWiringDeps,
  createAccountsWiring,
  type WindowLike,
  type WiringEngine,
  type WiringFs,
} from "../src/main/accounts-wiring";
import type { SecretsStore } from "../src/main/secrets";
import { createSettingsStore } from "../src/main/settings-store";

const SENTINEL = "sk-SENTINEL-123";

const account: ClaudeAccount = {
  id: "work",
  driver: "claude",
  displayName: "Work",
  enabled: true,
  configDir: "/cfg/work",
  managedConfigDir: false,
  env: [{ name: "ANTHROPIC_API_KEY", sensitive: true, hasSecret: true }],
};

const signedIn: AccountStatus = { installed: true, loggedIn: true, checkedAt: 5 };

const tempDirs: string[] = [];
afterEach(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function settingsWith(partial: Partial<Settings>) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "ce-wiring-"));
  tempDirs.push(dir);
  const store = createSettingsStore(path.join(dir, "settings.json"));
  await store.update((s) => ({ ...s, ...partial }));
  return store;
}

function fakeSecrets(): SecretsStore {
  return {
    set: vi.fn(async () => undefined),
    get: vi.fn(async () => SENTINEL),
    has: vi.fn(async () => true),
    remove: vi.fn(async () => undefined),
    removeAll: vi.fn(async () => undefined),
    list: vi.fn(async () => []),
  };
}

function fakeFs(over: Partial<WiringFs> = {}): WiringFs {
  return {
    readdir: vi.fn(async (): Promise<string[]> => {
      throw new Error("ENOENT");
    }),
    exists: vi.fn(async () => false),
    readFile: vi.fn(async () => ""),
    realpath: vi.fn(async (p: string) => p),
    mkdir: vi.fn(async () => undefined),
    rm: vi.fn(async () => undefined),
    ...over,
  };
}

function fakeEngine(): WiringEngine {
  return {
    accountStatus: vi.fn<WiringEngine["accountStatus"]>(async () => signedIn),
    signIn: vi.fn<WiringEngine["signIn"]>(async () => undefined),
    signInCancel: vi.fn<WiringEngine["signInCancel"]>(),
    signOut: vi.fn<WiringEngine["signOut"]>(async () => ({ ok: true })),
    startBuild: vi.fn<WiringEngine["startBuild"]>(async () => ({ buildId: "b1", gameId: "g1" })),
  };
}

async function setup(over: Partial<AccountsWiringDeps> = {}, settings?: Partial<Settings>) {
  const engine = fakeEngine();
  const fs = fakeFs();
  const log = vi.fn();
  const wiring = createAccountsWiring({
    settings: await settingsWith(settings ?? { accounts: [account], defaultAccountId: "work" }),
    secrets: fakeSecrets(),
    secretsAvailable: () => true,
    engine,
    fs,
    env: {},
    homedir: "/home/u",
    userDataDir: "/userdata",
    getWindow: () => null,
    pickDir: async () => undefined,
    log,
    ...over,
  });
  return { wiring, engine, fs, log };
}

const validBuild = { prompt: "a game", worldId: "quillbarrow" };

describe("startBuild", () => {
  it("resolves the default account and forwards it with the crew size and critic panel", async () => {
    const { wiring, engine } = await setup();
    const result = await wiring.startBuild(validBuild);
    expect(result).toEqual({ buildId: "b1", gameId: "g1" });
    expect(engine.startBuild).toHaveBeenCalledWith(validBuild, {
      account: {
        accountId: "work",
        env: { ANTHROPIC_API_KEY: SENTINEL, CLAUDE_CONFIG_DIR: "/cfg/work" },
      },
      crew: "medium",
      criticPanel: "quick",
    });
  });

  it("resolves the account the payload names", async () => {
    const other: ClaudeAccount = { ...account, id: "other", displayName: "Other", env: [] };
    const { wiring, engine } = await setup(
      {},
      { accounts: [account, other], defaultAccountId: "work", crewSize: "small" },
    );
    await wiring.startBuild({ ...validBuild, accountId: "other" });
    expect(engine.startBuild).toHaveBeenCalledWith(
      { ...validBuild, accountId: "other" },
      {
        account: { accountId: "other", env: { CLAUDE_CONFIG_DIR: "/cfg/work" } },
        crew: "small",
        criticPanel: "quick",
      },
    );
  });

  it("rejects with the plain reason when the account is unavailable; no build starts", async () => {
    const off: ClaudeAccount = { ...account, enabled: false };
    const { wiring, engine } = await setup({}, { accounts: [off], defaultAccountId: undefined });
    await expect(wiring.startBuild({ ...validBuild, accountId: "work" })).rejects.toThrow(
      "Work is turned off in Settings",
    );
    expect(engine.startBuild).not.toHaveBeenCalled();
  });

  it("rejects when no default account exists", async () => {
    const { wiring, engine } = await setup({}, { accounts: [] });
    await expect(wiring.startBuild(validBuild)).rejects.toThrow("No default account is set");
    expect(engine.startBuild).not.toHaveBeenCalled();
  });

  it("rejects an invalid payload without resolving an account", async () => {
    const { wiring, engine } = await setup();
    await expect(wiring.startBuild({ prompt: " ", worldId: "quillbarrow" })).rejects.toThrow();
    await expect(wiring.startBuild({ prompt: "a", worldId: "../x" })).rejects.toThrow();
    expect(engine.startBuild).not.toHaveBeenCalled();
  });
});

describe("discovery status check", () => {
  it("asks the engine about the folder as CLAUDE_CONFIG_DIR", async () => {
    const home = path.resolve("/home-x");
    const dir = path.join(home, ".claude_work");
    const fs = fakeFs({
      readdir: vi.fn(async (p: string) => {
        if (p === home) return [".claude_work"];
        if (p === dir) return [];
        throw new Error("ENOENT");
      }),
      exists: vi.fn(async (p: string) => p === path.join(dir, "settings.json")),
    });
    const { wiring, engine } = await setup(
      { fs, homedir: home },
      { accounts: [], defaultAccountId: undefined },
    );
    const candidates = await wiring.store.rescan();
    expect(candidates.map((c) => c.configDir)).toEqual([dir]);
    expect(engine.accountStatus).toHaveBeenCalledWith({
      accountId: "discovery",
      env: { CLAUDE_CONFIG_DIR: dir },
    });
  });
});

describe("sendProgress", () => {
  const progress: SignInProgress = { id: "work", state: "starting" };

  function window(over: Partial<WindowLike> = {}) {
    const send = vi.fn();
    return { send, window: { isDestroyed: () => false, webContents: { send }, ...over } };
  }

  it("sends to the main window on the progress channel", async () => {
    const { send, window: w } = window();
    const { wiring } = await setup({ getWindow: () => w });
    wiring.sendProgress(progress);
    expect(send).toHaveBeenCalledWith(IpcChannels.accountsSignInProgress, progress);
  });

  it("does nothing without a window", async () => {
    const { wiring } = await setup({ getWindow: () => null });
    expect(() => wiring.sendProgress(progress)).not.toThrow();
  });

  it("skips a destroyed window", async () => {
    const { send, window: w } = window({ isDestroyed: () => true });
    const { wiring } = await setup({ getWindow: () => w });
    expect(() => wiring.sendProgress(progress)).not.toThrow();
    expect(send).not.toHaveBeenCalled();
  });

  it("swallows a send that throws", async () => {
    const throwing = {
      isDestroyed: () => false,
      webContents: {
        send: () => {
          throw new Error("Object has been destroyed");
        },
      },
    };
    const { wiring } = await setup({ getWindow: () => throwing });
    expect(() => wiring.sendProgress(progress)).not.toThrow();
  });
});

describe("ensureFirstRun", () => {
  it("seeds an inheriting account when nothing is found", async () => {
    const { wiring } = await setup({}, { accounts: [] });
    await wiring.ensureFirstRun();
    const { accounts, defaultAccountId } = await wiring.store.list();
    expect(accounts.map((a) => a.id)).toEqual(["claude-default"]);
    expect(defaultAccountId).toBe("claude-default");
  });

  it("catches a failure and logs one plain line", async () => {
    const fs = fakeFs();
    const settings = await settingsWith({ accounts: [] });
    vi.spyOn(settings, "update").mockRejectedValue(new Error(`EPERM ${SENTINEL} C:\\secret`));
    const { wiring, log } = await setup({ settings, fs });
    await expect(wiring.ensureFirstRun()).resolves.toBeUndefined();
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith("[accounts] first-run setup failed");
  });
});

describe("registerIpc", () => {
  it("registers the accounts handlers on the guarded handle", async () => {
    const { wiring } = await setup();
    const handle = vi.fn();
    wiring.registerIpc(handle);
    const channels = handle.mock.calls.map((c) => c[0]);
    expect(channels).toContain(IpcChannels.accountsList);
    expect(channels).toContain(IpcChannels.accountsSignIn);
    expect(channels).toContain(IpcChannels.accountsPickDir);
  });
});

describe("onChanged", () => {
  type Wiring = Awaited<ReturnType<typeof setup>>["wiring"];
  function handlers(wiring: Wiring) {
    const map = new Map<string, (payload: unknown) => unknown>();
    wiring.registerIpc((channel, handler) => map.set(channel, handler));
    return map;
  }

  it("fires with the account's id after an upsert, a remove and a sign-out", async () => {
    const { wiring } = await setup();
    const listener = vi.fn();
    wiring.onChanged(listener);
    const ipc = handlers(wiring);
    await ipc.get(IpcChannels.accountsUpsert)?.({
      account: {
        id: "work",
        driver: "claude",
        displayName: "Work",
        enabled: true,
        configDir: "/cfg/work",
        managedConfigDir: false,
        env: [],
      },
    });
    expect(listener).toHaveBeenLastCalledWith("work");
    await ipc.get(IpcChannels.accountsSignOut)?.({ id: "work" });
    expect(listener).toHaveBeenLastCalledWith("work");
    await ipc.get(IpcChannels.accountsRemove)?.({ id: "work", deleteManagedDir: false });
    expect(listener).toHaveBeenLastCalledWith("work");
    expect(listener).toHaveBeenCalledTimes(3);
  });

  it("stays quiet for reads and for a handler that throws", async () => {
    const { wiring } = await setup();
    const listener = vi.fn();
    wiring.onChanged(listener);
    const ipc = handlers(wiring);
    await ipc.get(IpcChannels.accountsList)?.(undefined);
    await expect(
      Promise.resolve().then(() => ipc.get(IpcChannels.accountsRemove)?.({ id: 5 })),
    ).rejects.toThrow();
    expect(listener).not.toHaveBeenCalled();
  });

  it("fires when a sign-in finishes, and after first-run seeding", async () => {
    const { wiring } = await setup({}, { accounts: [] });
    const listener = vi.fn();
    wiring.onChanged(listener);
    wiring.sendProgress({ id: "work", state: "waiting-for-browser" });
    expect(listener).not.toHaveBeenCalled();
    wiring.sendProgress({ id: "work", state: "signed-in" });
    expect(listener).toHaveBeenCalledWith("work");
    await wiring.ensureFirstRun();
    expect(listener).toHaveBeenLastCalledWith(undefined);
  });

  it("stays quiet at a launch that finds accounts already there (no startup probe)", async () => {
    const { wiring } = await setup();
    const listener = vi.fn();
    wiring.onChanged(listener);
    await wiring.ensureFirstRun();
    expect(listener).not.toHaveBeenCalled();
  });

  it("survives a throwing listener", async () => {
    const { wiring } = await setup();
    wiring.onChanged(() => {
      throw new Error("boom");
    });
    expect(() => wiring.sendProgress({ id: "work", state: "signed-in" })).not.toThrow();
  });
});
