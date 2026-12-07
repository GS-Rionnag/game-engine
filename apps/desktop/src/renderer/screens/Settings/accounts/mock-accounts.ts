import type {
  AccountCandidate,
  AccountStatus,
  AccountsListResponse,
  AccountUsage,
  ClaudeAccount,
  ClaudeAccountInput,
  EnvVar,
  PickDirResponse,
  RescanResponse,
  SignInMethod,
  SignInProgress,
  UsageRefreshRequest,
  UsageSnapshot,
  UsageWindow,
} from "@ce/contracts";
import { fn } from "storybook/test";

/** Story fixtures: made-up people and paths only. */
export const FIXTURE_ACCOUNTS = {
  personal: {
    id: "claude-default",
    driver: "claude",
    displayName: "Claude",
    enabled: true,
    managedConfigDir: false,
    env: [],
  },
  work: {
    id: "claude-work",
    driver: "claude",
    displayName: "Claude Work",
    enabled: true,
    configDir: "C:\\Users\\sam\\.claude_work",
    managedConfigDir: false,
    env: [],
  },
  lab: {
    id: "claude-lab",
    driver: "claude",
    displayName: "Claude Lab",
    enabled: true,
    binaryPath: "D:\\tools\\claude\\claude.exe",
    configDir: "C:\\Users\\sam\\AppData\\Roaming\\Character Engine\\accounts\\claude-lab\\claude",
    managedConfigDir: true,
    env: [],
  },
  /** An API-key account behind a proxy: one plain variable and one saved secret (its value is never listed). */
  proxy: {
    id: "claude-proxy",
    driver: "claude",
    displayName: "Claude via proxy",
    enabled: true,
    configDir: "C:\\Users\\sam\\.claude_proxy",
    managedConfigDir: false,
    env: [
      { name: "ANTHROPIC_BASE_URL", sensitive: false, value: "https://llm-proxy.example.com" },
      { name: "ANTHROPIC_API_KEY", sensitive: true, hasSecret: true },
    ],
  },
} satisfies Record<string, ClaudeAccount>;

const CLI = {
  installed: true,
  version: "2.1.330",
  path: "C:\\Users\\sam\\.local\\bin\\claude.exe",
};

export const FIXTURE_STATUS = {
  signedIn: {
    ...CLI,
    loggedIn: true,
    authMethod: "claude.ai",
    email: "sam.rivera@example.com",
    orgName: "Example Studio",
    plan: "max",
    checkedAt: 1_765_000_000_000,
  },
  signedOut: { ...CLI, loggedIn: false, authMethod: "none", checkedAt: 1_765_000_000_000 },
  missing: { installed: false, checkedAt: 1_765_000_000_000 },
  error: {
    ...CLI,
    error: "Claude Code didn't answer within 10 seconds",
    checkedAt: 1_765_000_000_000,
  },
} satisfies Record<string, AccountStatus>;

/** A folder `rescan` finds; `alreadyAdded` is otherwise worked out from the accounts at scan time. */
type MockCandidate = Omit<AccountCandidate, "alreadyAdded"> & { alreadyAdded?: boolean };

export interface MockAccountsOptions {
  accounts: ClaudeAccount[];
  defaultAccountId?: string;
  /** Per account id; an id without an entry never answers (stays "checking"). */
  statuses?: Record<string, AccountStatus>;
  /** The first `list` answers after this long (main seeding on first run); `Infinity` never answers. */
  firstListDelayMs?: number;
  /** Delay before a status answer, ms. */
  statusDelayMs?: number;
  /** How a sign-in plays out (see `MockSignIn`). */
  signIn?: MockSignIn;
  /** Delay before `upsert` answers, ms (a slow save). */
  upsertDelayMs?: number;
  /** `signOut` answers `{ ok: false, error }` with this. */
  signOutError?: string;
  /** `upsert` rejects with this (main refusing a save), like an IPC error would arrive. */
  upsertError?: string;
  /** What the folder dialog answers; `null` = cancelled. Default: cancelled. */
  pickDirPath?: string | null;
  /** Folders `rescan` finds (default: all of `FIXTURE_CANDIDATES`); `alreadyAdded` is worked out at scan time. */
  candidates?: MockCandidate[];
  /** Delay before `rescan` answers, ms. */
  rescanDelayMs?: number;
}

