import {
  type DesignerOutput,
  type DirectorOutput,
  type EngineEvent,
  type LorekeeperOutput,
  ProviderError,
  type StageId,
  type WriterOutput,
} from "@ce/contracts";
import { assign, fromPromise, setup } from "xstate";

/** An engine event before the emitter stamps `buildId`, `seq` and `at` onto it. */
export type EventBody = EngineEvent extends infer E
  ? E extends EngineEvent
    ? Omit<E, "buildId" | "seq" | "at">
    : never
  : never;

export interface Answer {
  questionId: string;
  answer: string;
}

/** What the stages have produced so far; each stage's runner sees everything before it. */
export interface BuildData {
  director?: DirectorOutput;
  answers?: Answer[];
  lorekeeper?: LorekeeperOutput;
  designer?: DesignerOutput;
  writer?: WriterOutput;
  /** TODO(Task 8): the assembled Blueprint. */
  builder?: unknown;
  /** TODO(Task 9/10): tester and canon results. */
  checks?: unknown;
}

/** One stage's work. `signal` aborts when the build is cancelled or the stage is left. */
export type StageRunner = (data: BuildData, signal: AbortSignal) => Promise<unknown>;

export type StageKey = "director" | "lorekeeper" | "designer" | "writer" | "builder" | "checks";

export interface BuildMachineInput {
  emit: (event: EventBody) => void;
  runners: Record<StageKey, StageRunner>;
}

interface BuildContext extends BuildMachineInput {
  data: BuildData;
  error?: ProviderError;
}

type BuildEvent = { type: "START" } | { type: "CANCEL" } | { type: "ANSWERS"; answers: Answer[] };

/** Anything a stage throws becomes a ProviderError, so failure handling has one shape. */
function asProviderError(e: unknown): ProviderError {
  if (e instanceof ProviderError) return e;
  const message = e instanceof Error ? e.message : String(e);
  return new ProviderError("exited", `Unexpected error: ${message}`);
}

/** One answer per Director question: the player's if given, else the question's default. */
function resolveAnswers(director: DirectorOutput, given: Answer[]): Answer[] {
  return director.questions.map((q) => ({
    questionId: q.id,
    answer: given.find((a) => a.questionId === q.id)?.answer ?? q.default,
  }));
}

/** The StageIds a machine state reports as started/completed/failed (checks = tester + canon). */
const REPORTED: Record<StageKey, StageId[]> = {
  director: ["director"],
  lorekeeper: ["lorekeeper"],
  designer: ["designer"],
  writer: ["writer"],
  builder: ["builder"],
  checks: ["tester", "canon"],
};

/**
 * idle -> director -> awaitingAnswers -> lorekeeper -> designer -> writer -> builder -> checks
 * -> done | failed, with `cancelled` reachable from every non-final state.
 * A user cancel is not a stage failure: it goes straight to `cancelled` and emits no stage.failed.
 *
 * awaitingAnswers emits build.awaiting-answers and waits for an ANSWERS event; the Director's
 * defaults fill any question the player did not answer.
 */
export const buildMachine = setup({
  types: {
    input: {} as BuildMachineInput,
    context: {} as BuildContext,
    events: {} as BuildEvent,
  },
  actors: {
    stage: fromPromise<unknown, { run: StageRunner; data: BuildData }>(
      async ({ input, signal }) => {
        try {
          return await input.run(input.data, signal);
        } catch (e) {
          throw asProviderError(e);
        }
      },
    ),
  },
  guards: {
    wasCancelled: ({ event }) => (event as { error?: ProviderError }).error?.kind === "cancelled",
  },
  actions: {
    announceStage: ({ context }, params: { key: StageKey }) => {
      for (const stage of REPORTED[params.key]) context.emit({ type: "stage.started", stage });
    },
    storeOutput: assign({
      data: ({ context, event }, params: { key: StageKey }) => ({
        ...context.data,
        [params.key]: (event as { output?: unknown }).output,
      }),
    }),
    completeStage: ({ context, event }, params: { key: StageKey }) => {
      const stages = REPORTED[params.key];
      const output = (event as { output?: unknown }).output;
      for (const stage of stages) {
        context.emit({ type: "stage.completed", stage, ...(stages.length === 1 && { output }) });
      }
    },
    storeError: assign({
      error: ({ event }) => (event as unknown as { error: ProviderError }).error,
    }),
    failStage: ({ context, event }, params: { key: StageKey }) => {
      const error = (event as unknown as { error: ProviderError }).error;
      for (const stage of REPORTED[params.key]) {
        context.emit({ type: "stage.failed", stage, error: error.toShape() });
      }
    },
    askQuestions: ({ context }) => {
      context.emit({
        type: "build.awaiting-answers",
        questions: context.data.director?.questions ?? [],
      });
    },
    storeAnswers: assign({
      data: ({ context, event }) => {
        const given = event.type === "ANSWERS" ? event.answers : [];
        const director = context.data.director;
        return { ...context.data, answers: director ? resolveAnswers(director, given) : given };
      },
    }),
  },
}).createMachine({
  id: "build",
  initial: "idle",
  context: ({ input }) => ({ emit: input.emit, runners: input.runners, data: {} }),
  states: {
    idle: { on: { START: "director", CANCEL: "cancelled" } },
    director: stageState("director", "awaitingAnswers"),
    awaitingAnswers: {
      entry: "askQuestions",
      on: { ANSWERS: { target: "lorekeeper", actions: "storeAnswers" }, CANCEL: "cancelled" },
    },
    lorekeeper: stageState("lorekeeper", "designer"),
    designer: stageState("designer", "writer"),
    writer: stageState("writer", "builder"),
    builder: stageState("builder", "checks"),
    checks: stageState("checks", "done"),
    done: { type: "final" },
    failed: { type: "final" },
    cancelled: { type: "final" },
  },
});

/** A state that runs one stage: announces it, invokes its runner, and routes the outcome. */
function stageState<Next extends string>(key: StageKey, next: Next) {
  const params = { key };
  return {
    entry: { type: "announceStage", params },
    invoke: {
      src: "stage",
      input: ({ context }: { context: BuildContext }) => ({
        run: context.runners[key],
        data: context.data,
      }),
      onDone: {
        target: next,
        actions: [
          { type: "storeOutput", params },
          { type: "completeStage", params },
        ],
      },
      onError: [
        { guard: "wasCancelled", target: "cancelled" },
        { target: "failed", actions: ["storeError", { type: "failStage", params }] },
      ],
    },
    on: { CANCEL: "cancelled" },
  } as const;
}
