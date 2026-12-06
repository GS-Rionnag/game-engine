import type {
  BuildFailReason,
  EngineEvent,
  ProviderStatus,
  SubmitAnswersRequest,
  WorldPack,
} from "@ce/contracts";
import { HostCommand, type HostMessage } from "./host-protocol";
import { isTerminalEvent } from "./ipc-routing";

interface HostRunOptions {
  prompt: string;
  world: WorldPack;
  buildId: string;
  signal: AbortSignal;
  onEvent: (event: EngineEvent) => void;
}

/** What the host needs from a running build (the engine's BuildHandle satisfies it). */
export interface HostBuild {
  submitAnswers(answers: SubmitAnswersRequest["answers"]): void;
  /** Settles when the build ends; rejects if it failed. */
  done: Promise<unknown>;
}
export type HostRun = (options: HostRunOptions) => HostBuild;

export interface HostControllerOptions {
  run: HostRun;
  /** Loads the world pack for an id that has already been validated as a safe slug. */
  loadWorld: (worldId: string) => Promise<WorldPack>;
  detect: () => Promise<ProviderStatus>;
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
export function createHostController({
  run,
  loadWorld,
  detect,
  post,
  exit,
  shutdownGraceMs = 1_500,
}: HostControllerOptions) {
  const builds = new Map<string, TrackedBuild>();
  /** Every in-flight build pipeline (world load + run), so shutdown can wait for them. */
  const pipelines = new Set<Promise<unknown>>();
  const worlds = new Map<string, Promise<WorldPack>>();
  let shuttingDown = false;

  function world(worldId: string): Promise<WorldPack> {
    let cached = worlds.get(worldId);
    if (!cached) {
      cached = loadWorld(worldId);
      worlds.set(worldId, cached);
      // A failed load is not cached, so a fixed pack is picked up by the next build.
      cached.catch(() => worlds.delete(worldId));
    }
    return cached;
  }

  function start(buildId: string, prompt: string, worldId: string): void {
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
    const fail = (reason: BuildFailReason): void => {
      if (closed) return;
      onEvent({
        type: "build.failed",
        buildId,
        seq: lastSeq + 1,
        at: new Date().toISOString(),
        reason,
      });
    };

    const pipeline = world(worldId)
      .then(
        (loaded) => {
          if (signal.aborted) return fail("cancelled");
          tracked.handle = run({ prompt, world: loaded, buildId, signal, onEvent });
          return tracked.handle.done;
        },
        () => fail("exited"),
      )
      .catch(() => fail(signal.aborted ? "cancelled" : "exited"))
      .finally(() => {
        builds.delete(buildId);
        pipelines.delete(pipeline);
      });
    pipelines.add(pipeline);
  }

  function status(): void {
    detect()
      .catch((): ProviderStatus => ({ installed: false }))
      .then((providerStatus) =>
        post({
          kind: "status",
          status: { providers: [{ id: "claude", status: providerStatus }] },
        }),
      );
  }

  /** Aborts every build, waits (bounded) for them to settle, then ends the process. */
  function shutdown(): void {
    if (shuttingDown) return;
    shuttingDown = true;
    for (const { controller } of builds.values()) controller.abort();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const grace = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, shutdownGraceMs);
    });
    void Promise.race([Promise.allSettled([...pipelines]), grace]).then(() => {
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
          start(cmd.buildId, cmd.prompt, cmd.worldId);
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
        case "shutdown":
          shutdown();
          break;
      }
    },
  };
}