/** Story fixtures: folders found on a made-up computer. */
export const FIXTURE_CANDIDATES = {
  home: {
    configDir: "C:\\Users\\sam\\.claude",
    displayName: "Claude",
    source: "home",
    // Main says so: the default account uses Claude's default folder, which is this one.
    alreadyAdded: true,
    status: { installed: true, version: "2.1.330", loggedIn: false, checkedAt: 1_765_000_000_000 },
  },
  work: {
    configDir: "C:\\Users\\sam\\.claude_work",
    displayName: "Claude Work",
    source: "scan",
    status: { installed: true, version: "2.1.330", loggedIn: true, checkedAt: 1_765_000_000_000 },
  },
  research: {
    configDir: "C:\\Users\\sam\\.claude_research",
    displayName: "Claude Research",
    source: "t3",
    status: { installed: true, version: "2.1.330", loggedIn: true, checkedAt: 1_765_000_000_000 },
  },
} satisfies Record<string, MockCandidate>;

/** Where the mock "makes" a managed folder. */
const MANAGED_ROOT = "C:\\Users\\sam\\AppData\\Roaming\\Character Engine\\accounts";

/** Applies an upsert payload like main: secret values are kept out of the stored account (only `hasSecret`). */
function storedAccount(
  input: ClaudeAccountInput,
  existing: ClaudeAccount | undefined,
): ClaudeAccount {
  const env: EnvVar[] = input.env.map((v) => {
    if (!v.sensitive)
      return {
        name: v.name,
        sensitive: false,
        ...(v.value !== undefined ? { value: v.value } : {}),
      };
    const before = existing?.env.find((e) => e.name.toUpperCase() === v.name.toUpperCase());
    const hasSecret = v.value !== undefined ? true : v.clear ? false : before?.hasSecret === true;
    return { name: v.name, sensitive: true, hasSecret };
  });
  const configDir = input.managedConfigDir
    ? `${MANAGED_ROOT}\\${input.id}\\claude`
    : input.configDir;
  return {
    id: input.id,
    driver: "claude",
    displayName: input.displayName,
    enabled: input.enabled,
    ...(input.binaryPath !== undefined ? { binaryPath: input.binaryPath } : {}),
    ...(configDir !== undefined ? { configDir } : {}),
    managedConfigDir: input.managedConfigDir,
    env,
  };
}

/**
 * A sign-in: "starting" at once, then "waiting-for-browser" (with `url` unless it is `null`) after `stepMs`, then
 * after another `stepMs` the outcome. "hold" waits for Cancel (or a story's `emit`). Signed in flips the account's
 * status to signed in, like the real CLI's folder would.
 */
export interface MockSignIn {
  url?: string | null;
  outcome?: "hold" | "signed-in" | "failed";
  error?: string;
  stepMs?: number;
}

/** A made-up manual sign-in link (the real one carries secrets; this one carries nothing). */
export const FIXTURE_SIGN_IN_URL = "https://claude.ai/oauth/example";

