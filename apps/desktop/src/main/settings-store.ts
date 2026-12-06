import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { CrewSize, CriticPanel, MotionPreference, Settings } from "@ce/contracts";
import { z } from "zod";

const DEFAULTS: Settings = {
  theme: "system",
  motion: "system",
  accounts: [],
  crewSize: "medium",
  criticPanel: "full",
};

const Update = z.object({
  theme: Settings.shape.theme.optional(),
  motion: MotionPreference.optional(),
  crewSize: CrewSize.optional(),
  criticPanel: CriticPanel.optional(),
});

function stripUndefined<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as Partial<T>;
}

export interface SettingsStore {
  get(): Promise<Settings>;
  /** Validates, persists atomically, then notifies subscribers. Throws on invalid input. */
  set(payload: unknown): Promise<Settings>;
  onChange(listener: (settings: Settings) => void): void;
}

/** Settings persisted as JSON at `file`. A missing or corrupt file reads as the defaults. */
export function createSettingsStore(file: string): SettingsStore {
  let current: Promise<Settings> | undefined;
  let writes: Promise<unknown> = Promise.resolve();
  const listeners: ((settings: Settings) => void)[] = [];

  const load = async (): Promise<Settings> => {
    try {
      const parsed = Settings.safeParse(JSON.parse(await readFile(file, "utf8")));
      return parsed.success ? parsed.data : DEFAULTS;
    } catch {
      return DEFAULTS;
    }
  };

  async function persist(settings: Settings): Promise<void> {
    await mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${randomUUID()}.tmp`;
    try {
      await writeFile(tmp, JSON.stringify(settings, null, 2));
      await rename(tmp, file);
    } finally {
      await rm(tmp, { force: true });
    }
  }

  return {
    get() {
      current ??= load();
      return current;
    },
    set(payload) {
      // A partial payload (just `theme` or just `motion`) updates that field and keeps the rest.
      const partial = Update.safeParse(payload);
      if (!partial.success) return Promise.reject(partial.error);
      // Writes run one at a time in call order, so the last call wins on disk and in memory.
      const done = writes.then(async () => {
        current ??= load();
        const base = await current;
        const settings = { ...base, ...stripUndefined(partial.data) };
        await persist(settings);
        current = Promise.resolve(settings);
        for (const l of listeners) l(settings);
        return settings;
      });
      writes = done.catch(() => undefined);
      return done;
    },
    onChange(listener) {
      listeners.push(listener);
    },
  };
}
