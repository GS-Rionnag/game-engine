import { isDeepStrictEqual } from "node:util";
import {
  type AccountsListResponse,
  AccountUsage,
  type UsageProvider,
  UsageSnapshot,
} from "@ce/contracts";
import type { ResolvedAccount } from "./engine-client";
import type { UsageProbeResult } from "./host-protocol";

/** Main-side owner of the usage numbers: probes through the engine host, caches, keeps the last good. */
export interface UsageServiceDeps {
  engine: {
    /** Never rejects (the engine client turns every failure into `probe-failed`). */
    usage(
      req: { provider: "claude"; account: ResolvedAccount } | { provider: "codex" },
    ): Promise<UsageProbeResult>;
  };
  accounts: {
    list(): Promise<AccountsListResponse>;
    resolveAccountEnv(id: string | undefined): Promise<ResolvedAccount>;
  };
  now: () => number;
  /** Calls `fn` every `ms` until the returned function is called. */
  setTimer: (fn: () => void, ms: number) => () => void;
  /** Fires with the new snapshot only when something in it changed. */
  onChanged: (snapshot: UsageSnapshot) => void;
  /** Receives fixed lines only (default `console.warn`); never account data. */
  log?: (line: string) => void;
}

export interface UsageRefreshOptions {
  provider?: UsageProvider;
  accountId?: string;
  /** If a probe is already running, wait for it and probe once more (e.g. after a usage-limit failure). */
  force?: boolean;
}

const POLL_MS = 5 * 60_000;
const DEFAULT_MAX_AGE_MS = 60_000;
const CODEX_ID = "codex-default";
/** The pseudo-account the discovery scan uses for status checks; it is never a real account to probe. */
const DISCOVERY_ID = "discovery";
const MAX_ACCOUNTS_PER_PROVIDER = 16;

type View = Omit<AccountUsage, "provider" | "accountId" | "label">;
type Good = Pick<View, "checkedAt" | "windows" | "plan" | "resetCredits">;

interface Target {
  key: string;
  provider: UsageProvider;
  accountId: string;
  label: string;
}

interface Entry {
  label: string;
  /** When the last probe settled; drives `ensureFresh` (a failed probe's `checkedAt` stays old). */
  attemptedAt?: number;
  /** Last successful numbers, kept while later probes fail. */
  good?: Good;
  /** What the snapshot shows; absent = not probed yet, or omitted (Codex not installed). */
  view?: View;
  inflight?: Promise<void>;
  followUp?: Promise<void>;
}

const LOGIN_GONE: ReadonlySet<string> = new Set(["signed-out", "unsupported"]);
const PROBE_FAILED = { reason: "probe-failed" } as const;

