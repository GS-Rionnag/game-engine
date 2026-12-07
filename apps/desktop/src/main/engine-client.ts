import { randomUUID } from "node:crypto";
import {
  type AccountStatus,
  AnswerRoundRequest,
  ApproveBriefRequest,
  type ApproveBriefResponse,
  CrewControlRequest,
  type CrewSize,
  type CriticPanel,
  type EngineEvent,
  ListProjectFilesRequest,
  type ListProjectFilesResponse,
  ReadProjectFileRequest,
  type ReadProjectFileResponse,
  SendMessageRequest,
  type SignInMethod,
  type SignInProgress,
  type StatusResponse,
  StudioStartBuildRequest,
  type StudioStartBuildResponse,
} from "@ce/contracts";
import type { HostCommand, HostMessage, StudioRefusal, UsageProbeResult } from "./host-protocol";
import { BuildTracker, parseCancelRequest, parseHostMessage } from "./ipc-routing";
import { isAllowedSignInUrl } from "./url-policy";

/** An account as main resolved it for one spawn (secrets included); never log or echo it. */
export type ResolvedAccount = Extract<HostCommand, { kind: "accountStatus" }>["account"];

/** The slice of Electron's UtilityProcess that the client needs (so it can be faked in tests). */
export interface HostHandle {
  postMessage(message: unknown): void;
  kill(): void;
  onMessage(cb: (message: unknown) => void): void;
  onExit(cb: (code: number) => void): void;
}

/**
 * A studio command the host refused or never answered: `code` is a fixed refusal (`busy`, `unsupported`, …), or
 * `timeout` / `stopped` (the host went away). The message is the code, so nothing else crosses IPC.
 */
class StudioCommandError extends Error {
  constructor(readonly code: StudioRefusal | "timeout" | "stopped") {
    super(code);
    this.name = "StudioCommandError";
  }
}

/** The play transport's main end (Q1's `createPlayBridge`): sees every host message first. */
interface EnginePlayHook {
  /** True when `raw` was a play message (handled, valid or not). */
  handle(raw: unknown): boolean;
  /** The host exited: destroy its pool windows. */
  hostExited(): void;
}

/** The customer's settings main adds to a studio start. */
export interface StudioStartExtras {
  account?: ResolvedAccount;
  crew?: CrewSize;
  criticPanel?: CriticPanel;
}

type StudioReply = Extract<HostMessage, { kind: "studioReply" }>;
type ProjectFileReply = Extract<HostMessage, { kind: "projectFile" }>;
type ProjectFilesReply = Extract<HostMessage, { kind: "projectFiles" }>;

export interface EngineClientOptions {
  fork: () => HostHandle;
  sendEvent: (event: EngineEvent) => void;
  /** The play bridge (R5): it gets every host message before the engine protocol does. */
  play?: EnginePlayHook;
  /** How long a studio start may wait for its reply (dataset load + project open; default 120 000). */
  studioStartTimeoutMs?: number;
  /** How long any other studio command or a Peek read may wait (default 20 000). */
  studioTimeoutMs?: number;
  newId?: () => string;
  statusTimeoutMs?: number;
  /** How long an account status check or sign-out may take before it gives up (default 20 000). */
  accountTimeoutMs?: number;
  killGraceMs?: number;
  /** How long a usage probe may take before it gives up as `probe-failed` (default 25 000). */
  usageTimeoutMs?: number;
}

