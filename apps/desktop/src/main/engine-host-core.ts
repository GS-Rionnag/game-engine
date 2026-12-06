import { stat } from "node:fs/promises";
import path from "node:path";
import type {
  AccountStatus,
  BuildFailReason,
  DatasetWorld,
  EngineEvent,
  ProviderStatus,
  SignInProgress,
  SubmitAnswersRequest,
  UsageUnavailableReason,
} from "@ce/contracts";
import { type DatasetIssue, loadDataset } from "@ce/world";
import { HostCommand, HostMessage, type UsageProbeResult } from "./host-protocol";
import type { HostProvider, ResolvedAccount } from "./host-provider";
import { isTerminalEvent } from "./ipc-routing";

interface HostRunOptions {
  prompt: string;
  /** The dataset world the build runs on. */
  dataset: DatasetWorld;
  worldId: string;
  buildId: string;
  /** The account main resolved for this build; absent means the process's own Claude setup. */
  account?: ResolvedAccount;
  signal: AbortSignal;
  onEvent: (event: EngineEvent) => void;
}

/** What the host needs from a running build (the engine run handle satisfies it). */
export interface HostBuild {
  submitAnswers(answers: SubmitAnswersRequest["answers"]): void;
  /** Settles when the build ends; rejects if it failed. */
  done: Promise<unknown>;
}
export type HostRun = (options: HostRunOptions) => HostBuild;

export interface HostControllerOptions {
  run: HostRun;
  /**
   * Loads `<worldsDir>/<worldId>/data/` for an id already validated as a safe slug; rejects with a
   * plain, user-facing message (it becomes the `detail` of the build's `build.failed`).
   */
  loadDataset: (worldId: string) => Promise<DatasetWorld>;
  /** A Claude provider for the account (or the plain one when none); built per command. */
  providerFor: (account: ResolvedAccount | undefined) => HostProvider;
  /** Reads Codex usage from the default home (the engine's `readCodexUsage`; never throws there). */
  readCodexUsage: () => Promise<UsageProbeResult>;
  post: (message: HostMessage) => void;
  /** Ends the host process. */
  exit: (code: number) => void;
  /** How long shutdown waits for aborted builds to settle before exiting anyway. */
  shutdownGraceMs?: number;
}

interface TrackedBuild {
  controller: AbortController;
  handle?: HostBuild;
}

/** The engine host's command handling, free of Electron so it can be unit-tested. */
/**
 * Dataset loader for the host: reads `<worldsDir>/<worldId>/data/`, logs data issues here (dataset
 * content goes nowhere else) and throws a plain message when the world has no `data/` folder.
 */
export function createDatasetLoader(
  worldsDir: string,
  log: (line: string) => void = (line) => console.warn(line),
): (worldId: string) => Promise<DatasetWorld> {
  return async (worldId) => {
    const dir = path.join(worldsDir, worldId);
    const hasData = await stat(path.join(dir, "data")).then(
      (s) => s.isDirectory(),
      () => false,
    );
    if (!hasData) throw new Error(`World "${worldId}" has no data/ folder to build from.`);
    const { world, issues } = await loadDataset(dir);
    for (const issue of issues) log(`dataset ${worldId}: ${describeIssue(issue)}`);
    return world;
  };
}

function describeIssue(issue: DatasetIssue): string {
  return issue.kind === "duplicate-slug"
    ? `duplicate slug ${issue.slug}`
    : `dangling ${issue.type} ${issue.fromSlug} -> ${issue.toSlug} (missing ${issue.missing.join(", ")})`;
}

/** The only texts an unavailable usage result can carry out of the host: one fixed line per reason. */
const UNAVAILABLE_MESSAGES: Record<UsageUnavailableReason, string> = {
  "signed-out": "Sign in to see usage.",
  unsupported: "This account has no subscription usage limits.",
  "probe-failed": "Couldn't read usage.",
  offline: "Offline.",
  "not-installed": "Not installed.",
};

/**
 * The reply for one usage request; a probe result that is missing or invalid becomes `probe-failed`.
 * Whatever message a probe attached is replaced by the fixed line for its reason, so only numbers and
 * fixed text leave the host.
 */
