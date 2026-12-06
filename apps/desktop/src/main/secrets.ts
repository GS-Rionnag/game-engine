import { randomUUID } from "node:crypto";
import { chmod, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { AccountId, EnvVarName } from "@ce/contracts";
import { safeStorage } from "electron";

/** Encrypts account env values. Production uses `safeStorageCipher()`; tests inject a fake. */
export interface Cipher {
  isAvailable(): boolean;
  encrypt(plain: string): Buffer;
  decrypt(blob: Buffer): string;
}

export class SecretsUnavailableError extends Error {
  constructor() {
    super("Secure storage isn't available on this system, so secret values can't be saved.");
    this.name = "SecretsUnavailableError";
  }
}

/**
 * The OS keychain via Electron `safeStorage` (DPAPI / Keychain / libsecret or KWallet). On Linux the
 * `basic_text` backend encrypts with a hard-coded password, i.e. plaintext in all but name, and
 * `unknown` means the app isn't ready yet: both count as unavailable. Never falls back to plaintext.
 */
export function safeStorageCipher(): Cipher {
  const isAvailable = (): boolean => {
    if (!safeStorage.isEncryptionAvailable()) return false;
    if (process.platform !== "linux") return true;
    const backend = safeStorage.getSelectedStorageBackend();
    return backend !== "basic_text" && backend !== "unknown";
  };
  return {
    isAvailable,
    encrypt(plain) {
      if (!isAvailable()) throw new SecretsUnavailableError();
      return safeStorage.encryptString(plain);
    },
    decrypt(blob) {
      if (!isAvailable()) throw new SecretsUnavailableError();
      return safeStorage.decryptString(blob);
    },
  };
}

export interface SecretsStore {
  /** Encrypts and saves atomically. Throws `SecretsUnavailableError` (writing nothing) without encryption. */
  set(accountId: string, name: string, value: string): Promise<void>;
  /** The saved value, or undefined when missing or undecryptable (logged without the value). */
  get(accountId: string, name: string): Promise<string | undefined>;
  has(accountId: string, name: string): Promise<boolean>;
  remove(accountId: string, name: string): Promise<void>;
  removeAll(accountId: string): Promise<void>;
  /** Saved names for the account, never values. */
  list(accountId: string): Promise<string[]>;
}

// Account ids start a file name, so Windows device names (CON, NUL.x, COM1.x …) are refused on every
// OS to keep the store portable. Env names sit after the first dot, where those words are harmless.
const WINDOWS_DEVICE = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/;

/** True for an id a secret can't use: a Windows device name. Ids are lowercase with no dots. */
export function isWindowsDeviceName(accountId: string): boolean {
  return WINDOWS_DEVICE.test(accountId);
}

function checkAccountId(accountId: string): void {
  if (!AccountId.safeParse(accountId).success || isWindowsDeviceName(accountId)) {
    throw new TypeError("Invalid account id for a secret");
  }
}

function checkName(name: string): void {
  if (!EnvVarName.safeParse(name).success) throw new TypeError("Invalid secret name");
}

const NAME_PART = "([A-Za-z_][A-Za-z0-9_]{0,127})";

/**
 * Secrets in `dir` as `<accountId>.<NAME>.bin`, encrypted by `cipher`.
 *
 * Names are one key regardless of case (`API_KEY` and `api_key` are the same secret on every OS), as
 * Windows file names and env vars are case-insensitive and account env names are unique ignoring
 * case. The file keeps the case of the latest `set`, which `list` returns.
 *
 * Operations on one account run one at a time in call order, so the last `set` wins. Nothing here
 * logs, throws or returns a secret value except `get`'s result.
 */
export function createSecretsStore(dir: string, cipher: Cipher): SecretsStore {
  const queues = new Map<string, Promise<unknown>>();

  function serialize<T>(accountId: string, task: () => Promise<T>): Promise<T> {
    const run = (queues.get(accountId) ?? Promise.resolve()).then(task);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    queues.set(accountId, tail);
    void tail.then(() => {
      if (queues.get(accountId) === tail) queues.delete(accountId);
    });
    return run;
  }

  async function files(): Promise<string[]> {
    try {
      return await readdir(dir);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw err;
    }
  }

  /** Saved secrets for an account as `{ file, name }`. Temp files are not listed. */
  async function entries(accountId: string): Promise<{ file: string; name: string }[]> {
    const pattern = new RegExp(`^${accountId}\\.${NAME_PART}\\.bin$`);
    return (await files()).flatMap((file) => {
      const name = pattern.exec(file)?.[1];
      return name ? [{ file, name }] : [];
    });
  }

  async function matching(accountId: string, name: string): Promise<string[]> {
    const key = name.toUpperCase();
    return (await entries(accountId))
      .filter((e) => e.name.toUpperCase() === key)
      .map((e) => e.file);
  }

  async function ensureDir(): Promise<void> {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    if (process.platform !== "win32") await chmod(dir, 0o700);
  }

  function encrypt(value: string): Buffer {
    if (!cipher.isAvailable()) throw new SecretsUnavailableError();
    try {
      return cipher.encrypt(value);
    } catch (err) {
      if (err instanceof SecretsUnavailableError) throw new SecretsUnavailableError();
      // The cipher's own error is dropped: it is not ours to vouch that it never quotes the input.
      throw new Error("Could not encrypt the secret");
    }
  }

  return {
    async set(accountId, name, value) {
      checkAccountId(accountId);
      checkName(name);
      if (typeof value !== "string") throw new TypeError("A secret value must be a string");
      if (!cipher.isAvailable()) throw new SecretsUnavailableError();
      return serialize(accountId, async () => {
        const blob = encrypt(value);
        await ensureDir();
        const existing = await matching(accountId, name);
        const target = `${accountId}.${name}.bin`;
        // Replace the existing file in place first (atomic on every OS), then fix the case with a
        // rename, so a crash at any point leaves exactly one readable file.
        const current = existing[0] ?? target;
        const tmp = path.join(dir, `${target}.${randomUUID()}.tmp`);
        try {
          await writeFile(tmp, blob, { mode: 0o600, flag: "wx" });
          await rename(tmp, path.join(dir, current));
        } finally {
          await rm(tmp, { force: true });
        }
        if (current !== target) await rename(path.join(dir, current), path.join(dir, target));
        for (const extra of existing) {
          if (extra !== current && extra !== target)
            await rm(path.join(dir, extra), { force: true });
        }
      });
    },

    async get(accountId, name) {
      checkAccountId(accountId);
      checkName(name);
      return serialize(accountId, async () => {
        const [file] = await matching(accountId, name);
        if (!file) return undefined;
        let blob: Buffer;
        try {
          blob = await readFile(path.join(dir, file));
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
          throw err;
        }
        try {
          return cipher.decrypt(blob);
        } catch (err) {
          // Only the error's class: a cipher's message could echo what it decrypted.
          const kind = err instanceof Error ? err.name : typeof err;
          console.warn(`[secrets] could not decrypt ${file} (${kind}); treating it as missing`);
          return undefined;
        }
      });
    },

    async has(accountId, name) {
      checkAccountId(accountId);
      checkName(name);
      return serialize(accountId, async () => (await matching(accountId, name)).length > 0);
    },

    async remove(accountId, name) {
      checkAccountId(accountId);
      checkName(name);
      return serialize(accountId, async () => {
        for (const file of await matching(accountId, name)) {
          await rm(path.join(dir, file), { force: true });
        }
      });
    },

    async removeAll(accountId) {
      checkAccountId(accountId);
      // Saved files and any temp file a crash left behind, for this account only.
      const pattern = new RegExp(`^${accountId}\\.${NAME_PART}\\.bin(\\.[0-9a-f-]{36}\\.tmp)?$`);
      return serialize(accountId, async () => {
        for (const file of await files()) {
          if (pattern.test(file)) await rm(path.join(dir, file), { force: true });
        }
      });
    },

    async list(accountId) {
      checkAccountId(accountId);
      return serialize(accountId, async () => (await entries(accountId)).map((e) => e.name));
    },
  };
}
