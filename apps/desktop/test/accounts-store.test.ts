import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { inspect } from "node:util";
import type { AccountStatus, ClaudeAccountInput } from "@ce/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ safeStorage: {} }));

import type { FoundCandidate } from "../src/main/account-discovery";
import {
  type AccountsFs,
  AccountUnavailableError,
  createAccountsStore,
} from "../src/main/accounts-store";
import { hostEnv } from "../src/main/host-env";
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

// Every test runs with console spied: whatever the store logs (warnings on rollback or cleanup
// failures included) must never contain a secret value.
const LOG_METHODS = ["log", "info", "warn", "error", "debug"] as const;
let logged: string[] = [];

const render = (arg: unknown): string =>
  arg instanceof Error
    ? `${arg.stack ?? ""} ${arg.message} ${JSON.stringify(arg)}`
    : typeof arg === "string"
      ? arg
      : inspect(arg, { depth: 10 });

beforeEach(() => {
  logged = [];
  for (const method of LOG_METHODS) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      logged.push(args.map(render).join(" "));
    });
  }
});

afterEach(async () => {
  for (const line of logged) {
    expect(line).not.toContain(SECRET);
    expect(line).not.toContain(SECRET_2);
  }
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
    // A disabled account can't stay the default.
    expect(defaultAccountId).toBe("home");
  });

  it("moves the default to the next enabled account when the default is turned off", async () => {
    const { store } = await setup();
    await store.upsert(input());
    await store.upsert(input({ id: "off", configDir: HOME_DIR, enabled: false }));
    await store.upsert(input({ id: "home", configDir: HOME_DIR }));
    await store.upsert(input({ enabled: false }));
    expect((await store.list()).defaultAccountId).toBe("home");
    expect((await store.resolveAccountEnv(undefined)).accountId).toBe("home");

    // Turning a non-default account back on leaves the default alone.
    await store.upsert(input());
    expect((await store.list()).defaultAccountId).toBe("home");
  });

  it("leaves no default when the last enabled account is turned off, and takes one when turned on", async () => {
    const { store } = await setup();
    await store.upsert(input());
    await store.upsert(input({ id: "off", configDir: HOME_DIR, enabled: false }));
    await store.upsert(input({ enabled: false }));
    expect((await store.list()).defaultAccountId).toBeUndefined();
    await expect(store.resolveAccountEnv(undefined)).rejects.toBeInstanceOf(
      AccountUnavailableError,
    );
    await store.upsert(input({ id: "off", configDir: HOME_DIR, enabled: true }));
    expect((await store.list()).defaultAccountId).toBe("off");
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

  it("creates no managed folder when the settings write fails", async () => {
    const { store, settings, fs, secrets } = await setup();
    vi.spyOn(settings, "update").mockRejectedValue(new Error("disk full"));
    const err = await store
      .upsert(
        input({
          id: "fresh",
          configDir: undefined,
          managedConfigDir: true,
          env: [{ name: "API_KEY", sensitive: true, value: SECRET }],
        }),
      )
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(fs.mkdir).not.toHaveBeenCalled();
    expect(fs.made).toEqual([]);
    expect(await secrets.has("fresh", "API_KEY")).toBe(false);
  });

  it("undoes the whole save when the managed folder can't be created", async () => {
    const { store, fs, secrets, settingsFile } = await setup();
    await store.upsert(input());
    const before = await readFile(settingsFile, "utf8");
    vi.mocked(fs.mkdir).mockRejectedValueOnce(new Error("EACCES"));
    const err = await store
      .upsert(
        input({
          id: "fresh",
          configDir: undefined,
          managedConfigDir: true,
          env: [{ name: "API_KEY", sensitive: true, value: SECRET }],
        }),
      )
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toMatch(/folder/i);
    expect(String(err) + JSON.stringify(err)).not.toContain(SECRET);
    expect(await readFile(settingsFile, "utf8")).toBe(before);
    expect((await store.list()).accounts.map((a) => a.id)).toEqual(["work"]);
    expect(await secrets.has("fresh", "API_KEY")).toBe(false);
  });

  it("rejects Windows device names as ids, writing nothing", async () => {
    const { store, fs, secretFiles } = await setup();
    for (const id of ["con", "nul", "prn", "aux", "com1", "com9", "lpt1", "lpt9"]) {
      const err = await store
        .upsert(
          input({
            id,
            configDir: undefined,
            managedConfigDir: true,
            env: [{ name: "API_KEY", sensitive: true, value: SECRET }],
          }),
        )
        .catch((e: unknown) => e);
      expect(err, id).toBeInstanceOf(Error);
      expect((err as Error).message, id).toMatch(/reserved/i);
    }
    expect(fs.made).toEqual([]);
    expect(await secretFiles()).toEqual([]);
    expect((await store.list()).accounts).toEqual([]);
    // Names that only start like one are fine.
    await store.upsert(input({ id: "console" }));
    await store.upsert(input({ id: "com10", configDir: HOME_DIR }));
    expect((await store.list()).accounts.map((a) => a.id)).toEqual(["console", "com10"]);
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

  it("runs a remove and an upsert of the same id one after the other", async () => {
    const { store, secrets } = await setup();
    await store.upsert(input({ env: [{ name: "API_KEY", sensitive: true, value: SECRET }] }));
    const removing = store.remove("work", { deleteManagedDir: true });
    const readding = store.upsert(
      input({ env: [{ name: "API_KEY", sensitive: true, value: SECRET_2 }] }),
    );
    await Promise.all([removing, readding]);
    // The remove's secret cleanup ran before the upsert wrote, not after.
    expect(await secrets.get("work", "API_KEY")).toBe(SECRET_2);
    expect((await store.list()).accounts.map((a) => a.id)).toEqual(["work"]);
    expect((await store.resolveAccountEnv("work")).env.API_KEY).toBe(SECRET_2);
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
    await expect(store.ensureFirstRun()).resolves.toBe(true);
    const { accounts, defaultAccountId } = await store.list();
    expect(accounts.map((a) => [a.id, a.configDir, a.managedConfigDir])).toEqual([
      ["claude-work", WORK_DIR, false],
      ["claude-old", path.join(FAKE_HOME, ".claude_old"), false],
    ]);
    expect(defaultAccountId).toBe("claude-work");
    // Runs only while there are no accounts.
    await expect(store.ensureFirstRun()).resolves.toBe(false);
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
    await expect(store.ensureFirstRun()).resolves.toBe(false);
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

describe("accounts store: list during first run", () => {
  /** A discovery whose `find` waits until the test releases it (or fails it). */
  function gate() {
    let release!: (c: FoundCandidate[]) => void;
    let fail!: (e: Error) => void;
    const found = new Promise<FoundCandidate[]>((res, rej) => {
      release = res;
      fail = rej;
    });
    // `find` runs a microtask after `ensureFirstRun`, so a failure can land before anyone awaits it.
    found.catch(() => undefined);
    return { found, release, fail };
  }

  it("waits for an in-flight first run and returns the seeded accounts", async () => {
    const { store, discovery } = await setup();
    const g = gate();
    discovery.find.mockImplementation(() => g.found);
    const seeding = store.ensureFirstRun();
    let listed = false;
    const list = store.list().then((r) => {
      listed = true;
      return r;
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(listed).toBe(false);
    g.release([{ configDir: WORK_DIR, displayName: "Claude Work", source: "scan" }]);
    await seeding;
    const { accounts, defaultAccountId } = await list;
    expect(accounts.map((a) => a.id)).toEqual(["claude-default"]);
    expect(defaultAccountId).toBe("claude-default");
  });

  it("still resolves after a failed first run, with what is stored", async () => {
    const { store, discovery } = await setup();
    const g = gate();
    discovery.find.mockImplementation(() => g.found);
    const seeding = store.ensureFirstRun().then(
      () => "ok",
      (e: Error) => e.message,
    );
    const list = store.list();
    g.fail(new Error("discovery broke"));
    await expect(seeding).resolves.toBe("discovery broke");
    await expect(list).resolves.toEqual({ accounts: [] });
    await expect(store.list()).resolves.toEqual({ accounts: [] });
  });

  it("resolves at once when no first run is in flight", async () => {
    const { store, discovery } = await setup();
    await expect(store.list()).resolves.toEqual({ accounts: [] });
    expect(discovery.find).not.toHaveBeenCalled();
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

  it("a packaged build's gated env keeps the account's binaryPath despite CE_CLAUDE_PATH", async () => {
    const env = hostEnv({ CE_CLAUDE_PATH: "fake-claude.mjs" }, { packaged: true, worldsDir: "/w" });
    const { store } = await setup({ env });
    const binaryPath = path.join(FAKE_HOME, "claude.exe");
    await store.upsert(input({ binaryPath }));
    expect((await store.resolveAccountEnv("work")).binaryPath).toBe(binaryPath);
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

  it("waits for a pending save, so it never sees a secret that is then rolled back", async () => {
    const { store, secrets } = await setup();
    await store.upsert(input({ env: [{ name: "A_KEY", sensitive: true, value: SECRET }] }));
    const realSet = secrets.set.bind(secrets);
    let reachedB!: () => void;
    const atB = new Promise<void>((r) => {
      reachedB = r;
    });
    let failB!: () => void;
    const gate = new Promise<void>((r) => {
      failB = r;
    });
    vi.spyOn(secrets, "set").mockImplementation(async (id, name, value) => {
      if (name === "B_KEY") {
        reachedB();
        await gate;
        throw new Error("disk full");
      }
      return realSet(id, name, value);
    });
    const saving = store
      .upsert(
        input({
          env: [
            { name: "A_KEY", sensitive: true, value: SECRET_2 },
            { name: "B_KEY", sensitive: true, value: SECRET_2 },
          ],
        }),
      )
      .catch((e: unknown) => e);
    await atB; // A_KEY now holds the new value, about to be rolled back.
    const resolving = store.resolveAccountEnv("work");
    failB();
    expect(await saving).toBeInstanceOf(Error);
    expect((await resolving).env).toEqual({ A_KEY: SECRET, CLAUDE_CONFIG_DIR: WORK_DIR });
  });

  it("logs failures without ever logging a value", async () => {
    const { store, secrets } = await setup();
    await store.upsert(input({ env: [{ name: "A_KEY", sensitive: true, value: SECRET }] }));
    const realSet = secrets.set.bind(secrets);
    vi.spyOn(secrets, "set").mockImplementation(async (id, name, value) => {
      if (name === "B_KEY" || value === SECRET) throw new Error(`write failed: ${value}`);
      return realSet(id, name, value);
    });
    vi.spyOn(secrets, "list").mockRejectedValue(new Error(`list failed: ${SECRET}`));
    // The rollback of A_KEY fails too, so the store warns about it.
    await store
      .upsert(
        input({
          env: [
            { name: "A_KEY", sensitive: true, value: SECRET_2 },
            { name: "B_KEY", sensitive: true, value: SECRET_2 },
          ],
        }),
      )
      .catch(() => undefined);
    // The post-save cleanup fails, so the store warns again.
    await store.upsert(input({ env: [{ name: "A_KEY", sensitive: true }] }));
    vi.spyOn(secrets, "removeAll").mockRejectedValue(new Error(`rm failed: ${SECRET}`));
    await store.remove("work", { deleteManagedDir: false });
    expect(logged.length).toBeGreaterThanOrEqual(3);
    // The afterEach guard checks every line for both secret values.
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