/** An in-memory `window.ce.accounts` that applies edits like main does (default moves off a removed account). */
export function mockAccounts(opts: MockAccountsOptions) {
  let accounts = opts.accounts.map((a) => ({ ...a }));
  let defaultAccountId = opts.defaultAccountId;
  let firstDelay = opts.firstListDelayMs ?? 0;
  const delay = opts.statusDelayMs ?? 120;
  const statuses: Record<string, AccountStatus> = { ...opts.statuses };
  const listeners = new Set<(progress: SignInProgress) => void>();
  const timers = new Map<string, ReturnType<typeof setTimeout>[]>();
  const emit = (progress: SignInProgress) => {
    for (const listener of listeners) listener(progress);
  };
  const stopTimers = (id: string) => {
    for (const t of timers.get(id) ?? []) clearTimeout(t);
    timers.delete(id);
  };
  const script: MockSignIn & { stepMs: number } = {
    url: FIXTURE_SIGN_IN_URL,
    outcome: "hold",
    stepMs: 250,
    ...opts.signIn,
  };
  const pickDefault = () => {
    const kept = accounts.find((a) => a.id === defaultAccountId);
    defaultAccountId = kept?.enabled ? kept.id : accounts.find((a) => a.enabled)?.id;
  };
  const snapshot = (): AccountsListResponse => ({
    accounts: accounts.map((a) => ({ ...a })),
    ...(defaultAccountId !== undefined ? { defaultAccountId } : {}),
  });

  return {
    list: fn(async (): Promise<AccountsListResponse> => {
      const wait = firstDelay;
      firstDelay = 0;
      if (wait === Number.POSITIVE_INFINITY) return new Promise<never>(() => {});
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      return snapshot();
    }),
    status: fn(
      (id: string) =>
        new Promise<AccountStatus>((resolve) => {
          const answer = statuses[id];
          if (answer) setTimeout(() => resolve({ ...answer, checkedAt: Date.now() }), delay);
        }),
    ),
    setDefault: fn(async (id: string) => {
      const account = accounts.find((a) => a.id === id);
      if (!account?.enabled)
        throw new Error(`Turn ${account?.displayName} on before making it the default`);
      defaultAccountId = id;
    }),
    /** Adds or replaces by id, like main. Secret values never reach the stored account. */
    upsert: fn(async (input: ClaudeAccountInput): Promise<ClaudeAccount> => {
      if (opts.upsertDelayMs) await new Promise((r) => setTimeout(r, opts.upsertDelayMs));
      if (opts.upsertError) {
        throw new Error(
          `Error invoking remote method 'ce:accounts:upsert': Error: ${opts.upsertError}`,
        );
      }
      const current = accounts.find((a) => a.id === input.id);
      const next = storedAccount(input, current);
      accounts = current
        ? accounts.map((a) => (a.id === input.id ? next : a))
        : [...accounts, next];
      if (!current && statuses[input.id] === undefined)
        statuses[input.id] = { ...FIXTURE_STATUS.signedOut };
      pickDefault();
      return { ...next };
    }),
    pickDir: fn(async (): Promise<PickDirResponse> => {
      await new Promise((r) => setTimeout(r, 40));
      return opts.pickDirPath ? { path: opts.pickDirPath } : {};
    }),
    rescan: fn(async (): Promise<RescanResponse> => {
      await new Promise((r) => setTimeout(r, opts.rescanDelayMs ?? 150));
      const used = new Set(accounts.map((a) => a.configDir?.toLowerCase()));
      return {
        candidates: (opts.candidates ?? Object.values<MockCandidate>(FIXTURE_CANDIDATES)).map(
          (c) => ({
            ...c,
            alreadyAdded: c.alreadyAdded === true || used.has(c.configDir.toLowerCase()),
          }),
        ),
      };
    }),
    remove: fn(async (id: string, _deleteManagedDir: boolean) => {
      accounts = accounts.filter((a) => a.id !== id);
      pickDefault();
    }),
    signIn: fn(async (id: string, _method: SignInMethod) => {
      stopTimers(id);
      emit({ id, state: "starting" });
      const { url, outcome, error, stepMs } = script;
      const later = (ms: number, run: () => void) => setTimeout(run, ms);
      const steps = [
        later(stepMs, () =>
          emit({ id, state: "waiting-for-browser", ...(typeof url === "string" ? { url } : {}) }),
        ),
      ];
      if (outcome === "signed-in") {
        steps.push(
          later(stepMs * 2, () => {
            statuses[id] = { ...FIXTURE_STATUS.signedIn };
            emit({ id, state: "signed-in" });
          }),
        );
      } else if (outcome === "failed") {
        steps.push(
          later(stepMs * 2, () => emit({ id, state: "failed", ...(error ? { error } : {}) })),
        );
      }
      timers.set(id, steps);
    }),
    signInCancel: fn(async (id: string) => {
      stopTimers(id);
      setTimeout(() => emit({ id, state: "canceled" }), 60);
    }),
    signOut: fn(async (id: string): Promise<{ ok: boolean; error?: string }> => {
      await new Promise((r) => setTimeout(r, 80));
      if (opts.signOutError) return { ok: false, error: opts.signOutError };
      statuses[id] = { ...FIXTURE_STATUS.signedOut };
      return { ok: true };
    }),
    onSignInProgress: fn((callback: (progress: SignInProgress) => void) => {
      listeners.add(callback);
      return () => {
        listeners.delete(callback);
      };
    }),
    /** Stories: send a progress message as main would. */
    emit,
    /** How many components listen to sign-in progress right now. */
    listenerCount: () => listeners.size,
  };
}

export type MockAccountsApi = ReturnType<typeof mockAccounts>;