export function createUsageService(deps: UsageServiceDeps) {
  const { engine, accounts, now, setTimer, onChanged } = deps;
  const log = deps.log ?? ((line: string) => console.warn(line));
  const entries = new Map<string, Entry>();
  let order: Target[] = [];
  let latest: UsageSnapshot = { providers: [], generatedAt: now() };
  let cancelPoll: (() => void) | undefined;
  let disposed = false;

  async function targets(): Promise<Target[] | undefined> {
    let list: AccountsListResponse;
    try {
      list = await accounts.list();
    } catch {
      return undefined;
    }
    const claude = list.accounts
      .filter((a) => a.enabled && a.id !== DISCOVERY_ID)
      .map(
        (a): Target => ({
          key: `claude:${a.id}`,
          provider: "claude",
          accountId: a.id,
          label: a.displayName,
        }),
      );
    return [...claude, { key: "codex", provider: "codex", accountId: CODEX_ID, label: "Codex" }];
  }

  function reconcile(list: Target[]): void {
    order = list;
    const keys = new Set(list.map((t) => t.key));
    for (const key of [...entries.keys()]) if (!keys.has(key)) entries.delete(key);
    for (const t of list) {
      const entry = entries.get(t.key);
      if (entry) entry.label = t.label;
    }
  }

  /** The snapshot for the entries as they are now, or undefined if it fails its own schema. */
  function assemble(): UsageSnapshot | undefined {
    const rows: Record<UsageProvider, AccountUsage[]> = { claude: [], codex: [] };
    for (const t of order) {
      const entry = entries.get(t.key);
      if (!entry?.view) continue;
      rows[t.provider].push({
        provider: t.provider,
        accountId: t.accountId,
        label: entry.label,
        ...entry.view,
      });
    }
    const providers = (["claude", "codex"] as const)
      .filter((p) => rows[p].length > 0)
      .map((provider) => ({
        provider,
        accounts: rows[provider].slice(0, MAX_ACCOUNTS_PER_PROVIDER),
      }));
    const parsed = UsageSnapshot.safeParse({ providers, generatedAt: now() });
    if (parsed.success) return parsed.data;
    log("usage: the assembled snapshot failed validation; keeping the previous one");
    return undefined;
  }

  function publish(): void {
    if (disposed) return;
    const next = assemble();
    if (!next) return;
    const changed = !isDeepStrictEqual(latest.providers, next.providers);
    latest = next;
    if (!changed) return;
    try {
      onChanged(next);
    } catch {
      // A failing listener must not break refreshing.
    }
  }

  /** Folds one probe result into the entry, keeping the last good numbers when the probe failed. */
  function apply(t: Target, entry: Entry, result: UsageProbeResult): void {
    const unavailable = result.unavailable;
    let view: View | undefined;
    if (unavailable === undefined) {
      view = {
        checkedAt: result.checkedAt,
        windows: result.windows,
        ...(result.plan !== undefined && { plan: result.plan }),
        ...(result.resetCredits !== undefined && { resetCredits: result.resetCredits }),
      };
      entry.good = result.windows.length > 0 ? view : undefined;
    } else if (t.provider === "codex" && unavailable.reason === "not-installed") {
      // Users without Codex get no Codex row at all.
      entry.good = undefined;
      view = undefined;
    } else if (entry.good && !LOGIN_GONE.has(unavailable.reason)) {
      // A transient failure keeps the last numbers (flagged stale); a signed-out or unsupported
      // account must never keep numbers from a login it no longer has.
      view = { ...entry.good, stale: true, unavailable };
    } else {
      entry.good = undefined;
      view = {
        checkedAt: result.checkedAt,
        windows: [],
        ...(result.plan !== undefined && { plan: result.plan }),
        unavailable,
      };
    }
    if (view !== undefined) {
      const valid = AccountUsage.safeParse({
        provider: t.provider,
        accountId: t.accountId,
        label: t.label,
        ...view,
      });
      if (!valid.success) {
        log("usage: dropped an account whose usage failed validation");
        view = undefined;
        entry.good = undefined;
      }
    }
    entry.view = view;
  }

  async function execute(t: Target, entry: Entry): Promise<void> {
    let result: UsageProbeResult;
    try {
      if (t.provider === "claude") {
        // An unresolvable account (gone, secret unreadable) is not "signed out": signing in again
        // would not help, so it reads as a failed probe and is never sent to the host.
        const account = await accounts.resolveAccountEnv(t.accountId);
        // Quit while resolving: do not fork the host again for a result nobody will read.
        if (disposed) return;
        result = await engine.usage({ provider: "claude", account });
      } else {
        result = await engine.usage({ provider: "codex" });
      }
    } catch {
      result = { checkedAt: now(), windows: [], unavailable: PROBE_FAILED };
    }
    if (disposed) return;
    apply(t, entry, result);
    entry.attemptedAt = now();
    publish();
  }

  function start(t: Target, entry: Entry): Promise<void> {
    const pending = execute(t, entry).finally(() => {
      if (entry.inflight === pending) entry.inflight = undefined;
    });
    entry.inflight = pending;
    return pending;
  }

  /** One probe per account at a time; `force` queues exactly one more behind the running one. */
  function probe(t: Target, force: boolean): Promise<void> {
    let entry = entries.get(t.key);
    if (!entry) {
      entry = { label: t.label };
      entries.set(t.key, entry);
    }
    const running = entry.inflight;
    if (!running) return start(t, entry);
    if (!force) return running;
    const current = entry;
    current.followUp ??= running
      .catch(() => undefined)
      .then(() => {
        try {
          return disposed ? undefined : (current.inflight ?? start(t, current));
        } finally {
          current.followUp = undefined;
        }
      });
    return current.followUp;
  }

  async function run(opts: UsageRefreshOptions, maxAgeMs?: number): Promise<UsageSnapshot> {
    if (disposed) return latest;
    const list = await targets();
    if (list === undefined || disposed) return latest;
    reconcile(list);
    publish();
    const wanted = list.filter((t) => {
      if (opts.provider !== undefined && t.provider !== opts.provider) return false;
      if (opts.accountId !== undefined && t.accountId !== opts.accountId) return false;
      if (maxAgeMs === undefined) return true;
      const entry = entries.get(t.key);
      return entry?.attemptedAt === undefined || now() - entry.attemptedAt > maxAgeMs;
    });
    // A probe that throws while folding its result must not reject the caller.
    await Promise.allSettled(wanted.map((t) => probe(t, opts.force === true)));
    return latest;
  }

  return {
    /** The cached snapshot; never probes. */
    snapshot: (): UsageSnapshot => latest,
    /** Probes now (joining a probe already running per account) and resolves with the new snapshot. */
    refresh: (opts: UsageRefreshOptions = {}): Promise<UsageSnapshot> => run(opts),
    /** Probes only the accounts last tried more than `maxAgeMs` ago (or never). */
    ensureFresh: (maxAgeMs: number = DEFAULT_MAX_AGE_MS): Promise<UsageSnapshot> =>
      run({}, maxAgeMs),
    /** Polls every 5 minutes while the app window is focused, and not at all otherwise. */
    setFocused(focused: boolean): void {
      if (focused && !disposed) {
        if (cancelPoll !== undefined) return;
        cancelPoll = setTimer(() => void run({}), POLL_MS);
        // Blurring cancels the timer, so a window refocused more often than every 5 minutes would
        // never see it fire: catch up on focus, but only if the numbers are older than the interval.
        void run({}, POLL_MS);
      } else {
        cancelPoll?.();
        cancelPoll = undefined;
      }
    },
    dispose(): void {
      disposed = true;
      cancelPoll?.();
      cancelPoll = undefined;
    },
  };
}
