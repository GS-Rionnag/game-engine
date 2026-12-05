import { type BuildFailReason, type EngineEvent, StartBuildRequest } from "@ce/contracts";
import { z } from "zod";
import { Answers, BuildId, HostMessage, WorldId } from "./host-protocol";

const CancelBuildRequest = z.object({ buildId: BuildId });
const StrictStartRequest = StartBuildRequest.extend({ worldId: WorldId });
const AnswersRequest = z.object({ buildId: BuildId, answers: Answers });

/** Validates a renderer `startBuild` payload. Throws on invalid input. */
export function parseStartRequest(payload: unknown): { prompt: string; worldId: string } {
  const { prompt, worldId } = StrictStartRequest.parse(payload);
  return { prompt, worldId };
}

/** Validates a renderer `submitAnswers` payload. Throws on invalid input. */
export function parseSubmitAnswersRequest(payload: unknown): {
  buildId: string;
  answers: z.infer<typeof Answers>;
} {
  return AnswersRequest.parse(payload);
}

/** Validates a renderer `cancelBuild` payload and returns the build id. Throws on invalid input. */
export function parseCancelRequest(payload: unknown): string {
  return CancelBuildRequest.parse(payload).buildId;
}

/** Validates a message from the engine host; `null` if it is not a well-formed message. */
export function parseHostMessage(raw: unknown): HostMessage | null {
  const result = HostMessage.safeParse(raw);
  return result.success ? result.data : null;
}

const TERMINAL = new Set<EngineEvent["type"]>(["build.completed", "build.failed"]);

export function isTerminalEvent(event: Pick<EngineEvent, "type">): boolean {
  return TERMINAL.has(event.type);
}

/**
 * Tracks builds main has started so that only events of in-flight builds reach the renderer,
 * and so a crashed host can be turned into a well-ordered `build.failed` per in-flight build.
 */
export class BuildTracker {
  readonly #lastSeq = new Map<string, number>();

  begin(buildId: string): void {
    this.#lastSeq.set(buildId, -1);
  }

  has(buildId: string): boolean {
    return this.#lastSeq.has(buildId);
  }

  /** True if the event belongs to an in-flight build and may be forwarded. */
  accept(event: EngineEvent): boolean {
    if (!this.#lastSeq.has(event.buildId)) return false;
    this.#lastSeq.set(event.buildId, event.seq);
    if (isTerminalEvent(event)) this.#lastSeq.delete(event.buildId);
    return true;
  }

  /** Fails every in-flight build (e.g. the host crashed) and forgets them. */
  failInFlight(
    reason: BuildFailReason,
    now: () => string = () => new Date().toISOString(),
  ): EngineEvent[] {
    const events: EngineEvent[] = [...this.#lastSeq].map(([buildId, seq]) => ({
      type: "build.failed",
      buildId,
      seq: seq + 1,
      at: now(),
      reason,
    }));
    this.#lastSeq.clear();
    return events;
  }
}
