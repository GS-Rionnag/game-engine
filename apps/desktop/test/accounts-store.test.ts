import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { AccountStatus, ClaudeAccountInput } from "@ce/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ safeStorage: {} }));

import type { FoundCandidate } from "../src/main/account-discovery";
import {
  type AccountsFs,
  AccountUnavailableError,
  createAccountsStore,
} from "../src/main/accounts-store";
import { type Cipher, createSecretsStore } from "../src/main/secrets";
import { createSettingsStore } from "../src/main/settings-store";

const SECRET = "sk-test-not-a-real-key-41c9";
const SECRET_2 = "sk-test-replacement-88d2";

/** Reversible "encryption" so the files never hold the plaintext. */
function fakeCipher(): Cipher & { available: boolean } {
  return {
    available: true,
    isAvailable() {
      return this.available;
    },
    encrypt: (plain) => Buffer.from(Buffer.from(plain, "utf8").map((b) => b ^ 0x5a)),
    decrypt: (blob) => Buffer.from(blob.map((b) => b ^ 0x5a)).toString("utf8"),
  };
}

/** Records directory operations; nothing reaches the real filesystem. */
function fakeFs(): AccountsFs & { made: string[]; removed: string[] } {
  const made: string[] = [];
  const removed: string[] = [];
  return {
    made,
    removed,
    mkdir: vi.fn(async (p: string) => {
      made.push(p);
    }),
    rm: vi.fn(async (p: string) => {
      removed.push(p);
    }),
  };
}

const signedIn: AccountStatus = { installed: true, loggedIn: true, checkedAt: 1 };
const signedOut: AccountStatus = { installed: true, loggedIn: false, checkedAt: 1 };

// Fake paths: absolute, never created (the fs is fake and discovery is injected).
const FAKE_HOME = path.join(os.tmpdir(), "ce-fake-home-never-created");
const WORK_DIR = path.join(FAKE_HOME, ".claude_work");
const HOME_DIR = path.join(FAKE_HOME, ".claude");
const USER_DATA = path.join(os.tmpdir(), "ce-fake-userdata-never-created");

type Setup = {
  candidates?: FoundCandidate[];
  statuses?: Record<string, AccountStatus>;
  env?: Record<string, string | undefined>;
};

const tempDirs: string[] = [];

async function setup(opts: Setup = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "ce-accounts-"));
  tempDirs.push(dir);
  const settingsFile = path.join(dir, "settings.json");
  const secretsDir = path.join(dir, "secrets");
  const settings = createSettingsStore(settingsFile);
  const cipher = fakeCipher();
  const secrets = createSecretsStore(secretsDir, cipher);
  const fs = fakeFs();
  const discovery = {
    find: vi.fn(async () => opts.candidates ?? []),
    statusOf: vi.fn(async (d: string) => opts.statuses?.[d] ?? signedOut),
  };
  const store = createAccountsStore({
    settings,
    secrets,
    secretsAvailable: () => cipher.isAvailable(),
    discovery,
    userDataDir: USER_DATA,
    fs,
    env: opts.env ?? {},
    homedir: FAKE_HOME,
  });
  const secretFiles = async () => readdir(secretsDir).catch(() => []);
  return { store, settings, secrets, cipher, fs, discovery, settingsFile, secretFiles };
}

