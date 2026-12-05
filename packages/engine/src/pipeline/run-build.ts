import { randomUUID } from "node:crypto";
import {
  type AgentProvider,
  type EngineEvent,
  ProviderError,
  type ProviderEvent,
  type StageId,
  type WorldPack,
} from "@ce/contracts";
import { worldSummary } from "@ce/world";
import { createActor, toPromise } from "xstate";
import { runDirector } from "../stages/director";
import {
  placeholderDesigner,
  placeholderLorekeeper,
  placeholderWriter,
} from "../stages/placeholders";
import {
  type Answer,
  type BuildData,
  buildMachine,
  type EventBody,
  type StageKey,
  type StageRunner,
} from "./machine";

/** What a stage implementation gets besides the build data. */
interface StageContext {
  /** Aborts when the build is cancelled. */
  signal: AbortSignal;
  /** Forwards a provider event as an engine event tagged with the stage that is running. */
  onProviderEvent: (e: ProviderEvent) => void;
}

type StageImpl = (data: BuildData, ctx: StageContext) => Promise<unknown>;

export interface RunBuildOptions {
  prompt: string;
  world: WorldPack;
  provider: AgentProvider;
  onEvent: (e: EngineEvent) => void;
  signal?: AbortSignal;
  buildId?: string;
  /** Replaces individual stage implementations (tests, and later tasks' real stages). */
  stages?: Partial<Record<StageKey, StageImpl>>;
}

/** Everything a finished build produced. */
export interface BuildResult
  extends Required<Pick<BuildData, "director" | "answers" | "lorekeeper" | "designer" | "writer">> {
  buildId: string;
}

export interface BuildHandle {
  buildId: string;
  /** Answers the Director's questions; ignored unless the build is waiting for them. */
  submitAnswers(answers: Answer[]): void;
  cancel(): void;
  /**
   * Resolves after \`build.completed\`. On any failure the build emits \`build.failed\` and this
   * REJECTS with the ProviderError (a stage's own error; a \`cancelled\` one for cancellation;
   * anything unexpected wrapped as \`exited\`). Callers must handle the rejection.
   */
  done: Promise<BuildResult>;
}

/** The StageId provider events are attributed to for each machine stage. */
const AGENT_STAGE: Record<StageKey, StageId> = {
  director: "director",
  lorekeeper: "lorekeeper",
  designer: "designer",
  writer: "writer",
  builder: "builder",
  checks: "tester",
};

function providerEventBody(stage: StageId, e: ProviderEvent): EventBody {
  switch (e.type) {
    case "text-delta":
      return { type: "agent.thinking", stage, textDelta: e.text };
    case "tool":
      return { type: "agent.tool", stage, name: e.name };
    case "rate-limit":
      return {
        type: "usage.updated",
        status: e.status,
        ...(e.window !== undefined && { window: e.window }),
        ...(e.utilization !== undefined && { utilization: e.utilization }),
        ...(e.resetsAt !== undefined && { resetsAt: e.resetsAt }),
      };
  }
}

/**
 * Starts the build pipeline: director -> (wait for the player's answers) -> lorekeeper -> designer
 * -> writer -> builder -> checks. Only the Director is a real stage so far; the rest are
 * placeholders that the following tasks replace.
 *
 * Emits events with seq 0,1,2... in order. No events are emitted after \`build.completed\` /
 * \`build.failed\`, even if a provider ignores cancellation and keeps talking.
 */
export function runBuild(opts: RunBuildOptions): BuildHandle {
  const buildId = opts.buildId ?? randomUUID();
  const summary = worldSummary(opts.world);
  let seq = 0;
  let closed = false;

  const emit = (body: EventBody): void => {
    if (closed) return;
    opts.onEvent({
      ...body,
      buildId,
      seq: seq++,
      at: new Date().toISOString(),
    } as EngineEvent);
  };
  const close = (body: EventBody): void => {
    emit(body);
    closed = true;
  };

  const defaults: Record<StageKey, StageImpl> = {
    director: (_data, ctx) =>
      runDirector(
        opts.provider,
        { prompt: opts.prompt, worldSummary: summary },
        { signal: ctx.signal, onEvent: ctx.onProviderEvent },
      ),
    // TODO(Task 5): real Lorekeeper.
    lorekeeper: async () => placeholderLorekeeper(),
    // TODO(Task 6): real Designer.
    designer: async () => placeholderDesigner(),
    // TODO(Task 7): real Writer.
    writer: async () => placeholderWriter(),
    // TODO(Task 8): code stage that assembles the Blueprint.
    builder: async () => ({ placeholder: true }),
    // TODO(Task 9/10): tester and canon checker.
    checks: async () => ({ placeholder: true }),
  };

  const runners = {} as Record<StageKey, StageRunner>;
  for (const key of Object.keys(defaults) as StageKey[]) {
    const impl = opts.stages?.[key] ?? defaults[key];
    runners[key] = (data, signal) =>
      impl(data, {
        signal,
        onProviderEvent: (e) => emit(providerEventBody(AGENT_STAGE[key], e)),
      });
  }

  emit({ type: "build.started", prompt: opts.prompt });

  const actor = createActor(buildMachine, { input: { emit, runners } });
  const cancel = (): void => {
    if (!closed) actor.send({ type: "CANCEL" });
  };
  const submitAnswers = (answers: Answer[]): void => {
    if (!closed) actor.send({ type: "ANSWERS", answers });
  };

  actor.start();
  // Leaving the invoked stage on CANCEL aborts the signal handed to the provider.
  opts.signal?.addEventListener("abort", cancel, { once: true });
  if (opts.signal?.aborted) cancel();
  else actor.send({ type: "START" });

  const done = (async (): Promise<BuildResult> => {
    try {
      await toPromise(actor);
    } finally {
      opts.signal?.removeEventListener("abort", cancel);
    }
    const snapshot = actor.getSnapshot();
    const { director, answers, lorekeeper, designer, writer } = snapshot.context.data;
    if (snapshot.value === "done" && director && answers && lorekeeper && designer && writer) {
      close({ type: "build.completed", gameId: buildId }); // TODO(Task 11): a real game id
      return { buildId, director, answers, lorekeeper, designer, writer };
    }
    const error =
      snapshot.value === "failed" && snapshot.context.error
        ? snapshot.context.error
        : new ProviderError("cancelled", "Build cancelled");
    close({ type: "build.failed", reason: error.kind });
    throw error;
  })();

  return { buildId, submitAnswers, cancel, done };
}
