import { UsageIpcChannels, UsageRefreshRequest, UsageSnapshot } from "@ce/contracts";
import type { WindowLike } from "./accounts-wiring";
import type { UsageRefreshOptions } from "./usage-service";

/** What the usage handlers need from the main usage service. */
export interface UsageIpcService {
  snapshot(): UsageSnapshot;
  refresh(opts?: UsageRefreshOptions): Promise<UsageSnapshot>;
  ensureFresh(maxAgeMs?: number): Promise<UsageSnapshot>;
}

export interface UsageIpcDeps {
  /** Registers one invoke handler; the caller has already wrapped it with the trusted-sender guard. */
  handle(channel: string, handler: (payload: unknown) => unknown): void;
  service: UsageIpcService;
  now: () => number;
}

/**
 * The renderer's `refresh()` starts a probe for an account at most once per this long: a covered
 * request is answered from the cache. (`get` probes only what is older than the service's own
 * 60-second default.)
 */
export const REFRESH_FLOOR_MS = 30_000;

/** The shape of a `refresh` request, minus the value: where it was wrong, never what was sent. */
function parseRefresh(payload: unknown): UsageRefreshOptions {
  // A bare `refresh()` arrives as no payload at all.
  const parsed = UsageRefreshRequest.safeParse(payload ?? {});
  if (!parsed.success) throw new Error("Invalid request: not a usage refresh request");
  return {
    ...(parsed.data.provider !== undefined && { provider: parsed.data.provider }),
    ...(parsed.data.accountId !== undefined && { accountId: parsed.data.accountId }),
  };
}

/** Shapes a response to its contract: a mismatch is a plain error, never the offending value. */
function parseSnapshot(value: unknown): UsageSnapshot {
  const parsed = UsageSnapshot.safeParse(value);
  if (!parsed.success) throw new Error("Unexpected response from the usage service");
  return parsed.data;
}

/** Pushes a (schema-checked) snapshot to the main window on `ce:usage:changed`. Never throws. */
export function sendUsageChanged(
  getWindow: () => WindowLike | null,
  snapshot: UsageSnapshot,
  log: (line: string) => void = (line) => console.warn(line),
): void {
  const parsed = UsageSnapshot.safeParse(snapshot);
  if (!parsed.success) {
    log("usage: a snapshot failed validation and was not sent");
    return;
  }
  try {
    const window = getWindow();
    if (!window || window.isDestroyed()) return;
    window.webContents.send(UsageIpcChannels.changed, parsed.data);
  } catch {
    // The window went away mid-send; the next change reaches its successor.
  }
}

export function registerUsageIpc(deps: UsageIpcDeps): void {
  const { handle, service, now } = deps;
  /** Refreshes that were let through inside the floor, newest last. */
  let recent: { provider?: string; accountId?: string; at: number }[] = [];

  /** True when a refresh that covers this request (everything, its provider, or that account) ran lately. */
  function covered(opts: UsageRefreshOptions): boolean {
    const t = now();
    recent = recent.filter((r) => t - r.at < REFRESH_FLOOR_MS);
    return recent.some(
      (r) =>
        (r.provider === undefined || r.provider === opts.provider) &&
        (r.accountId === undefined || r.accountId === opts.accountId),
    );
  }

  handle(UsageIpcChannels.get, (payload) => {
    if (payload !== undefined) throw new Error("Invalid request: this call takes no arguments");
    // Opening the meter fetches whatever is older than the service's default age; the numbers
    // arrive on `ce:usage:changed`, so the answer is never held up by a CLI.
    void service.ensureFresh().catch(() => undefined);
    return parseSnapshot(service.snapshot());
  });

  handle(UsageIpcChannels.refresh, async (payload) => {
    const opts = parseRefresh(payload);
    if (covered(opts)) return parseSnapshot(service.snapshot());
    recent.push({
      ...(opts.provider !== undefined && { provider: opts.provider }),
      ...(opts.accountId !== undefined && { accountId: opts.accountId }),
      at: now(),
    });
    return parseSnapshot(await service.refresh(opts));
  });
}