const input = (over: Partial<ClaudeAccountInput> = {}): ClaudeAccountInput => ({
  id: "work",
  driver: "claude",
  displayName: "Work",
  enabled: true,
  configDir: WORK_DIR,
  managedConfigDir: false,
  env: [],
  ...over,
});

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe("accounts store: upsert", () => {
  it("creates an account, stores a secret write-only, and lists it without the value", async () => {
    const { store, secrets, settingsFile } = await setup();
    const saved = await store.upsert(
      input({
        env: [
          { name: "ANTHROPIC_API_KEY", sensitive: true, value: SECRET },
          { name: "FOO", sensitive: false, value: "bar" },
        ],
      }),
    );
    expect(saved.env).toEqual([
      { name: "ANTHROPIC_API_KEY", sensitive: true, hasSecret: true },
      { name: "FOO", sensitive: false, value: "bar" },
    ]);
    expect(await secrets.get("work", "ANTHROPIC_API_KEY")).toBe(SECRET);
    const listed = await store.list();
    expect(listed).toEqual({ accounts: [saved], defaultAccountId: "work" });
    expect(JSON.stringify(listed)).not.toContain(SECRET);
    expect(await readFile(settingsFile, "utf8")).not.toContain(SECRET);
  });

  it("updates an existing account in place", async () => {
    const { store } = await setup();
    await store.upsert(input());
    await store.upsert(input({ id: "home", displayName: "Home", configDir: HOME_DIR }));
    await store.upsert(input({ displayName: "Work 2", enabled: false }));
    const { accounts, defaultAccountId } = await store.list();
    expect(accounts.map((a) => [a.id, a.displayName, a.enabled])).toEqual([
      ["work", "Work 2", false],
      ["home", "Home", true],
    ]);
    expect(defaultAccountId).toBe("work");
  });

  it("keeps the saved secret when the value is omitted, replaces it when given, clears it on clear", async () => {
    const { store, secrets } = await setup();
    await store.upsert(input({ env: [{ name: "API_KEY", sensitive: true, value: SECRET }] }));

    const kept = await store.upsert(input({ env: [{ name: "API_KEY", sensitive: true }] }));
    expect(kept.env).toEqual([{ name: "API_KEY", sensitive: true, hasSecret: true }]);
    expect(await secrets.get("work", "API_KEY")).toBe(SECRET);

    await store.upsert(input({ env: [{ name: "API_KEY", sensitive: true, value: SECRET_2 }] }));
    expect(await secrets.get("work", "API_KEY")).toBe(SECRET_2);

    const cleared = await store.upsert(
      input({ env: [{ name: "API_KEY", sensitive: true, clear: true }] }),
    );
    expect(cleared.env).toEqual([{ name: "API_KEY", sensitive: true, hasSecret: false }]);
    expect(await secrets.has("work", "API_KEY")).toBe(false);
  });

  it("removes the secret of a var that is dropped or turned non-sensitive", async () => {
    const { store, secrets } = await setup();
    await store.upsert(
      input({
        env: [
          { name: "A_KEY", sensitive: true, value: SECRET },
          { name: "B_KEY", sensitive: true, value: SECRET_2 },
        ],
      }),
    );
    await store.upsert(input({ env: [{ name: "B_KEY", sensitive: false, value: "plain" }] }));
    expect(await secrets.list("work")).toEqual([]);
  });

  it("refuses a sensitive value when secrets are unavailable and writes nothing", async () => {
    const { store, cipher, settingsFile, secretFiles } = await setup();
    await store.upsert(input({ id: "home", configDir: HOME_DIR }));
    const before = await readFile(settingsFile, "utf8");
    cipher.available = false;
    const err = await store
      .upsert(
        input({
          env: [
            { name: "FOO", sensitive: false, value: "bar" },
            { name: "API_KEY", sensitive: true, value: SECRET },
          ],
        }),
      )
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toMatch(/secure storage/i);
    expect(JSON.stringify(err)).not.toContain(SECRET);
    expect(String(err)).not.toContain(SECRET);
    expect(await readFile(settingsFile, "utf8")).toBe(before);
    expect(await secretFiles()).toEqual([]);
  });

  it("puts earlier secrets back when a later one fails mid-save, leaving settings unchanged", async () => {
    const { store, secrets, settingsFile } = await setup();
    await store.upsert(input({ env: [{ name: "A_KEY", sensitive: true, value: SECRET }] }));
    const before = await readFile(settingsFile, "utf8");
    const realSet = secrets.set.bind(secrets);
    vi.spyOn(secrets, "set").mockImplementation(async (id, name, value) => {
      if (name === "B_KEY") throw new Error("disk full");
      return realSet(id, name, value);
    });
    const err = await store
      .upsert(
        input({
          env: [
            { name: "A_KEY", sensitive: true, value: SECRET_2 },
            { name: "B_KEY", sensitive: true, value: SECRET_2 },
          ],
        }),
      )
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(JSON.stringify(err) + String(err)).not.toContain(SECRET_2);
    expect(await secrets.get("work", "A_KEY")).toBe(SECRET);
    expect(await secrets.has("work", "B_KEY")).toBe(false);
    expect(await readFile(settingsFile, "utf8")).toBe(before);
  });

  it("rejects invalid input with an error that never quotes a secret", async () => {
    const { store } = await setup();
    const bad = [
      input({ env: [{ name: "PATH", sensitive: true, value: SECRET }] }),
      input({
        env: [
          { name: "API_KEY", sensitive: true, value: SECRET },
          { name: "api_key", sensitive: true, value: SECRET },
        ],
      }),
      input({ env: [{ name: "API_KEY", sensitive: true, value: SECRET, clear: true }] }),
      input({ configDir: "relative/dir", env: [{ name: "K", sensitive: true, value: SECRET }] }),
      { ...input(), extra: SECRET } as unknown as ClaudeAccountInput,
    ];
    for (const payload of bad) {
      const err = await store.upsert(payload).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(Error);
      expect(JSON.stringify(err)).not.toContain(SECRET);
      expect(String(err)).not.toContain(SECRET);
      expect((err as Error).stack ?? "").not.toContain(SECRET);
    }
    expect((await store.list()).accounts).toEqual([]);
  });

  it("creates <userData>/accounts/<id>/claude for a new managed account", async () => {
    const { store, fs } = await setup();
    const saved = await store.upsert(
      input({ id: "fresh", configDir: undefined, managedConfigDir: true }),
    );
    const managed = path.join(USER_DATA, "accounts", "fresh", "claude");
    expect(saved).toMatchObject({ configDir: managed, managedConfigDir: true });
    expect(fs.made).toEqual([managed]);
  });

  it("never marks a chosen external folder as managed", async () => {
    const { store } = await setup();
    const err = await store
      .upsert(input({ configDir: WORK_DIR, managedConfigDir: true }))
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect((await store.list()).accounts).toEqual([]);
  });
});

