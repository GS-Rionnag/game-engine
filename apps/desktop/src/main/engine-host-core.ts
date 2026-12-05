import type { EngineEvent, ProviderStatus } from "@ce/contracts";
import { HostCommand, type HostMessage } from "./host-protocol";
import { isTerminalEvent } from "./ipc-routing";

interface HostRunOptions {
  prompt: string;
  buildId: string;
  signal: AbortSignal;
  onEvent: (event: EngineEvent) => void;
}
export type HostRun = (options: HostRunOptions) => Promise<unknown>;

export interface HostControllerOptions {
  run: HostRun;
  detect: () => Promise<ProviderStatus>;
  post: (message: HostMessage) => void;
}

/** The engine host's command handling, free of Electron so it can be unit-tested. */
export function createHostController({ run, detect, post }: HostControllerOptions) {
  const builds = new Map<string, AbortController>();

  function start(buildId: string, prompt: string): void {
    if (builds.has(buildId)) return;
    const controller = new AbortController();
    builds.set(buildId, controller);
    let lastSeq = -1;
    let closed = false;
    const onEvent = (event: EngineEvent): void => {
      lastSeq = event.seq;
      if (isTerminalEvent(event)) closed = true;
      post({ kind: "event", event });
    };
    run({ prompt, buildId, signal: controller.signal, onEvent })
      .catch(() => {
        // runBuild reports failures as build.failed before rejecting; only synthesize if it did not.
        if (closed) return;
        onEvent({
          type: "build.failed",
          buildId,
          seq: lastSeq + 1,
          at: new Date().toISOString(),
          reason: "exited",
        });
      })
      .finally(() => builds.delete(buildId));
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

  return {
    /** Handles one raw message from main. Malformed commands are ignored. */
    handle(raw: unknown): void {
      const parsed = HostCommand.safeParse(raw);
      if (!parsed.success) return;
      const cmd = parsed.data;
      switch (cmd.kind) {
        case "start":
          start(cmd.buildId, cmd.prompt);
          break;
        case "cancel":
          builds.get(cmd.buildId)?.abort();
          break;
        case "status":
          status();
          break;
        case "shutdown":
          for (const controller of builds.values()) controller.abort();
          break;
      }
    },
  };
}
