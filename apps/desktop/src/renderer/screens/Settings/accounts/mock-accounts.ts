import type {
  AccountStatus,
  AccountsListResponse,
  ClaudeAccount,
  SignInMethod,
  SignInProgress,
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
    upsert: fn(async (input: Parameters<Window["ce"]["accounts"]["upsert"]>[0]) => {
      if (opts.upsertDelayMs) await new Promise((r) => setTimeout(r, opts.upsertDelayMs));
      const current = accounts.find((a) => a.id === input.id);
      if (!current) throw new Error("That account doesn't exist");
      const next = { ...current, enabled: input.enabled };
      accounts = accounts.map((a) => (a.id === input.id ? next : a));
      pickDefault();
      return next;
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
