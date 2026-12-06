import os from "node:os";
import path from "node:path";
import {
  type AccountCandidate,
  AccountId,
  type AccountStatus,
  type AccountsListResponse,
  ClaudeAccount,
  ClaudeAccountInput,
  type EnvVar,
} from "@ce/contracts";
import type { z } from "zod";
import { type FoundCandidate, firstRunAccounts, withStatus } from "./account-discovery";
import type { HostCommand } from "./host-protocol";
import { isWindowsDeviceName, type SecretsStore, SecretsUnavailableError } from "./secrets";
import type { SettingsStore } from "./settings-store";

/** What main sends the engine host for one spawn. Secrets included: never log or emit it. */
type ResolvedAccount = Extract<HostCommand, { kind: "accountStatus" }>["account"];

/** The only directory operations the store performs, injected so tests never touch disk. */
export interface AccountsFs {
  mkdir(dir: string, opts: { recursive: true }): Promise<unknown>;
  rm(target: string, opts: { recursive: true; force: true }): Promise<void>;
}

interface AccountsDiscovery {
  find(): Promise<FoundCandidate[]>;
  statusOf(configDir: string, signal?: AbortSignal): Promise<AccountStatus>;
}

export interface AccountsStoreDeps {
  settings: SettingsStore;
  secrets: SecretsStore;
  /** Whether secret values can be encrypted now (the cipher's `isAvailable`). */
  secretsAvailable?: () => boolean;
  discovery: AccountsDiscovery;
  userDataDir: string;
  fs: AccountsFs;
  /** The app's own environment (default `process.env`): `CLAUDE_CONFIG_DIR`, `CE_CLAUDE_PATH`. */
  env?: Record<string, string | undefined>;
  /** Default `os.homedir()`; only used to tell which folder an inheriting account reads. */
  homedir?: string;
}

export interface AccountsStore {
  list(): Promise<AccountsListResponse>;
  upsert(input: ClaudeAccountInput): Promise<ClaudeAccount>;
  remove(id: string, opts: { deleteManagedDir: boolean }): Promise<void>;
  setDefault(id: string): Promise<void>;
  /** Every discovered folder with its status, flagged when an account already uses it. */
  rescan(): Promise<AccountCandidate[]>;
  /** Seeds accounts from discovery, only while settings hold none. Resolves true only if it added accounts. */
  ensureFirstRun(): Promise<boolean>;
  /**
   * The account (`id`, else the default) resolved for the host. The only place secret values leave
   * the store: never log the result. A missing, unknown or disabled account throws
   * `AccountUnavailableError`.
   */
  resolveAccountEnv(id: string | undefined): Promise<ResolvedAccount>;
}

/** The account can't run a build or a CLI command; maps to `build.failed` with `reason: "account"`. */
export class AccountUnavailableError extends Error {
  readonly reason = "account" as const;
  constructor(message: string) {
    super(message);
    this.name = "AccountUnavailableError";
  }
}

/** Plain-words rejection of an upsert / remove / set-default request. Never quotes a value. */
class AccountRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AccountRequestError";
  }
}

const CONFIG_DIR = "CLAUDE_CONFIG_DIR";

/** Where and why the payload failed, without any value (it may hold a secret). */
function issuesOf(error: z.ZodError): string {
  return error.issues
    .slice(0, 5)
    .map((i) => `${i.path.length > 0 ? i.path.join(".") : "account"}: ${i.message}`)
    .join("; ");
}

/** Env lookup that is case-insensitive on Windows; empty counts as unset. */
function envValue(env: Record<string, string | undefined>, name: string): string | undefined {
  const key =
    process.platform === "win32"
      ? Object.keys(env).find((k) => k.toUpperCase() === name)
      : name in env
        ? name
        : undefined;
  const v = key === undefined ? undefined : env[key];
  return v === undefined || v === "" ? undefined : v;
}

/** A folder as written, without trailing separators. */
function cleanDir(dir: string): string {
  let p = path.normalize(dir);
  const root = path.parse(p).root;
  while (p.length > root.length && /[\\/]$/.test(p)) p = p.slice(0, -1);
  return p;
}

