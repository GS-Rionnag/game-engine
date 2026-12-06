import { randomUUID } from "node:crypto";
import type { EngineEvent, StartBuildResponse, StatusResponse } from "@ce/contracts";
import type { HostCommand } from "./host-protocol";
import {
  BuildTracker,
  parseCancelRequest,
  parseHostMessage,
  parseStartRequest,
  parseSubmitAnswersRequest,
} from "./ipc-routing";

/** The slice of Electron's UtilityProcess that the client needs (so it can be faked in tests). */
export interface HostHandle {
  postMessage(message: unknown): void;
  kill(): void;
  onMessage(cb: (message: unknown) => void): void;
  onExit(cb: (code: number) => void): void;
}

export interface EngineClientOptions {
  fork: () => HostHandle;
  sendEvent: (event: EngineEvent) => void;
  newId?: () => string;
  statusTimeoutMs?: number;
  killGraceMs?: number;
}

interface PendingStatus {
  resolve: (status: StatusResponse) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Main-side owner of the engine host process: forks it lazily, validates everything crossing the
 * boundary in both directions, and turns a host crash into `build.failed` for in-flight builds.
 * A crashed host is re-forked on the next request.
 */
export function createEngineClient(options: EngineClientOptions) {
  const newId = options.newId ?? randomUUID;
  const statusTimeoutMs = options.statusTimeoutMs ?? 15_000;
  const killGraceMs = options.killGraceMs ?? 2_000;
  const tracker = new BuildTracker();
  const pendingStatus: PendingStatus[] = [];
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

  function onHostExit(h: HostHandle): void {
    if (host !== h) return;
    host = undefined;
    for (const event of tracker.failInFlight("engine-crashed")) options.sendEvent(event);
    failPendingStatus(new Error("Engine host exited"));
    for (const resolve of exitWaiters.splice(0)) resolve();
  }

  function ensureHost(): HostHandle {
    if (host) return host;
    const h = options.fork();
    host = h;
    h.onMessage((raw) => {
      if (host !== h) return;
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
      }
    });
    h.onExit(() => onHostExit(h));
    return h;
  }

  return {
    startBuild(payload: unknown): StartBuildResponse {
      const { prompt, worldId } = parseStartRequest(payload);
      const h = ensureHost();
      const buildId = newId();
      tracker.begin(buildId);
      send(h, { kind: "start", buildId, prompt, worldId });
      return { buildId };
    },

    /** Throws on a malformed payload; silently ignores ids main did not issue or that finished. */
    cancelBuild(payload: unknown): void {
      const buildId = parseCancelRequest(payload);
      if (host && tracker.has(buildId)) send(host, { kind: "cancel", buildId });
    },

    /** Throws on a malformed payload; silently ignores ids main did not issue or that finished. */
    submitAnswers(payload: unknown): void {
      const { buildId, answers } = parseSubmitAnswersRequest(payload);
      if (host && tracker.has(buildId)) send(host, { kind: "answers", buildId, answers });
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
