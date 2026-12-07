import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSettingsStore } from "../src/main/settings-store";

const tmp = () => mkdtemp(path.join(os.tmpdir(), "ce-settings-"));

const account = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  driver: "claude" as const,
  displayName: id,
  enabled: true,
  managedConfigDir: false,
  env: [],
  ...extra,
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("settings store", () => {
  it("defaults to the system theme when no file exists", async () => {
    const store = createSettingsStore(path.join(await tmp(), "settings.json"));
    expect(await store.get()).toEqual({
      theme: "system",
      motion: "system",
      accounts: [],
      crewSize: "medium",
      criticPanel: "quick",
      media: {},
      dots: "dust",
    });
  });
  it("persists, validates, and leaves no temp files", async () => {
    const dir = await tmp();
    const file = path.join(dir, "settings.json");
    const store = createSettingsStore(file);
    expect(await store.set({ theme: "dark" })).toEqual({
      theme: "dark",
      motion: "system",
      accounts: [],
      crewSize: "medium",
      criticPanel: "quick",
      media: {},
      dots: "dust",
    });
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({
      theme: "dark",
      motion: "system",
      accounts: [],
      crewSize: "medium",
      criticPanel: "quick",
      media: {},
      dots: "dust",
    });
    expect(await createSettingsStore(file).get()).toEqual({
      theme: "dark",
      motion: "system",
      accounts: [],
      crewSize: "medium",
      criticPanel: "quick",
      media: {},
      dots: "dust",
    });
    expect(await readdir(dir)).toEqual(["settings.json"]);
  });
  it("rejects invalid settings without changing the stored value", async () => {
    const store = createSettingsStore(path.join(await tmp(), "settings.json"));
    await store.set({ theme: "light" });
    await expect(store.set({ theme: "purple" })).rejects.toThrow();
    await expect(store.set(null)).rejects.toThrow();
    expect(await store.get()).toEqual({
      theme: "light",
      motion: "system",
      accounts: [],
      crewSize: "medium",
      criticPanel: "quick",
      media: {},
      dots: "dust",
    });
  });
  it("updates one field and keeps the other; an old file without motion reads as system", async () => {
    const file = path.join(await tmp(), "settings.json");
    await writeFile(file, JSON.stringify({ theme: "dark" }));
    const store = createSettingsStore(file);
    expect(await store.get()).toEqual({
      theme: "dark",
      motion: "system",
      accounts: [],
      crewSize: "medium",
      criticPanel: "quick",
      media: {},
      dots: "dust",
    });
    expect(await store.set({ motion: "full" })).toEqual({
      theme: "dark",
      motion: "full",
      accounts: [],
      crewSize: "medium",
      criticPanel: "quick",
      media: {},
      dots: "dust",
    });
    expect(await store.set({ theme: "light" })).toEqual({
      theme: "light",
      motion: "full",
      accounts: [],
      crewSize: "medium",
      criticPanel: "quick",
      media: {},
      dots: "dust",
    });
    await expect(store.set({ motion: "slow" })).rejects.toThrow();
  });
  it("updates crewSize and criticPanel, keeping theme, motion and accounts", async () => {
    const file = path.join(await tmp(), "settings.json");
    const account = {
      id: "work",
      driver: "claude",
      displayName: "Work",
      enabled: true,
      managedConfigDir: false,
      env: [],
    };
    await writeFile(
      file,
      JSON.stringify({
        theme: "dark",
        motion: "full",
        accounts: [account],
        defaultAccountId: "work",
      }),
    );
    const store = createSettingsStore(file);
    const afterSize = await store.set({ crewSize: "large" });
    expect(afterSize).toMatchObject({
      theme: "dark",
      motion: "full",
      crewSize: "large",
      criticPanel: "quick",
      media: {},
      dots: "dust",
      defaultAccountId: "work",
    });
    expect(afterSize.accounts).toEqual([account]);
    const afterPanel = await store.set({ criticPanel: "off" });
    expect(afterPanel).toMatchObject({ crewSize: "large", criticPanel: "off", theme: "dark" });
    expect(afterPanel.accounts).toEqual([account]);
    expect(await createSettingsStore(file).get()).toEqual(afterPanel);
  });
  it("rejects an invalid crewSize or criticPanel and changes nothing", async () => {
    const store = createSettingsStore(path.join(await tmp(), "settings.json"));
    const before = await store.set({ crewSize: "small" });
    await expect(store.set({ crewSize: "huge" })).rejects.toThrow();
    await expect(store.set({ criticPanel: "maybe" })).rejects.toThrow();
    await expect(store.set({ theme: "dark", crewSize: "huge" })).rejects.toThrow();
    expect(await store.get()).toEqual(before);
  });
  it("an old file without crewSize or criticPanel reads medium and quick (owner, B17)", async () => {
    const file = path.join(await tmp(), "settings.json");
    await writeFile(file, JSON.stringify({ theme: "light", motion: "reduced" }));
    expect(await createSettingsStore(file).get()).toMatchObject({
      crewSize: "medium",
      criticPanel: "quick",
      media: {},
      dots: "dust",
    });
  });
  it("persists the Dots setting; an old file reads dust and a bad value falls back alone", async () => {
    const file = path.join(await tmp(), "settings.json");
    const old = { theme: "dark", motion: "full", crewSize: "large" };
    await writeFile(file, JSON.stringify(old));
    const store = createSettingsStore(file);
    expect(await store.get()).toMatchObject({ ...old, dots: "dust" });
    expect(await store.set({ dots: "beads" })).toMatchObject({ ...old, dots: "beads" });
    expect(await createSettingsStore(file).get()).toMatchObject({ dots: "beads" });
    await expect(store.set({ dots: "pebbles" })).rejects.toThrow();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await writeFile(file, JSON.stringify({ ...old, dots: "pebbles" }));
    expect(await createSettingsStore(file).get()).toMatchObject({ ...old, dots: "dust" });
  });
  it("falls back to defaults for a corrupt file", async () => {
    const file = path.join(await tmp(), "settings.json");
    await writeFile(file, "{not json");
    expect(await createSettingsStore(file).get()).toEqual({
      theme: "system",
      motion: "system",
      accounts: [],
      crewSize: "medium",
      criticPanel: "quick",
      media: {},
      dots: "dust",
    });
  });
  it("notifies subscribers on change", async () => {
    const store = createSettingsStore(path.join(await tmp(), "settings.json"));
    const seen: string[] = [];
    store.onChange((s) => seen.push(s.theme));
    await store.set({ theme: "dark" });
    expect(seen).toEqual(["dark"]);
  });
  it("serialises overlapping writes so the last call wins", async () => {
    const store = createSettingsStore(path.join(await tmp(), "settings.json"));
    await Promise.all([store.set({ theme: "dark" }), store.set({ theme: "light" })]);
    expect(await store.get()).toEqual({
      theme: "light",
      motion: "system",
      accounts: [],
      crewSize: "medium",
      criticPanel: "quick",
      media: {},
      dots: "dust",
    });
  });

  it("drops one corrupt stored account, keeping theme, motion and the other accounts", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const file = path.join(await tmp(), "settings.json");
    const good = account("work");
    const other = account("home", { env: [{ name: "FOO", sensitive: false, value: "bar" }] });
    await writeFile(
      file,
      JSON.stringify({
        theme: "dark",
        motion: "reduced",
        crewSize: "large",
        accounts: [
          good,
          { ...account("broken"), driver: "gpt" },
          // A plaintext value on a sensitive var is invalid; it must not reach the log.
          account("leaky", { env: [{ name: "API_KEY", sensitive: true, value: "sk-leak-123" }] }),
          "not an account",
          other,
          account("work", { displayName: "Duplicate" }),
        ],
        defaultAccountId: "home",
      }),
    );
    const loaded = await createSettingsStore(file).get();
    expect(loaded).toEqual({
      theme: "dark",
      motion: "reduced",
      crewSize: "large",
      criticPanel: "quick",
      media: {},
      dots: "dust",
      accounts: [good, other],
      defaultAccountId: "home",
    });
    const logged = JSON.stringify(warn.mock.calls);
    expect(warn).toHaveBeenCalledTimes(4);
    expect(logged).toContain("broken");
    expect(logged).toContain("leaky");
    expect(logged).not.toContain("sk-leak-123");
  });
  it("keeps the valid fields when one field is invalid, and drops a dangling default", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const file = path.join(await tmp(), "settings.json");
    await writeFile(
      file,
      JSON.stringify({
        theme: "purple",
        motion: "full",
        accounts: [account("work")],
        defaultAccountId: "gone",
      }),
    );
    expect(await createSettingsStore(file).get()).toEqual({
      theme: "system",
      motion: "full",
      accounts: [account("work")],
      crewSize: "medium",
      criticPanel: "quick",
      media: {},
      dots: "dust",
    });
  });
  it("update() applies a mutation in the write queue, validates it and persists atomically", async () => {
    const dir = await tmp();
    const file = path.join(dir, "settings.json");
    const store = createSettingsStore(file);
    const seen: number[] = [];
    store.onChange((s) => seen.push(s.accounts.length));
    const [, after] = await Promise.all([
      store.set({ theme: "dark" }),
      store.update((s) => ({ ...s, accounts: [account("work")], defaultAccountId: "work" })),
    ]);
    expect(after).toMatchObject({ theme: "dark", defaultAccountId: "work" });
    expect(await createSettingsStore(file).get()).toEqual(after);
    expect(seen).toEqual([0, 1]);
    expect(await readdir(dir)).toEqual(["settings.json"]);
  });
  it("an old file without media loads the media default and nothing else changes", async () => {
    const file = path.join(await tmp(), "settings.json");
    const old = {
      theme: "dark",
      motion: "reduced",
      accounts: [account("work")],
      defaultAccountId: "work",
      crewSize: "large",
      criticPanel: "quick",
    };
    await writeFile(file, JSON.stringify(old));
    expect(await createSettingsStore(file).get()).toEqual({ ...old, media: {}, dots: "dust" });
  });
  it("keeps stored media and round-trips it; a stray bots key is dropped", async () => {
    const file = path.join(await tmp(), "settings.json");
    const media = { aiAudio: { provider: "elevenlabs", enabled: true } };
    await writeFile(
      file,
      JSON.stringify({ theme: "light", media, bots: { providers: { coder: "codex" } } }),
    );
    const store = createSettingsStore(file);
    const loaded = await store.get();
    expect(loaded).toMatchObject({ theme: "light", media });
    expect("bots" in loaded).toBe(false);
    const after = await store.set({ theme: "dark" });
    expect(after).toMatchObject({ theme: "dark", media });
    const onDisk = JSON.parse(await readFile(file, "utf8"));
    expect(onDisk).toMatchObject({ media });
    expect("bots" in onDisk).toBe(false);
  });
  it("an invalid media field falls back to its default; a misplaced key is never logged", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const file = path.join(await tmp(), "settings.json");
    await writeFile(
      file,
      JSON.stringify({
        theme: "dark",
        crewSize: "small",
        media: { aiAudio: { provider: "elevenlabs", enabled: true, key: "sk-media-leak-1" } },
      }),
    );
    expect(await createSettingsStore(file).get()).toMatchObject({
      theme: "dark",
      crewSize: "small",
      media: {},
      dots: "dust",
    });
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).toContain("media");
    expect(logged).not.toContain("sk-media-leak-1");
  });
  it("the renderer-facing set() cannot change media (Phase P adds it)", async () => {
    const store = createSettingsStore(path.join(await tmp(), "settings.json"));
    const after = await store.set({
      theme: "dark",
      media: { aiAudio: { provider: "elevenlabs", enabled: true } },
    });
    expect(after).toMatchObject({ theme: "dark", media: {} });
  });
  it("update() rejects an invalid result or a throwing mutation and changes nothing", async () => {
    const file = path.join(await tmp(), "settings.json");
    const store = createSettingsStore(file);
    const before = await store.set({ theme: "light" });
    await expect(
      store.update((s) => ({ ...s, accounts: [{ ...account("x"), driver: "gpt" }] }) as never),
    ).rejects.toThrow();
    await expect(
      store.update(() => {
        throw new Error("nope");
      }),
    ).rejects.toThrow("nope");
    expect(await store.get()).toEqual(before);
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual(before);
  });
});
