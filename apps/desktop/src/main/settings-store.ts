import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  ClaudeAccount,
  CrewSize,
  CriticPanel,
  DotDetail,
  MotionPreference,
  Settings,
} from "@ce/contracts";
import { z } from "zod";

const DEFAULTS: Settings = {
  theme: "system",
  motion: "system",
  accounts: [],
  crewSize: "medium",
  criticPanel: "quick",
  media: {},
  dots: "dust",
};

/**
 * What the renderer may change through `setSettings`. `media` stays out until Phase P adds the Settings UI; unknown
 * keys (`media` included) are stripped, so it never changes through here.
 */
const Update = z.object({
  theme: Settings.shape.theme.optional(),
  motion: MotionPreference.optional(),
  crewSize: CrewSize.optional(),
  criticPanel: CriticPanel.optional(),
  dots: DotDetail.optional(),
});

function stripUndefined<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as Partial<T>;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Where and why a value failed, without the value itself (it may be a misplaced secret). */
function issuesOf(error: z.ZodError): string {
  return error.issues
    .slice(0, 5)
    .map((i) => `${i.path.length > 0 ? i.path.join(".") : "(root)"}: ${i.message}`)
    .join("; ");
}

/**
 * Reads a stored settings object field by field so one bad value never resets the rest: an invalid
 * field falls back to its default, and each invalid or duplicate account is dropped on its own with
 * a logged reason (paths and messages only, never values). A default that names no kept account is
 * dropped too.
 */
function parseLeniently(raw: unknown): Settings {
  if (!isRecord(raw)) return DEFAULTS;
  const field = <T>(key: string, schema: z.ZodType<T>, fallback: T): T => {
    if (!(key in raw)) return fallback;
    const parsed = schema.safeParse(raw[key]);
    if (parsed.success) return parsed.data;
    console.warn(`[settings] ignoring invalid ${key} (${issuesOf(parsed.error)})`);
    return fallback;
  };

  const accounts: ClaudeAccount[] = [];
  const rawAccounts = Array.isArray(raw.accounts) ? raw.accounts : [];
  if (raw.accounts !== undefined && !Array.isArray(raw.accounts)) {
    console.warn("[settings] ignoring accounts: not a list");
  }
  for (const [index, item] of rawAccounts.entries()) {
    const id = isRecord(item) ? Settings.shape.defaultAccountId.safeParse(item.id).data : undefined;
    const label = id === undefined ? `account #${index}` : `account #${index} (${id})`;
    const parsed = ClaudeAccount.safeParse(item);
    if (!parsed.success) {
      console.warn(`[settings] dropped invalid ${label}: ${issuesOf(parsed.error)}`);
      continue;
    }
    if (accounts.some((a) => a.id === parsed.data.id)) {
      console.warn(`[settings] dropped ${label}: duplicate id`);
      continue;
    }
    accounts.push(parsed.data);
  }

  const defaultAccountId = field("defaultAccountId", Settings.shape.defaultAccountId, undefined);
  return {
    theme: field("theme", Settings.shape.theme, DEFAULTS.theme),
    motion: field("motion", MotionPreference, DEFAULTS.motion),
    accounts,
    ...(defaultAccountId !== undefined && accounts.some((a) => a.id === defaultAccountId)
      ? { defaultAccountId }
      : {}),
    crewSize: field("crewSize", CrewSize, DEFAULTS.crewSize),
    criticPanel: field("criticPanel", CriticPanel, DEFAULTS.criticPanel),
    media: field("media", Settings.shape.media, DEFAULTS.media),
    dots: field("dots", DotDetail, DEFAULTS.dots),
  };
}

export interface SettingsStore {
  get(): Promise<Settings>;
  /** Validates, persists atomically, then notifies subscribers. Throws on invalid input. */
  set(payload: unknown): Promise<Settings>;
  /**
   * Runs `mutate` on the current settings inside the same write queue as `set`, validates the
   * result against the full schema, persists it atomically and notifies subscribers. A throwing
   * mutation or an invalid result rejects and changes nothing. Used by the accounts store.
   */
  update(mutate: (current: Settings) => Settings | Promise<Settings>): Promise<Settings>;
  onChange(listener: (settings: Settings) => void): void;
}

/**
 * Settings persisted as JSON at `file`. A missing or unreadable file reads as the defaults; a
 * readable one is parsed leniently (see `parseLeniently`).
 */
export function createSettingsStore(file: string): SettingsStore {
  let current: Promise<Settings> | undefined;
  let writes: Promise<unknown> = Promise.resolve();
  const listeners: ((settings: Settings) => void)[] = [];

  const load = async (): Promise<Settings> => {
    let raw: unknown;
    try {
      raw = JSON.parse(await readFile(file, "utf8"));
    } catch {
      return DEFAULTS;
    }
    return parseLeniently(raw);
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

  /** Writes run one at a time in call order, so the last call wins on disk and in memory. */
  function enqueue(next: (base: Settings) => Settings | Promise<Settings>): Promise<Settings> {
    const done = writes.then(async () => {
      current ??= load();
      const settings = await next(await current);
      await persist(settings);
      current = Promise.resolve(settings);
      for (const l of listeners) l(settings);
      return settings;
    });
    writes = done.catch(() => undefined);
    return done;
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
      return enqueue((base) => ({ ...base, ...stripUndefined(partial.data) }));
    },
    update(mutate) {
      return enqueue(async (base) => {
        const parsed = Settings.safeParse(await mutate(base));
        if (!parsed.success) throw new Error(`Invalid settings: ${issuesOf(parsed.error)}`);
        return parsed.data;
      });
    },
    onChange(listener) {
      listeners.push(listener);
    },
  };
}