describe("accounts store: remove and default", () => {
  it("never deletes an external folder, but removes its secrets", async () => {
    const { store, fs, secrets } = await setup();
    await store.upsert(input({ env: [{ name: "API_KEY", sensitive: true, value: SECRET }] }));
    await store.remove("work", { deleteManagedDir: true });
    expect(fs.removed).toEqual([]);
    expect(await secrets.list("work")).toEqual([]);
    expect(await store.list()).toEqual({ accounts: [] });
  });

  it("deletes a managed folder only with deleteManagedDir", async () => {
    const { store, fs } = await setup();
    await store.upsert(input({ id: "keep", configDir: undefined, managedConfigDir: true }));
    await store.upsert(input({ id: "drop", configDir: undefined, managedConfigDir: true }));
    await store.remove("keep", { deleteManagedDir: false });
    expect(fs.removed).toEqual([]);
    await store.remove("drop", { deleteManagedDir: true });
    expect(fs.removed).toEqual([path.join(USER_DATA, "accounts", "drop")]);
    expect((await store.list()).accounts).toEqual([]);
  });

  it("deletes only the app's own folder even if a stored account claims another as managed", async () => {
    const { store, settings, fs } = await setup();
    await settings.update((s) => ({
      ...s,
      accounts: [
        {
          id: "tampered",
          driver: "claude",
          displayName: "Tampered",
          enabled: true,
          configDir: WORK_DIR,
          managedConfigDir: true,
          env: [],
        },
      ],
    }));
    await store.remove("tampered", { deleteManagedDir: true });
    expect(fs.removed).toEqual([]);
  });

  it("moves the default to the next enabled account when the default is removed", async () => {
    const { store } = await setup();
    await store.upsert(input());
    await store.upsert(input({ id: "off", configDir: HOME_DIR, enabled: false }));
    await store.upsert(input({ id: "home", configDir: HOME_DIR }));
    await store.remove("work", { deleteManagedDir: false });
    expect((await store.list()).defaultAccountId).toBe("home");
  });

  it("sets the default only to a known, enabled account", async () => {
    const { store } = await setup();
    await store.upsert(input());
    await store.upsert(input({ id: "home", configDir: HOME_DIR }));
    await store.upsert(input({ id: "off", configDir: HOME_DIR, enabled: false }));
    await store.setDefault("home");
    expect((await store.list()).defaultAccountId).toBe("home");
    await expect(store.setDefault("missing")).rejects.toThrow();
    await expect(store.setDefault("off")).rejects.toThrow();
    expect((await store.list()).defaultAccountId).toBe("home");
  });

  it("rejects removing an unknown account", async () => {
    const { store } = await setup();
    await expect(store.remove("nope", { deleteManagedDir: true })).rejects.toThrow();
  });
});

