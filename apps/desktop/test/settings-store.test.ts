import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createSettingsStore } from "../src/main/settings-store";

const tmp = () => mkdtemp(path.join(os.tmpdir(), "ce-settings-"));

describe("settings store", () => {
  it("defaults to the system theme when no file exists", async () => {
    const store = createSettingsStore(path.join(await tmp(), "settings.json"));
    expect(await store.get()).toEqual({
      theme: "system",
      motion: "system",
      accounts: [],
      crewSize: "medium",
      criticPanel: "full",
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
      criticPanel: "full",
    });
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({
      theme: "dark",
      motion: "system",
      accounts: [],
      crewSize: "medium",
      criticPanel: "full",
    });
    expect(await createSettingsStore(file).get()).toEqual({
      theme: "dark",
      motion: "system",
      accounts: [],
      crewSize: "medium",
      criticPanel: "full",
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
      criticPanel: "full",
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
      criticPanel: "full",
    });
    expect(await store.set({ motion: "full" })).toEqual({
      theme: "dark",
      motion: "full",
      accounts: [],
      crewSize: "medium",
      criticPanel: "full",
    });
    expect(await store.set({ theme: "light" })).toEqual({
      theme: "light",
      motion: "full",
      accounts: [],
      crewSize: "medium",
      criticPanel: "full",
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
      criticPanel: "full",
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
  it("an old file without crewSize or criticPanel reads medium and full", async () => {
    const file = path.join(await tmp(), "settings.json");
    await writeFile(file, JSON.stringify({ theme: "light", motion: "reduced" }));
    expect(await createSettingsStore(file).get()).toMatchObject({
      crewSize: "medium",
      criticPanel: "full",
    });
  });
  it("falls back to defaults for a corrupt file", async () => {
    const file = path.join(await tmp(), "settings.json");
    await writeFile(file, "{not json");
    expect(await createSettingsStore(file).get()).toEqual({
      theme: "system",
      motion: "system",
      accounts: [],
      crewSize: "medium",
      criticPanel: "full",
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
      criticPanel: "full",
    });
  });
});
