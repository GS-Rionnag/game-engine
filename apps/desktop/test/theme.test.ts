import { describe, expect, it, vi } from "vitest";
import {
  applyMotion,
  applyTheme,
  createIpcThemeStore,
  createLocalStorageThemeStore,
  parseMotionPref,
  parseThemeMode,
  readThemeTokens,
  resolveReducedMotion,
  resolveTheme,
  THEME_TOKEN_NAMES,
} from "../src/renderer/theme/themes";

describe("resolveTheme", () => {
  it("follows the system only in system mode", () => {
    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("system", false)).toBe("light");
    expect(resolveTheme("light", true)).toBe("light");
    expect(resolveTheme("dark", false)).toBe("dark");
  });
});

describe("parseThemeMode", () => {
  it("accepts the three modes and defaults everything else to system", () => {
    expect(parseThemeMode("light")).toBe("light");
    expect(parseThemeMode("dark")).toBe("dark");
    expect(parseThemeMode("system")).toBe("system");
    for (const bad of [null, undefined, "", "Dark", "auto", 3, {}]) {
      expect(parseThemeMode(bad)).toBe("system");
    }
  });
});

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  };
}

describe("createLocalStorageThemeStore", () => {
  it("defaults to system and round-trips a choice", () => {
    const storage = memoryStorage();
    const store = createLocalStorageThemeStore(storage);
    expect(store.load()).toBe("system");
    store.save("dark");
    expect(store.load()).toBe("dark");
    expect(createLocalStorageThemeStore(storage).load()).toBe("dark");
  });

  it("ignores a corrupt stored value", () => {
    const store = createLocalStorageThemeStore(memoryStorage({ "ce.appearance": "neon" }));
    expect(store.load()).toBe("system");
  });

  it("survives storage that throws or is absent", () => {
    const broken = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    };
    const store = createLocalStorageThemeStore(broken);
    expect(store.load()).toBe("system");
    expect(() => store.save("light")).not.toThrow();
    expect(createLocalStorageThemeStore(undefined).load()).toBe("system");
  });
});

describe("readThemeTokens", () => {
  it("returns every token name, trimmed", () => {
    const tokens = readThemeTokens((name) => ` v(${name}) `);
    expect(Object.keys(tokens)).toEqual([...THEME_TOKEN_NAMES]);
    expect(tokens["--ce-canvas"]).toBe("v(--ce-canvas)");
  });

  it("covers the shell and world layers", () => {
    expect(THEME_TOKEN_NAMES).toContain("--ce-focus");
    expect(THEME_TOKEN_NAMES).toContain("--w-thread");
    expect(new Set(THEME_TOKEN_NAMES).size).toBe(THEME_TOKEN_NAMES.length);
  });
});

describe("applyTheme", () => {
  function fakeRoot() {
    const classes = new Set<string>();
    return {
      dataset: {} as Record<string, string>,
      classes,
      classList: {
        add: (c: string) => void classes.add(c),
        remove: (c: string) => void classes.delete(c),
      },
    };
  }

  it("sets data-theme, and does the class dance only on a real change", () => {
    const root = fakeRoot();
    const frames: (() => void)[] = [];
    const raf = (cb: () => void) => void frames.push(cb);
    applyTheme(root, "light", vi.fn());
    applyTheme(root, "dark", raf);
    expect(root.dataset.theme).toBe("dark");
    expect(root.classes.has("ce-theme-switching")).toBe(true);
    frames.shift()?.();
    expect(root.classes.has("ce-theme-switching")).toBe(false);

    const spy = vi.fn();
    applyTheme(root, "dark", spy);
    expect(spy).not.toHaveBeenCalled();
  });

  it("applies the first theme without the switching class (nothing to transition from)", () => {
    const root = fakeRoot();
    const raf = vi.fn();
    applyTheme(root, "light", raf);
    expect(root.dataset.theme).toBe("light");
    expect(raf).not.toHaveBeenCalled();
    expect(root.classes.size).toBe(0);
  });
});

describe("createIpcThemeStore", () => {
  const local = () => createLocalStorageThemeStore(memoryStorage());
  it("loads from the local cache and mirrors saves to the cache and to main", () => {
    const saved: string[] = [];
    const store = createIpcThemeStore(local(), {
      getSettings: async () => ({ theme: "system" }),
      setSettings: async (s) => void saved.push(s.theme ?? ""),
    });
    expect(store.load()).toBe("system");
    store.save("dark");
    expect(store.load()).toBe("dark");
    expect(saved).toEqual(["dark"]);
  });
  it("hydrate adopts main's value and refreshes the cache", async () => {
    const cache = local();
    const store = createIpcThemeStore(cache, {
      getSettings: async () => ({ theme: "light" }),
      setSettings: async () => undefined,
    });
    expect(await store.hydrate()).toBe("light");
    expect(cache.load()).toBe("light");
  });
  it("keeps the cached mode when main is unreachable", async () => {
    const cache = local();
    cache.save("dark");
    const store = createIpcThemeStore(cache, {
      getSettings: async () => {
        throw new Error("down");
      },
      setSettings: async () => {
        throw new Error("down");
      },
    });
    expect(await store.hydrate()).toBe("dark");
    expect(() => store.save("light")).not.toThrow();
    await Promise.resolve();
  });
});

describe("motion preference", () => {
  it("resolves: explicit choices win, system follows the OS", () => {
    expect(resolveReducedMotion("reduced", false)).toBe(true);
    expect(resolveReducedMotion("full", true)).toBe(false);
    expect(resolveReducedMotion("system", true)).toBe(true);
    expect(resolveReducedMotion("system", false)).toBe(false);
  });
  it("parses unknown values as system", () => {
    expect(parseMotionPref("full")).toBe("full");
    expect(parseMotionPref("reduced")).toBe("reduced");
    for (const bad of [null, undefined, "", "none", 1]) expect(parseMotionPref(bad)).toBe("system");
  });
  it("writes data-motion as reduced or full", () => {
    const root = { dataset: {} as { motion?: string } };
    applyMotion(root, true);
    expect(root.dataset.motion).toBe("reduced");
    applyMotion(root, false);
    expect(root.dataset.motion).toBe("full");
  });
  it("the ipc store saves motion alone and hydrates it, caching locally", async () => {
    const calls: unknown[] = [];
    const cache = createLocalStorageThemeStore({ getItem: () => null, setItem: () => undefined });
    const store = createIpcThemeStore(cache, {
      getSettings: async () => ({ theme: "dark", motion: "full" }),
      setSettings: async (s) => void calls.push(s),
    });
    store.saveMotion("reduced");
    expect(calls).toEqual([{ motion: "reduced" }]);
    expect(await store.hydrateMotion()).toBe("full");
  });
  it("the local store round-trips motion and defaults to system", () => {
    const map = new Map<string, string>();
    const store = createLocalStorageThemeStore({
      getItem: (k) => map.get(k) ?? null,
      setItem: (k, v) => void map.set(k, v),
    });
    expect(store.loadMotion()).toBe("system");
    store.saveMotion("reduced");
    expect(store.loadMotion()).toBe("reduced");
  });
});