/** Compare key for folders: resolved, case-insensitive on Windows. */
function dirKey(dir: string): string {
  const p = cleanDir(path.resolve(dir));
  return process.platform === "win32" ? p.toLowerCase() : p;
}

const upper = (name: string): string => name.toUpperCase();

/** The current default while it exists and is on, else the first enabled account, else none. */
function pickDefault(accounts: ClaudeAccount[], current: string | undefined): string | undefined {
  const kept = accounts.find((a) => a.id === current);
  return kept?.enabled ? kept.id : accounts.find((a) => a.enabled)?.id;
}

export function createAccountsStore(deps: AccountsStoreDeps): AccountsStore {
  const { settings, secrets, discovery, fs } = deps;
  const env = deps.env ?? process.env;
  const homedir = deps.homedir ?? os.homedir();

  // Mutations (secret writes + settings write + cleanup) and resolves run one at a time, so a
  // remove's cleanup can never delete secrets a later upsert of the same id just wrote, and a
  // resolve never sees a half-done save.
  let chain: Promise<unknown> = Promise.resolve();
  function exclusive<T>(task: () => Promise<T>): Promise<T> {
    const run = chain.then(task);
    chain = run.catch(() => undefined);
    return run;
  }

  const accountsDir = (id: string): string => path.join(deps.userDataDir, "accounts", id);
  const managedDirFor = (id: string): string => path.join(accountsDir(id), "claude");
  const inheritedDir = (): string => envValue(env, CONFIG_DIR) ?? path.join(homedir, ".claude");

  async function upsert(raw: ClaudeAccountInput): Promise<ClaudeAccount> {
    const parsed = ClaudeAccountInput.safeParse(raw);
    if (!parsed.success)
      throw new AccountRequestError(`Invalid account: ${issuesOf(parsed.error)}`);
    const input = parsed.data;
    // The id names the secrets' files and the managed folder, so it can't be a device (CON, NUL …).
    if (isWindowsDeviceName(input.id)) {
      throw new AccountRequestError("That id is reserved by Windows; pick another");
    }
    for (const v of input.env) {
      if (v.clear && v.value !== undefined) {
        throw new AccountRequestError(`${v.name}: give a new value or clear it, not both`);
      }
    }
    for (const [field, value] of [
      ["configDir", input.configDir],
      ["binaryPath", input.binaryPath],
    ] as const) {
      if (value !== undefined && !path.isAbsolute(value)) {
        throw new AccountRequestError(`${field} must be a full path`);
      }
    }

    const current = await settings.get();
    const existing = current.accounts.find((a) => a.id === input.id);

    // Only the app's own folder may be "managed" (remove can delete it), so a chosen folder can
    // never be marked managed by the payload.
    let configDir: string | undefined;
    if (input.managedConfigDir) {
      const managed = managedDirFor(input.id);
      if (input.configDir !== undefined && dirKey(input.configDir) !== dirKey(managed)) {
        throw new AccountRequestError("A chosen folder can't be managed by the app");
      }
      configDir = managed;
    } else if (input.configDir !== undefined) {
      configDir = cleanDir(input.configDir);
    }

    // Plan the env: what is stored, which secrets to write, which to keep.
    const writes: { name: string; value: string }[] = [];
    const keep = new Set<string>();
    const stored: EnvVar[] = [];
    for (const v of input.env) {
      if (!v.sensitive) {
        stored.push({
          name: v.name,
          sensitive: false,
          ...(v.value !== undefined ? { value: v.value } : {}),
        });
        continue;
      }
      let hasSecret = false;
      if (v.value !== undefined) {
        writes.push({ name: v.name, value: v.value });
        hasSecret = true;
      } else if (!v.clear && existing) {
        hasSecret = await secrets.has(input.id, v.name);
      }
      if (hasSecret) keep.add(upper(v.name));
      stored.push({ name: v.name, sensitive: true, hasSecret });
    }
    if (writes.length > 0 && deps.secretsAvailable?.() === false)
      throw new SecretsUnavailableError();

    const account = ClaudeAccount.parse({
      id: input.id,
      driver: input.driver,
      displayName: input.displayName,
      enabled: input.enabled,
      ...(input.binaryPath !== undefined ? { binaryPath: input.binaryPath } : {}),
      ...(configDir !== undefined ? { configDir } : {}),
      managedConfigDir: input.managedConfigDir,
      env: stored,
    });

    // Write secrets, then settings, then the managed folder, remembering what each replaced so a
    // failure at any step puts everything back (and no folder is made for a save that failed).
    const undo: { name: string; previous: string | undefined }[] = [];
    const rollback = async (): Promise<void> => {
      for (const { name, previous } of undo.reverse()) {
        try {
          if (previous === undefined) await secrets.remove(input.id, name);
          else await secrets.set(input.id, name, previous);
        } catch {
          console.warn(`[accounts] could not restore the secret ${name} of ${input.id}`);
        }
      }
    };
    // The account entry and default this save replaced; set only once the settings write lands.
    type Before = { previous: ClaudeAccount | undefined; defaultAccountId: string | undefined };
    let saved: Before | undefined;
    const revertSettings = async (before: Before): Promise<void> => {
      try {
        await settings.update((s) => {
          const accounts = before.previous
            ? s.accounts.map((a) => (a.id === input.id && before.previous ? before.previous : a))
            : s.accounts.filter((a) => a.id !== input.id);
          return { ...s, accounts, defaultAccountId: before.defaultAccountId };
        });
      } catch {
        console.warn(`[accounts] could not undo the saved settings of ${input.id}`);
      }
    };
    let step: "save" | "folder" = "save";
    try {
      for (const w of writes) {
        const previous = (await secrets.has(input.id, w.name))
          ? await secrets.get(input.id, w.name)
          : undefined;
        undo.push({ name: w.name, previous });
        await secrets.set(input.id, w.name, w.value);
      }
      let before: Before | undefined;
      await settings.update((s) => {
        const previous = s.accounts.find((a) => a.id === account.id);
        before = { previous, defaultAccountId: s.defaultAccountId };
        const accounts = previous
          ? s.accounts.map((a) => (a.id === account.id ? account : a))
          : [...s.accounts, account];
        return { ...s, accounts, defaultAccountId: pickDefault(accounts, s.defaultAccountId) };
      });
      saved = before;
      // Made only after the save, so a failed save leaves no folder behind; a failed mkdir undoes
      // the save, so no stored account points at a folder that isn't there.
      if (input.managedConfigDir && configDir !== undefined) {
        step = "folder";
        await fs.mkdir(configDir, { recursive: true });
      }
    } catch (err) {
      if (saved) await revertSettings(saved);
      await rollback();
      if (err instanceof SecretsUnavailableError) throw new SecretsUnavailableError();
      // Neither secrets, settings nor fs errors carry values, but say it plainly all the same.
      throw new AccountRequestError(
        step === "folder"
          ? `Could not create the folder for ${input.displayName}`
          : `Could not save ${input.displayName}`,
      );
    }

    // Saved: drop secrets that are cleared, gone, or now non-sensitive (and any left by an old id).
    try {
      for (const name of await secrets.list(input.id)) {
        if (!keep.has(upper(name))) await secrets.remove(input.id, name);
      }
    } catch {
      console.warn(`[accounts] could not remove old secrets of ${input.id}`);
    }
    return account;
  }

  async function remove(id: string, opts: { deleteManagedDir: boolean }): Promise<void> {
    const current = await settings.get();
    const account = current.accounts.find((a) => a.id === id);
    if (!account) throw new AccountRequestError("That account doesn't exist");
    await settings.update((s) => {
      const accounts = s.accounts.filter((a) => a.id !== id);
      return { ...s, accounts, defaultAccountId: pickDefault(accounts, s.defaultAccountId) };
    });
    try {
      await secrets.removeAll(id);
    } catch {
      console.warn(`[accounts] could not remove the secrets of ${id}`);
    }
    // Only the folder the app made for this id, never a chosen one (e.g. ~/.claude_work), even if
    // a stored account claims to be managed.
    const ownFolder =
      account.managedConfigDir &&
      account.configDir !== undefined &&
      dirKey(account.configDir) === dirKey(managedDirFor(id));
    if (opts.deleteManagedDir && ownFolder) {
      await fs.rm(accountsDir(id), { recursive: true, force: true });
    }
  }

  async function setDefault(id: string): Promise<void> {
    await settings.update((s) => {
      const account = s.accounts.find((a) => a.id === id);
      if (!account) throw new AccountRequestError("That account doesn't exist");
      if (!account.enabled) {
        throw new AccountRequestError(
          `Turn ${account.displayName} on before making it the default`,
        );
      }
      return { ...s, defaultAccountId: id };
    });
  }

  async function discover(): Promise<(FoundCandidate & { status: AccountStatus })[]> {
    const found = await discovery.find();
    return withStatus(found, (dir, signal) => discovery.statusOf(dir, signal));
  }

  async function ensureFirstRun(): Promise<boolean> {
    if ((await settings.get()).accounts.length > 0) return false;
    const seeded = firstRunAccounts(await discover());
    let added = false;
    await settings.update((s) => {
      if (s.accounts.length > 0) return s;
      added = seeded.accounts.length > 0;
      return { ...s, ...seeded };
    });
    return added;
  }

  async function rescan(): Promise<AccountCandidate[]> {
    const cands = await discover();
    const { accounts } = await settings.get();
    const used = new Set(accounts.map((a) => dirKey(a.configDir ?? inheritedDir())));
    return cands.map((c) => ({
      configDir: c.configDir,
      displayName: c.displayName,
      source: c.source,
      alreadyAdded: used.has(dirKey(c.configDir)),
      status: c.status,
    }));
  }

  async function resolveAccountEnv(id: string | undefined): Promise<ResolvedAccount> {
    const s = await settings.get();
    const target = id ?? s.defaultAccountId;
    if (target === undefined) throw new AccountUnavailableError("No default account is set");
    const account = AccountId.safeParse(target).success
      ? s.accounts.find((a) => a.id === target)
      : undefined;
    if (!account) throw new AccountUnavailableError("That account doesn't exist anymore");
    if (!account.enabled) {
      throw new AccountUnavailableError(`${account.displayName} is turned off in Settings`);
    }

    const out: Record<string, string> = {};
    for (const v of account.env) {
      if (!v.sensitive) {
        if (v.value !== undefined) out[v.name] = v.value;
        continue;
      }
      if (!v.hasSecret) continue;
      let value: string | undefined;
      try {
        value = await secrets.get(account.id, v.name);
      } catch {
        value = undefined;
      }
      if (value === undefined) {
        throw new AccountUnavailableError(
          `The saved value of ${v.name} on ${account.displayName} can't be read; enter it again`,
        );
      }
      out[v.name] = value;
    }
    // mergeAccountEnv omits CLAUDE_CONFIG_DIR without a configDir, so "inherit" is resolved here
    // and always sent; an empty value would read as signed out, so it is never sent.
    const configDir = account.configDir ?? envValue(env, CONFIG_DIR);
    if (configDir !== undefined) out[CONFIG_DIR] = configDir;

    // Like ClaudeProvider: a non-empty CE_CLAUDE_PATH (dev/e2e fakes) wins over the account's binary.
    const binaryPath =
      envValue(env, "CE_CLAUDE_PATH") === undefined ? account.binaryPath : undefined;
    return { accountId: account.id, ...(binaryPath !== undefined ? { binaryPath } : {}), env: out };
  }

  // The first-run seeding in flight (discovery takes ~10 s). `list` waits for it so Settings never shows an empty
  // list that is about to fill; a failed first run just leaves what is stored.
  let firstRun: Promise<void> = Promise.resolve();

  return {
    async list() {
      await firstRun;
      const s = await settings.get();
      return {
        accounts: s.accounts,
        ...(s.defaultAccountId !== undefined ? { defaultAccountId: s.defaultAccountId } : {}),
      };
    },
    upsert: (input) => exclusive(() => upsert(input)),
    remove: (id, opts) => exclusive(() => remove(id, opts)),
    setDefault: (id) => exclusive(() => setDefault(id)),
    ensureFirstRun() {
      const run = exclusive(ensureFirstRun);
      firstRun = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    },
    rescan,
    // Queued behind mutations: a spawn never reads a secret an in-flight upsert later rolls back.
    resolveAccountEnv: (id) => exclusive(() => resolveAccountEnv(id)),
  };
}