/** Installs the mock as `window.ce.accounts` for one story; returns the cleanup. */
export function installAccounts(api: MockAccountsApi): () => void {
  const w = window as unknown as { ce?: unknown };
  const before = w.ce;
  w.ce = { ...(before as object | undefined), accounts: api };
  return () => {
    w.ce = before;
  };
}

/** Fixed clock for the usage fixtures below: every countdown and pace tick is computed against it. */
export const USAGE_NOW = 1_800_000_000_000;
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const usageWindow = (
  id: string,
  kind: "session" | "weekly",
  label: string,
  usedPercent: number,
  resetsIn: number,
  modelName?: string,
): UsageWindow => ({
  id,
  kind,
  label,
  usedPercent,
  windowMins: kind === "session" ? 300 : 10_080,
  resetsAt: USAGE_NOW + resetsIn,
  ...(modelName ? { modelName } : {}),
});

const usageOf = (
  accountId: string,
  label: string,
  windows: UsageWindow[],
  extra: Partial<AccountUsage> = {},
): AccountUsage => ({
  provider: "claude",
  accountId,
  label,
  plan: "max",
  checkedAt: USAGE_NOW,
  windows,
  ...extra,
});

/** Story fixtures: one account's usage in each state the Accounts card has words for. */
export const FIXTURE_USAGE = {
  /** Session 12 % left, weekly 54 %, and a per-model weekly (Fable) — the full card. */
  healthy: usageOf("claude-default", "Claude", [
    usageWindow("five_hour", "session", "Session", 88, HOUR + 20 * MIN),
    usageWindow("seven_day", "weekly", "Weekly", 46, 5 * DAY + 7 * HOUR),
    usageWindow("seven_day_fable", "weekly", "Weekly · Fable", 6, 5 * DAY, "Fable"),
  ]),
  plenty: usageOf("claude-default", "Claude", [
    usageWindow("five_hour", "session", "Session", 31, 3 * HOUR + 5 * MIN),
    usageWindow("seven_day", "weekly", "Weekly", 38, 3 * DAY + 4 * HOUR),
  ]),
  spent: usageOf("claude-default", "Claude", [
    usageWindow("five_hour", "session", "Session", 100, 40 * MIN),
    usageWindow("seven_day", "weekly", "Weekly", 100, DAY + 2 * HOUR),
  ]),
  stale: usageOf(
    "claude-default",
    "Claude",
    [
      usageWindow("five_hour", "session", "Session", 64, 2 * HOUR),
      usageWindow("seven_day", "weekly", "Weekly", 41, 4 * DAY),
    ],
    { checkedAt: USAGE_NOW - 12 * MIN, stale: true, unavailable: { reason: "probe-failed" } },
  ),
  failed: usageOf("claude-default", "Claude", [], { unavailable: { reason: "probe-failed" } }),
  unsupported: usageOf("claude-default", "Claude", [], { unavailable: { reason: "unsupported" } }),
  signedOut: usageOf("claude-default", "Claude", [], { unavailable: { reason: "signed-out" } }),
} satisfies Record<string, AccountUsage>;

/** The same fixture, filed under another account id. */
export const usageFor = (id: string, usage: AccountUsage): AccountUsage => ({
  ...usage,
  accountId: id,
});

/** An in-memory `window.ce.usage`: `get` answers the current snapshot, `push` sends a new one to every listener. */
export function mockUsage(first: UsageSnapshot) {
  let current = first;
  const listeners = new Set<(s: UsageSnapshot) => void>();
  return {
    get: fn(async () => current),
    refresh: fn(async (_request?: UsageRefreshRequest) => current),
    onChange: fn((callback: (s: UsageSnapshot) => void) => {
      listeners.add(callback);
      return () => {
        listeners.delete(callback);
      };
    }),
    /** Stories: main pushes a newer snapshot. */
    push: (next: UsageSnapshot) => {
      current = next;
      for (const l of listeners) l(next);
    },
    listenerCount: () => listeners.size,
  };
}

export type MockUsageApi = ReturnType<typeof mockUsage>;

/** One Claude-only snapshot of the given accounts. */
export const usageSnapshot = (
  accounts: AccountUsage[],
  generatedAt = USAGE_NOW,
): UsageSnapshot => ({
  providers: [{ provider: "claude", accounts }],
  generatedAt,
});