interface PendingStatus {
  resolve: (status: StatusResponse) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface PendingAccountRequest<T> {
  resolve: (value: T) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface PendingSignIn {
  accountId: string;
  onProgress: (progress: SignInProgress) => void;
  settle: () => void;
}

const ENGINE_STOPPED = "The engine stopped.";

/** What a usage request resolves to when the probe could not run or answer: numbers-free, fixed. */
const probeFailed = (): UsageProbeResult => ({
  checkedAt: Date.now(),
  windows: [],
  unavailable: { reason: "probe-failed" },
});
const SIGN_IN_TERMINAL = new Set<SignInProgress["state"]>(["signed-in", "failed", "canceled"]);

/**
 * Main-side owner of the engine host process: forks it lazily, validates everything crossing the
 * boundary in both directions, and turns a host crash into `build.failed` for in-flight builds.
 * A crashed host is re-forked on the next request.
 */
export function createEngineClient(options: EngineClientOptions) {
  const newId = options.newId ?? randomUUID;
  const statusTimeoutMs = options.statusTimeoutMs ?? 15_000;
  const accountTimeoutMs = options.accountTimeoutMs ?? 20_000;
  const killGraceMs = options.killGraceMs ?? 2_000;
  const usageTimeoutMs = options.usageTimeoutMs ?? 25_000;
  const studioStartTimeoutMs = options.studioStartTimeoutMs ?? 120_000;
  const studioTimeoutMs = options.studioTimeoutMs ?? 20_000;
  const tracker = new BuildTracker();
  const pendingStudio = new Map<string, PendingAccountRequest<StudioReply>>();
  const pendingFiles = new Map<string, PendingAccountRequest<ProjectFileReply>>();
  const pendingLists = new Map<string, PendingAccountRequest<ProjectFilesReply>>();
  const pendingStatus: PendingStatus[] = [];
  const pendingAccountStatus = new Map<string, PendingAccountRequest<AccountStatus>>();
  const pendingSignOut = new Map<string, PendingAccountRequest<{ ok: boolean; error?: string }>>();
  const pendingUsage = new Map<string, PendingAccountRequest<UsageProbeResult>>();
  const pendingSignIn = new Map<string, PendingSignIn>();
  /** accountId -> requestId of the sign-in currently owning that account. */
  const signInByAccount = new Map<string, string>();
  let host: HostHandle | undefined;
  const exitWaiters: Array<() => void> = [];

  function send(h: HostHandle, command: HostCommand): void {
    h.postMessage(command);
  }

  function failPendingStatus(error: Error): void {
    for (const p of pendingStatus.splice(0)) {
      clearTimeout(p.timer);
      p.reject(error);
    }
  }

  function dropSignIn(requestId: string): PendingSignIn | undefined {
    const entry = pendingSignIn.get(requestId);
    if (!entry) return undefined;
    pendingSignIn.delete(requestId);
    if (signInByAccount.get(entry.accountId) === requestId) signInByAccount.delete(entry.accountId);
    return entry;
  }

  /** A callback that throws must neither break routing nor become an unhandled rejection. */
  function deliver(entry: PendingSignIn, progress: SignInProgress): void {
    try {
      entry.onProgress(progress);
    } catch {
      // The caller's problem; deliberately not logged (progress may carry a sign-in URL).
    }
  }

  function takeAccountRequest<T>(
    map: Map<string, PendingAccountRequest<T>>,
    requestId: string,
  ): PendingAccountRequest<T> | undefined {
    const entry = map.get(requestId);
    if (!entry) return undefined;
    map.delete(requestId);
    clearTimeout(entry.timer);
    return entry;
  }

  function failPendingAccountRequests(): void {
    for (const id of [...pendingAccountStatus.keys()]) {
      takeAccountRequest(pendingAccountStatus, id)?.resolve({
        installed: false,
        checkedAt: Date.now(),
        error: ENGINE_STOPPED,
      });
    }
    for (const id of [...pendingSignOut.keys()]) {
      takeAccountRequest(pendingSignOut, id)?.resolve({ ok: false, error: ENGINE_STOPPED });
    }
    for (const id of [...pendingUsage.keys()]) {
      takeAccountRequest(pendingUsage, id)?.resolve(probeFailed());
    }
    for (const id of [...pendingStudio.keys()]) {
      takeAccountRequest(pendingStudio, id)?.resolve({
        kind: "studioReply",
        requestId: id,
        ok: false,
      });
    }
    for (const id of [...pendingFiles.keys()]) {
      takeAccountRequest(pendingFiles, id)?.resolve({ kind: "projectFile", requestId: id });
    }
    for (const id of [...pendingLists.keys()]) {
      takeAccountRequest(pendingLists, id)?.resolve({ kind: "projectFiles", requestId: id });
    }
    for (const id of [...pendingSignIn.keys()]) {
      const entry = dropSignIn(id);
      if (!entry) continue;
      deliver(entry, { id: entry.accountId, state: "failed", error: ENGINE_STOPPED });
      entry.settle();
    }
  }

  /** Strips a sign-in URL that is not https on an allowlisted host (the state is kept). */
  function sanitizeProgress(progress: SignInProgress): SignInProgress {
    if (progress.url === undefined || isAllowedSignInUrl(progress.url)) return progress;
    const { url: _dropped, ...rest } = progress;
    return rest;
  }

  function onHostExit(h: HostHandle): void {
    if (host !== h) return;
    host = undefined;
    try {
      options.play?.hostExited();
    } catch {
      // The pool's teardown must not keep the builds from failing.
    }
    for (const event of tracker.failInFlight("engine-crashed")) options.sendEvent(event);
    failPendingStatus(new Error("Engine host exited"));
    failPendingAccountRequests();
    for (const resolve of exitWaiters.splice(0)) resolve();
  }

  function ensureHost(): HostHandle {
    if (host) return host;
    const h = options.fork();
    host = h;
    h.onMessage((raw) => {
      if (host !== h) return;
      // Play messages (Q1's transport) go to the bridge first; they never reach the engine protocol.
      if (options.play?.handle(raw)) return;
      const message = parseHostMessage(raw);
      if (!message) {
        console.error("engine host sent an invalid message; dropped");
        return;
      }
      if (message.kind === "event") {
        if (tracker.accept(message.event)) options.sendEvent(message.event);
      } else if (message.kind === "status") {
        const waiting = pendingStatus.shift();
        if (waiting) {
          clearTimeout(waiting.timer);
          waiting.resolve(message.status);
        }
      } else if (message.kind === "accountStatus") {
        takeAccountRequest(pendingAccountStatus, message.requestId)?.resolve(message.status);
      } else if (message.kind === "signOutResult") {
        takeAccountRequest(pendingSignOut, message.requestId)?.resolve(
          message.error === undefined
            ? { ok: message.ok }
            : { ok: message.ok, error: message.error },
        );
      } else if (message.kind === "studioReply") {
        takeAccountRequest(pendingStudio, message.requestId)?.resolve(message);
      } else if (message.kind === "projectFile") {
        takeAccountRequest(pendingFiles, message.requestId)?.resolve(message);
      } else if (message.kind === "projectFiles") {
        takeAccountRequest(pendingLists, message.requestId)?.resolve(message);
      } else if (message.kind === "usageResult") {
        takeAccountRequest(pendingUsage, message.requestId)?.resolve(message.result);
      } else if (message.kind === "signInProgress") {
        const entry = pendingSignIn.get(message.requestId);
        if (!entry) return;
        const progress = sanitizeProgress(message.progress);
        const terminal = SIGN_IN_TERMINAL.has(progress.state);
        if (terminal) dropSignIn(message.requestId);
        deliver(entry, progress);
        if (terminal) entry.settle();
      }
    });
    h.onExit(() => onHostExit(h));
    return h;
  }

  /** Sends one studio command and waits for its reply; a host exit or a timeout answers `ok: false`. */
  function studioRequest(
    command: (requestId: string) => HostCommand,
    timeoutMs = studioTimeoutMs,
  ): Promise<StudioReply> {
    return new Promise<StudioReply>((resolve) => {
      const requestId = newId();
      const timer = setTimeout(() => {
        pendingStudio.delete(requestId);
        resolve({ kind: "studioReply", requestId, ok: false });
      }, timeoutMs);
      pendingStudio.set(requestId, { resolve, timer });
      try {
        send(ensureHost(), command(requestId));
      } catch {
        takeAccountRequest(pendingStudio, requestId)?.resolve({
          kind: "studioReply",
          requestId,
          ok: false,
        });
      }
    });
  }

  /** A reply that is not ok becomes a `StudioCommandError` with its code (`stopped` when the host went away). */
  function ensureOk(reply: StudioReply, timedOut: () => boolean): StudioReply {
    if (reply.ok) return reply;
    throw new StudioCommandError(reply.error ?? (timedOut() ? "timeout" : "stopped"));
  }

  /** A command for a build main started and the host has not ended; anything else is `unknown-build`. */
  function tracked(buildId: string): void {
    if (!host || !tracker.has(buildId)) throw new StudioCommandError("unknown-build");
  }

  async function command(buildId: string, make: (requestId: string) => HostCommand): Promise<void> {
    tracked(buildId);
    const startedAt = Date.now();
    const reply = await studioRequest(make);
    ensureOk(reply, () => Date.now() - startedAt >= studioTimeoutMs);
  }

  return {
    /**
     * A studio build (B16 `studioStart`): main issues the build id, so every event of it passes the tracker from the
     * first one. Resolves with the build and its game, or rejects with a `StudioCommandError` (the host already sent
     * the build's `build.failed` when it knew the id).
     */
    async startBuild(
      payload: unknown,
      extras: StudioStartExtras = {},
    ): Promise<StudioStartBuildResponse> {
      const req = StudioStartBuildRequest.parse(payload);
      const buildId = newId();
      tracker.begin(buildId);
      const startedAt = Date.now();
      const reply = await studioRequest(
        (requestId) => ({
          kind: "studioStart",
          requestId,
          buildId,
          worldId: req.worldId,
          prompt: req.prompt,
          ...(req.remixOf !== undefined ? { remixOf: req.remixOf } : {}),
          ...(extras.account !== undefined ? { account: extras.account } : {}),
          ...(extras.crew !== undefined ? { crew: extras.crew } : {}),
          ...(extras.criticPanel !== undefined ? { criticPanel: extras.criticPanel } : {}),
        }),
        studioStartTimeoutMs,
      );
      ensureOk(reply, () => Date.now() - startedAt >= studioStartTimeoutMs);
      if (reply.ref === undefined) throw new StudioCommandError("failed");
      return { buildId, gameId: reply.ref.gameId };
    },

    /** One round's answers (host origin). Rejects with a `StudioCommandError` when refused. */
    async answerRound(payload: unknown): Promise<void> {
      const { buildId, round, answers } = AnswerRoundRequest.parse(payload);
      return command(buildId, (requestId) => ({
        kind: "answerRound",
        requestId,
        buildId,
        round,
        answers,
      }));
    },

    /** Approve, or approve with edits (the engine then approves the customer's new version, the next one). */
    async approveBrief(payload: unknown): Promise<ApproveBriefResponse> {
      const { buildId, version, edits } = ApproveBriefRequest.parse(payload);
      await command(buildId, (requestId) => ({
        kind: "approveBrief",
        requestId,
        buildId,
        version,
        ...(edits !== undefined ? { edits } : {}),
      }));
      return { version: edits === undefined ? version : version + 1 };
    },

    /** Pause, resume (a budget pause's "continue" too), raise a limit, or waive a finding. */
    async crewControl(payload: unknown): Promise<void> {
      const { buildId, op } = CrewControlRequest.parse(payload);
      return command(buildId, (requestId) => ({ kind: "crew", requestId, buildId, op }));
    },

    /** A Peek read through the host (it owns the store, the authors and the versions). */
    async readProjectFile(payload: unknown): Promise<ReadProjectFileResponse> {
      const { worldId, gameId, path, hash } = ReadProjectFileRequest.parse(payload);
      return new Promise<ProjectFileReply>((resolve) => {
        const requestId = newId();
        const timer = setTimeout(() => {
          pendingFiles.delete(requestId);
          resolve({ kind: "projectFile", requestId, error: "failed" });
        }, studioTimeoutMs);
        pendingFiles.set(requestId, { resolve, timer });
        try {
          send(ensureHost(), {
            kind: "projectFile",
            requestId,
            ref: { worldId, gameId },
            path,
            ...(hash !== undefined ? { hash } : {}),
          });
        } catch {
          takeAccountRequest(pendingFiles, requestId)?.resolve({ kind: "projectFile", requestId });
        }
      }).then((reply) => {
        if (reply.file) return reply.file;
        throw new StudioCommandError(reply.error ?? "stopped");
      });
    },

    /** Peek's file listing of a game, through the host (the running build's, else its journal's). */
    async listProjectFiles(payload: unknown): Promise<ListProjectFilesResponse> {
      const ref = ListProjectFilesRequest.parse(payload);
      return new Promise<ProjectFilesReply>((resolve) => {
        const requestId = newId();
        const timer = setTimeout(() => {
          pendingLists.delete(requestId);
          resolve({ kind: "projectFiles", requestId, error: "failed" });
        }, studioTimeoutMs);
        pendingLists.set(requestId, { resolve, timer });
        try {
          send(ensureHost(), { kind: "projectFiles", requestId, ref });
        } catch {
          takeAccountRequest(pendingLists, requestId)?.resolve({ kind: "projectFiles", requestId });
        }
      }).then((reply) => {
        if (reply.files) return reply.files;
        throw new StudioCommandError(reply.error ?? "stopped");
      });
    },

    /** A customer chat message (the Director's, or an "Ask" to one bot); ignored for builds main did not start. */
    sendMessage(payload: unknown): void {
      const { buildId, text, botId } = SendMessageRequest.parse(payload);
      if (host && tracker.has(buildId)) {
        send(host, { kind: "message", buildId, text, ...(botId !== undefined ? { botId } : {}) });
      }
    },

    /** A play result for the host (the bridge's `post`); dropped when no host runs. */
    postToHost(message: unknown): void {
      host?.postMessage(message);
    },

    /** Never rejects: a failure comes back as `error` on the status. */
    accountStatus(account: ResolvedAccount): Promise<AccountStatus> {
      return new Promise<AccountStatus>((resolve) => {
        const requestId = newId();
        const timer = setTimeout(() => {
          pendingAccountStatus.delete(requestId);
          resolve({
            installed: false,
            checkedAt: Date.now(),
            error: "Timed out checking this account.",
          });
        }, accountTimeoutMs);
        pendingAccountStatus.set(requestId, { resolve, timer });
        try {
          send(ensureHost(), { kind: "accountStatus", requestId, account });
        } catch {
          takeAccountRequest(pendingAccountStatus, requestId);
          resolve({ installed: false, checkedAt: Date.now(), error: ENGINE_STOPPED });
        }
      });
    },

    /**
     * Streams progress to `onProgress` and settles after a terminal state. A newer sign-in for the
     * same account supersedes a pending one: the old call settles at once and anything the host
     * still sends under its request id is dropped.
     */
    signIn(
      account: ResolvedAccount,
      method: SignInMethod,
      onProgress: (progress: SignInProgress) => void,
    ): Promise<void> {
      return new Promise<void>((resolve) => {
        const accountId = account.accountId;
        const previous = signInByAccount.get(accountId);
        if (previous !== undefined) dropSignIn(previous)?.settle();
        const requestId = newId();
        pendingSignIn.set(requestId, { accountId, onProgress, settle: resolve });
        signInByAccount.set(accountId, requestId);
        try {
          send(ensureHost(), { kind: "signIn", requestId, method, account });
        } catch {
          const entry = dropSignIn(requestId);
          if (entry) {
            deliver(entry, { id: accountId, state: "failed", error: ENGINE_STOPPED });
            entry.settle();
          }
        }
      });
    },

    /** Asks the host to abort that account's sign-in; the host answers with a `canceled` progress. */
    signInCancel(accountId: string): void {
      if (host) send(host, { kind: "signInCancel", accountId });
    },

    /** Never rejects: a failure comes back as `{ ok: false, error }`. */
    signOut(account: ResolvedAccount): Promise<{ ok: boolean; error?: string }> {
      return new Promise((resolve) => {
        const requestId = newId();
        const timer = setTimeout(() => {
          pendingSignOut.delete(requestId);
          resolve({ ok: false, error: "Timed out signing out." });
        }, accountTimeoutMs);
        pendingSignOut.set(requestId, { resolve, timer });
        try {
          send(ensureHost(), { kind: "signOut", requestId, account });
        } catch {
          takeAccountRequest(pendingSignOut, requestId);
          resolve({ ok: false, error: ENGINE_STOPPED });
        }
      });
    },

    /** Never rejects: a timeout, a host exit or a send failure comes back as `probe-failed`. */
    usage(
      req: { provider: "claude"; account: ResolvedAccount } | { provider: "codex" },
    ): Promise<UsageProbeResult> {
      return new Promise<UsageProbeResult>((resolve) => {
        const requestId = newId();
        const timer = setTimeout(() => {
          pendingUsage.delete(requestId);
          resolve(probeFailed());
        }, usageTimeoutMs);
        pendingUsage.set(requestId, { resolve, timer });
        try {
          send(
            ensureHost(),
            req.provider === "claude"
              ? { kind: "usage", requestId, provider: "claude", account: req.account }
              : { kind: "usage", requestId, provider: "codex" },
          );
        } catch {
          takeAccountRequest(pendingUsage, requestId);
          resolve(probeFailed());
        }
      });
    },

    /** Throws on a malformed payload; silently ignores ids main did not issue or that finished. */
    cancelBuild(payload: unknown): void {
      const buildId = parseCancelRequest(payload);
      if (host && tracker.has(buildId)) send(host, { kind: "cancel", buildId });
    },

    getStatus(): Promise<StatusResponse> {
      const h = ensureHost();
      return new Promise<StatusResponse>((resolve, reject) => {
        const entry: PendingStatus = {
          resolve,
          reject,
          timer: setTimeout(() => {
            const i = pendingStatus.indexOf(entry);
            if (i >= 0) pendingStatus.splice(i, 1);
            reject(new Error("Engine status timed out"));
          }, statusTimeoutMs),
        };
        pendingStatus.push(entry);
        send(h, { kind: "status" });
      });
    },

    hasHost(): boolean {
      return host !== undefined;
    },

    /** Asks the host to abort its builds; kills it if it has not exited after the grace period. */
    shutdown(): Promise<void> {
      const h = host;
      if (!h) return Promise.resolve();
      return new Promise<void>((resolve) => {
        const timer = setTimeout(() => h.kill(), killGraceMs);
        exitWaiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
        send(h, { kind: "shutdown" });
      });
    },
  };
}