function usageMessage(requestId: string, result: unknown): HostMessage {
  const message = HostMessage.safeParse({ kind: "usageResult", requestId, result });
  if (message.success && message.data.kind === "usageResult") {
    const { unavailable, ...rest } = message.data.result;
    if (unavailable === undefined) return message.data;
    return {
      kind: "usageResult",
      requestId,
      result: {
        ...rest,
        unavailable: {
          reason: unavailable.reason,
          message: UNAVAILABLE_MESSAGES[unavailable.reason],
        },
      },
    };
  }
  return {
    kind: "usageResult",
    requestId,
    result: { checkedAt: Date.now(), windows: [], unavailable: { reason: "probe-failed" } },
  };
}

export function createHostController({
  run,
  loadDataset: loadDatasetWorld,
  providerFor,
  readCodexUsage,
  post,
  exit,
  shutdownGraceMs = 1_500,
}: HostControllerOptions) {
  const builds = new Map<string, TrackedBuild>();
  /** Every in-flight build pipeline (dataset load + run), so shutdown can wait for them. */
  const pipelines = new Set<Promise<unknown>>();
  const datasets = new Map<string, Promise<DatasetWorld>>();
  /** At most one sign-in per account id. */
  const signIns = new Map<string, AbortController>();
  /** Every in-flight sign-in run (including superseded ones), so shutdown can wait for them. */
  const signInRuns = new Set<Promise<unknown>>();
  /** In-flight usage probes by "provider:accountId": the requestIds waiting on each one's result. */
  const usageProbes = new Map<string, string[]>();
  let shuttingDown = false;

  function dataset(worldId: string): Promise<DatasetWorld> {
    let cached = datasets.get(worldId);
    if (!cached) {
      cached = loadDatasetWorld(worldId);
      // A failed load is not cached, so a fixed dataset is picked up by the next build.
      datasets.set(worldId, cached);
      cached.catch(() => datasets.delete(worldId));
    }
    return cached;
  }

  function start(
    buildId: string,
    prompt: string,
    worldId: string,
    account: ResolvedAccount | undefined,
  ): void {
    if (shuttingDown || builds.has(buildId)) return;
    const tracked: TrackedBuild = { controller: new AbortController() };
    builds.set(buildId, tracked);
    const { signal } = tracked.controller;
    let lastSeq = -1;
    let closed = false;
    const onEvent = (event: EngineEvent): void => {
      lastSeq = event.seq;
      if (isTerminalEvent(event)) closed = true;
      post({ kind: "event", event });
    };
    // The engine reports its own failures as build.failed before rejecting; synthesize one
    // only if it did not (a failed world load, a crash, cancellation before the engine ran).
    const fail = (reason: BuildFailReason, detail?: string): void => {
      if (closed) return;
      onEvent({
        type: "build.failed",
        buildId,
        seq: lastSeq + 1,
        at: new Date().toISOString(),
        reason,
        ...(detail ? { detail } : {}),
      });
    };

    const pipeline = dataset(worldId)
      .then(
        (loaded) => {
          if (signal.aborted) return fail("cancelled");
          tracked.handle = run({
            prompt,
            dataset: loaded,
            worldId,
            buildId,
            signal,
            onEvent,
            ...(account !== undefined && { account }),
          });
          return tracked.handle.done;
        },
        (error: unknown) => fail("exited", error instanceof Error ? error.message : undefined),
      )
      .catch(() => fail(signal.aborted ? "cancelled" : "exited"))
      .finally(() => {
        builds.delete(buildId);
        pipelines.delete(pipeline);
      });
    pipelines.add(pipeline);
  }

  function status(): void {
    Promise.resolve()
      .then(() => providerFor(undefined).detect())
      .catch((): ProviderStatus => ({ installed: false }))
      .then((providerStatus) =>
        post({
          kind: "status",
          status: { providers: [{ id: "claude", status: providerStatus }] },
        }),
      );
  }

  function accountStatus(requestId: string, account: ResolvedAccount): void {
    Promise.resolve()
      .then(() => providerFor(account).authStatus())
      .catch(
        // Never the thrown message: it could carry a path or a value.
        (): AccountStatus => ({
          installed: false,
          checkedAt: Date.now(),
          error: "Couldn't check this account.",
        }),
      )
      .then((accountState) => post({ kind: "accountStatus", requestId, status: accountState }));
  }

  function signIn(
    requestId: string,
    method: Extract<HostCommand, { kind: "signIn" }>["method"],
    account: ResolvedAccount,
  ): void {
    if (shuttingDown) return;
    const id = account.accountId;
    signIns.get(id)?.abort();
    const controller = new AbortController();
    signIns.set(id, controller);
    const progress = (update: Omit<SignInProgress, "id">): void =>
      post({ kind: "signInProgress", requestId, progress: { id, ...update } });
    const attempt: Promise<void> = Promise.resolve()
      .then(() => providerFor(account).signIn(method, progress, controller.signal))
      .catch(() => {
        try {
          progress({ state: "failed", error: "Sign-in failed." });
        } catch {
          // A failing post must not turn into an unhandled rejection.
        }
      })
      .finally(() => {
        // A newer sign-in for the same account may already have replaced this one.
        if (signIns.get(id) === controller) signIns.delete(id);
        signInRuns.delete(attempt);
      })
      .catch(() => {});
    signInRuns.add(attempt);
  }

  function signOut(requestId: string, account: ResolvedAccount): void {
    Promise.resolve()
      .then(() => providerFor(account).signOut())
      .catch((): { ok: boolean; error?: string } => ({ ok: false, error: "Sign-out failed." }))
      .then((result) =>
        post({
          kind: "signOutResult",
          requestId,
          ok: result.ok,
          ...(result.error !== undefined && { error: result.error.slice(0, 500) }),
        }),
      );
  }

  /**
   * One probe per key at a time: a request that arrives while one runs waits for its result instead of
   * starting another. A throw (never its text) or a result that fails the schema is `probe-failed`.
   */
  function usage(requestId: string, key: string, probe: () => Promise<UsageProbeResult>): void {
    if (shuttingDown) return;
    const waiting = usageProbes.get(key);
    if (waiting) {
      waiting.push(requestId);
      return;
    }
    usageProbes.set(key, [requestId]);
    Promise.resolve()
      .then(probe)
      .then(
        (result) => result,
        (): unknown => undefined,
      )
      .then((result) => {
        const requestIds = usageProbes.get(key) ?? [];
        usageProbes.delete(key);
        if (shuttingDown) return;
        for (const id of requestIds) {
          try {
            post(usageMessage(id, result));
          } catch {
            // One failing post must not starve the other waiting requests.
          }
        }
      })
      .catch(() => {});
  }

  /** Aborts every build, waits (bounded) for them to settle, then ends the process. */
  function shutdown(): void {
    if (shuttingDown) return;
    shuttingDown = true;
    for (const { controller } of builds.values()) controller.abort();
    for (const controller of signIns.values()) controller.abort();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const grace = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, shutdownGraceMs);
    });
    void Promise.race([Promise.allSettled([...pipelines, ...signInRuns]), grace]).then(() => {
      clearTimeout(timer);
      exit(0);
    });
  }

  return {
    /** Handles one raw message from main. Malformed commands are ignored. */
    handle(raw: unknown): void {
      const parsed = HostCommand.safeParse(raw);
      if (!parsed.success) return;
      const cmd = parsed.data;
      switch (cmd.kind) {
        case "start":
          start(cmd.buildId, cmd.prompt, cmd.worldId, cmd.account);
          break;
        case "answers":
          builds.get(cmd.buildId)?.handle?.submitAnswers(cmd.answers);
          break;
        case "message":
          // No Director loop yet: accepted and dropped (WO11.B2b/B3 routes it to the build).
          break;
        case "cancel":
          builds.get(cmd.buildId)?.controller.abort();
          break;
        case "status":
          status();
          break;
        case "accountStatus":
          accountStatus(cmd.requestId, cmd.account);
          break;
        case "signIn":
          signIn(cmd.requestId, cmd.method, cmd.account);
          break;
        case "signInCancel":
          signIns.get(cmd.accountId)?.abort();
          break;
        case "signOut":
          signOut(cmd.requestId, cmd.account);
          break;
        case "usage":
          if (cmd.provider === "claude") {
            const { account } = cmd;
            usage(cmd.requestId, `claude:${account.accountId}`, () => providerFor(account).usage());
          } else {
            usage(cmd.requestId, "codex", readCodexUsage);
          }
          break;
        case "shutdown":
          shutdown();
          break;
      }
    },
  };
}