describe("accounts store: discovery", () => {
  const candidates: FoundCandidate[] = [
    { configDir: HOME_DIR, displayName: "Claude", source: "home" },
    { configDir: WORK_DIR, displayName: "Claude Work", source: "scan" },
    {
      configDir: path.join(FAKE_HOME, ".claude_old"),
      displayName: "Claude Old",
      source: "scan",
    },
  ];

  it("first run adds signed-in candidates only and picks the first as default", async () => {
    const { store, discovery } = await setup({
      candidates,
      statuses: { [WORK_DIR]: signedIn, [path.join(FAKE_HOME, ".claude_old")]: signedIn },
    });
    await store.ensureFirstRun();
    const { accounts, defaultAccountId } = await store.list();
    expect(accounts.map((a) => [a.id, a.configDir, a.managedConfigDir])).toEqual([
      ["claude-work", WORK_DIR, false],
      ["claude-old", path.join(FAKE_HOME, ".claude_old"), false],
    ]);
    expect(defaultAccountId).toBe("claude-work");
    // Runs only while there are no accounts.
    await store.ensureFirstRun();
    expect(discovery.find).toHaveBeenCalledTimes(1);
  });

  it("first run with nothing signed in seeds claude-default that inherits", async () => {
    const { store } = await setup({ candidates });
    await store.ensureFirstRun();
    const { accounts, defaultAccountId } = await store.list();
    expect(accounts).toEqual([expect.objectContaining({ id: "claude-default" })]);
    expect(accounts[0]?.configDir).toBeUndefined();
    expect(defaultAccountId).toBe("claude-default");
  });

  it("first run does nothing when accounts already exist", async () => {
    const { store, discovery } = await setup({ candidates });
    await store.upsert(input());
    await store.ensureFirstRun();
    expect(discovery.find).not.toHaveBeenCalled();
  });

  it("rescan flags candidates already added, including the inherited ~/.claude", async () => {
    const { store } = await setup({ candidates, statuses: { [WORK_DIR]: signedIn } });
    await store.upsert(input({ configDir: `${WORK_DIR}${path.sep}` }));
    await store.upsert(input({ id: "inherit", configDir: undefined }));
    const found = await store.rescan();
    expect(found.map((c) => [c.configDir, c.alreadyAdded])).toEqual([
      [HOME_DIR, true],
      [WORK_DIR, true],
      [path.join(FAKE_HOME, ".claude_old"), false],
    ]);
    expect(found[1]?.status).toEqual(signedIn);
  });
});

describe("accounts store: resolveAccountEnv", () => {
  it("resolves the default with decrypted secrets and the account's config dir", async () => {
    const { store } = await setup({ env: { CLAUDE_CONFIG_DIR: HOME_DIR } });
    await store.upsert(
      input({
        binaryPath: path.join(FAKE_HOME, "bin", "claude.exe"),
        env: [
          { name: "ANTHROPIC_API_KEY", sensitive: true, value: SECRET },
          { name: "FOO", sensitive: false, value: "bar" },
          { name: "EMPTY_SECRET", sensitive: true },
          { name: "NO_VALUE", sensitive: false },
        ],
      }),
    );
    expect(await store.resolveAccountEnv(undefined)).toEqual({
      accountId: "work",
      binaryPath: path.join(FAKE_HOME, "bin", "claude.exe"),
      env: { ANTHROPIC_API_KEY: SECRET, FOO: "bar", CLAUDE_CONFIG_DIR: WORK_DIR },
    });
  });

  it("an inheriting account sends the app's non-empty CLAUDE_CONFIG_DIR, else none", async () => {
    const inheriting = input({ configDir: undefined });
    const a = await setup({ env: { CLAUDE_CONFIG_DIR: HOME_DIR } });
    await a.store.upsert(inheriting);
    expect((await a.store.resolveAccountEnv("work")).env).toEqual({
      CLAUDE_CONFIG_DIR: HOME_DIR,
    });
    const b = await setup({ env: { CLAUDE_CONFIG_DIR: "" } });
    await b.store.upsert(inheriting);
    expect((await b.store.resolveAccountEnv("work")).env).toEqual({});
  });

  it("CE_CLAUDE_PATH overrides the account's binaryPath", async () => {
    const { store } = await setup({ env: { CE_CLAUDE_PATH: "fake-claude.mjs" } });
    await store.upsert(input({ binaryPath: path.join(FAKE_HOME, "claude.exe") }));
    expect((await store.resolveAccountEnv("work")).binaryPath).toBeUndefined();
  });

  it("a disabled, unknown or missing default account is a typed account error", async () => {
    const { store } = await setup();
    await expect(store.resolveAccountEnv(undefined)).rejects.toMatchObject({ reason: "account" });
    await store.upsert(input({ enabled: false }));
    const err = await store.resolveAccountEnv("work").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AccountUnavailableError);
    expect(err).toMatchObject({ reason: "account" });
    await expect(store.resolveAccountEnv("ghost")).rejects.toBeInstanceOf(AccountUnavailableError);
  });

  it("a saved secret that can't be read is an account error that names the var, not the value", async () => {
    const { store, secrets } = await setup();
    await store.upsert(input({ env: [{ name: "API_KEY", sensitive: true, value: SECRET }] }));
    await secrets.remove("work", "API_KEY");
    const err = await store.resolveAccountEnv("work").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AccountUnavailableError);
    expect((err as Error).message).toContain("API_KEY");
    expect(JSON.stringify(err)).not.toContain(SECRET);
  });
});
