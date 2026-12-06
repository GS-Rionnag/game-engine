import { mkdtemp, readdir, readFile, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const safeStorage = vi.hoisted(() => ({
  isEncryptionAvailable: vi.fn(() => true),
  getSelectedStorageBackend: vi.fn(() => "gnome_libsecret"),
  encryptString: vi.fn((plain: string) => Buffer.from(`enc:${plain}`)),
  decryptString: vi.fn((blob: Buffer) => blob.toString().slice(4)),
}));
vi.mock("electron", () => ({ safeStorage }));

import {
  type Cipher,
  createSecretsStore,
  SecretsUnavailableError,
  safeStorageCipher,
} from "../src/main/secrets";

const SECRET = "sk-test-not-a-real-key-7f3a";
const MAGIC = Buffer.from("FAKE");
const xor = (bytes: Buffer): Buffer => Buffer.from(bytes.map((b) => b ^ 0x5a));

/** XOR "encryption" with a magic header; a bad header throws an error that quotes the plaintext. */
function fakeCipher(available = true): Cipher & { available: boolean } {
  return {
    available,
    isAvailable() {
      return this.available;
    },
    encrypt: (plain) => Buffer.concat([MAGIC, xor(Buffer.from(plain, "utf8"))]),
    decrypt(blob) {
      const body = xor(blob.subarray(MAGIC.length)).toString("utf8");
      if (!blob.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error(`bad blob: ${body}`);
      return body;
    },
  };
}

// Real file I/O (20 atomic writes in the concurrency case) can take seconds on a saturated machine: a ceiling, not a sleep.
vi.setConfig({ testTimeout: 30_000 });

const tmp = () => mkdtemp(path.join(os.tmpdir(), "ce-secrets-"));

afterEach(() => {
  vi.restoreAllMocks();
});

describe("secrets store", () => {
  it("round-trips a value and stores it at <accountId>.<NAME>.bin", async () => {
    const dir = await tmp();
    const store = createSecretsStore(dir, fakeCipher());
    expect(await store.get("work", "API_KEY")).toBeUndefined();
    await store.set("work", "API_KEY", SECRET);
    expect(await store.get("work", "API_KEY")).toBe(SECRET);
    expect(await store.has("work", "API_KEY")).toBe(true);
    expect(await readdir(dir)).toEqual(["work.API_KEY.bin"]);
    await store.set("work", "API_KEY", "");
    expect(await store.get("work", "API_KEY")).toBe("");
  });

  it("never writes the plaintext value to disk", async () => {
    const dir = await tmp();
    await createSecretsStore(dir, fakeCipher()).set("work", "API_KEY", SECRET);
    const bytes = await readFile(path.join(dir, "work.API_KEY.bin"));
    expect(bytes.includes(Buffer.from(SECRET))).toBe(false);
    expect(bytes.toString("latin1")).not.toContain(SECRET);
  });

  it("refuses to save when encryption is unavailable and writes nothing", async () => {
    const dir = path.join(await tmp(), "secrets");
    const store = createSecretsStore(dir, fakeCipher(false));
    const err = await store.set("work", "API_KEY", SECRET).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SecretsUnavailableError);
    expect(String(err)).not.toContain(SECRET);
    await expect(stat(dir)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("rejects bad account ids and names before touching the filesystem", async () => {
    const dir = path.join(await tmp(), "secrets");
    const store = createSecretsStore(dir, fakeCipher());
    const badAccounts = [
      "../x",
      "a/b",
      "a\\b",
      "",
      "Work",
      ".",
      "..",
      "con",
      "NUL",
      "com1",
      "lpt9",
    ];
    const badNames = ["../x", "a/b", "a\\b", "", "A.B", "1ABC", "A B", "A:B", "x".repeat(129)];
    for (const id of badAccounts) {
      await expect(store.set(id, "API_KEY", SECRET)).rejects.toThrow(/account id/i);
      await expect(store.get(id, "API_KEY")).rejects.toThrow(/account id/i);
      await expect(store.list(id)).rejects.toThrow(/account id/i);
      await expect(store.removeAll(id)).rejects.toThrow(/account id/i);
    }
    for (const name of badNames) {
      await expect(store.set("work", name, SECRET)).rejects.toThrow(/secret name/i);
      await expect(store.has("work", name)).rejects.toThrow(/secret name/i);
      await expect(store.remove("work", name)).rejects.toThrow(/secret name/i);
    }
    await expect(stat(dir)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("allows Windows device words as env names (they never start a file name)", async () => {
    const store = createSecretsStore(await tmp(), fakeCipher());
    for (const name of ["CON", "nul", "COM1", "AUX"]) {
      await store.set("work", name, `v-${name}`);
      expect(await store.get("work", name)).toBe(`v-${name}`);
    }
  });

  it("scopes has/list/remove/removeAll to one account", async () => {
    const dir = await tmp();
    const store = createSecretsStore(dir, fakeCipher());
    await store.set("a", "ONE", "1");
    await store.set("a", "TWO", "2");
    await store.set("a-b", "ONE", "x");
    await store.set("b", "ONE", "y");
    expect((await store.list("a")).sort()).toEqual(["ONE", "TWO"]);
    expect(await store.list("a-b")).toEqual(["ONE"]);
    expect(await store.has("b", "TWO")).toBe(false);

    await store.remove("a", "ONE");
    await store.remove("a", "MISSING");
    expect(await store.list("a")).toEqual(["TWO"]);
    expect(await store.get("a-b", "ONE")).toBe("x");

    const crashed = "a.TWO.bin.0f8b7c2e-1d2a-4b3c-9e8f-123456789abc.tmp";
    await writeFile(path.join(dir, crashed), "leftover");
    expect(await store.list("a")).toEqual(["TWO"]);
    await store.removeAll("a");
    expect(await store.list("a")).toEqual([]);
    expect((await readdir(dir)).sort()).toEqual(["a-b.ONE.bin", "b.ONE.bin"]);
    expect(await store.list("nobody")).toEqual([]);
  });

  it("treats names case-insensitively: one file per name, keeping the latest case", async () => {
    const dir = await tmp();
    const store = createSecretsStore(dir, fakeCipher());
    await store.set("work", "Api_Key", "first");
    expect(await store.get("work", "API_KEY")).toBe("first");
    expect(await store.has("work", "api_key")).toBe(true);

    await store.set("work", "API_KEY", "second");
    expect(await readdir(dir)).toEqual(["work.API_KEY.bin"]);
    expect(await store.list("work")).toEqual(["API_KEY"]);
    expect(await store.get("work", "Api_Key")).toBe("second");

    await store.remove("work", "api_key");
    expect(await readdir(dir)).toEqual([]);
  });

  it("reads a corrupt blob as missing and logs without the value", async () => {
    const dir = await tmp();
    const store = createSecretsStore(dir, fakeCipher());
    await store.set("work", "API_KEY", SECRET);
    const file = path.join(dir, "work.API_KEY.bin");
    const bytes = await readFile(file);
    bytes[0] = 0;
    await writeFile(file, bytes);

    const logged: unknown[] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, level).mockImplementation((...args) => void logged.push(...args));
    }
    expect(await store.get("work", "API_KEY")).toBeUndefined();
    expect(logged.length).toBeGreaterThan(0);
    const text = logged.map((a) => (a instanceof Error ? `${a.message} ${a.stack}` : String(a)));
    expect(text.join("\n")).not.toContain(SECRET);
    expect(await store.has("work", "API_KEY")).toBe(true);
  });

  it("serializes concurrent sets: the last call wins and no temp files remain", async () => {
    const dir = await tmp();
    const store = createSecretsStore(dir, fakeCipher());
    await Promise.all(
      Array.from({ length: 20 }, (_, i) => store.set("work", i % 2 ? "TOKEN" : "token", `v${i}`)),
    );
    expect(await store.get("work", "TOKEN")).toBe("v19");
    expect(await readdir(dir)).toEqual(["work.TOKEN.bin"]);
  });

  it.skipIf(process.platform === "win32")("keeps the directory and files private", async () => {
    const dir = path.join(await tmp(), "secrets");
    await createSecretsStore(dir, fakeCipher()).set("work", "API_KEY", SECRET);
    expect((await stat(dir)).mode & 0o777).toBe(0o700);
    expect((await stat(path.join(dir, "work.API_KEY.bin"))).mode & 0o777).toBe(0o600);
  });
});

describe("safeStorageCipher", () => {
  const setPlatform = (p: NodeJS.Platform) =>
    Object.defineProperty(process, "platform", { value: p, configurable: true });
  const real = process.platform;
  afterEach(() => {
    setPlatform(real);
    safeStorage.isEncryptionAvailable.mockReturnValue(true);
    safeStorage.getSelectedStorageBackend.mockReturnValue("gnome_libsecret");
  });

  it("wraps safeStorage", () => {
    setPlatform("win32");
    const cipher = safeStorageCipher();
    expect(cipher.isAvailable()).toBe(true);
    expect(cipher.decrypt(cipher.encrypt("hello"))).toBe("hello");
    safeStorage.isEncryptionAvailable.mockReturnValue(false);
    expect(cipher.isAvailable()).toBe(false);
    expect(() => cipher.encrypt("hello")).toThrow(SecretsUnavailableError);
  });

  it("treats the Linux basic_text (plaintext) backend as unavailable", () => {
    setPlatform("linux");
    const cipher = safeStorageCipher();
    expect(cipher.isAvailable()).toBe(true);
    for (const backend of ["basic_text", "unknown"]) {
      safeStorage.getSelectedStorageBackend.mockReturnValue(backend);
      expect(cipher.isAvailable()).toBe(false);
      expect(() => cipher.encrypt("hello")).toThrow(SecretsUnavailableError);
    }
  });
});
