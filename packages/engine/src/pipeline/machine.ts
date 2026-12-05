import { type EngineEvent, ProviderError } from "@ce/contracts";
import { assign, fromPromise, setup } from "xstate";
import type { DirectorOutput } from "../stages/director";

/** An engine event before the emitter stamps `buildId`, `seq` and `at` onto it. */
export type EventBody = EngineEvent extends infer E
  ? E extends EngineEvent
    ? Omit<E, "buildId" | "seq" | "at">
    : never
  : never;

export interface BuildMachineInput {
  emit: (event: EventBody) => void;
  /** Runs the director stage. `signal` aborts when the build is cancelled. */
  runDirector: (signal: AbortSignal) => Promise<DirectorOutput>;
}

interface BuildContext extends BuildMachineInput {
  director?: DirectorOutput;
  error?: ProviderError;
}

type BuildEvent = { type: "START" } | { type: "CANCEL" };

/** Anything a stage throws becomes a ProviderError, so failure handling has one shape. */
function asProviderError(e: unknown): ProviderError {
  if (e instanceof ProviderError) return e;
  const message = e instanceof Error ? e.message : String(e);
  return new ProviderError("exited", `Unexpected error: ${message}`);
}

/**
 * idle -> director -> done | failed, with `cancelled` reachable from idle and director.
 * A user cancel is not a stage failure: it goes straight to `cancelled` and emits no stage.failed.
 *
 * Later stages slot in as sibling states: add an invoked actor to `actors`, a state that
 * emits stage.started on entry and stage.completed/failed on done/error (as `director` does),
 * and point `director.onDone` at it instead of `done`.
 */
export const buildMachine = setup({
  types: {
    input: {} as BuildMachineInput,
    context: {} as BuildContext,
    events: {} as BuildEvent,
  },
  actors: {
    director: fromPromise<DirectorOutput, Pick<BuildMachineInput, "runDirector">>(
      async ({ input, signal }) => {
        try {
          return await input.runDirector(signal);
        } catch (e) {
          throw asProviderError(e);
        }
      },
    ),
  },
}).createMachine({
  id: "build",
  initial: "idle",
  context: ({ input }) => ({ emit: input.emit, runDirector: input.runDirector }),
  states: {
    idle: {
      on: { START: "director", CANCEL: "cancelled" },
    },
    director: {
      entry: ({ context }) => context.emit({ type: "stage.started", stage: "director" }),
      invoke: {
        src: "director",
        input: ({ context }) => ({ runDirector: context.runDirector }),
        onDone: {
          target: "done",
          actions: [
            assign({ director: ({ event }) => event.output }),
            ({ context, event }) =>
              context.emit({ type: "stage.completed", stage: "director", output: event.output }),
          ],
        },
        onError: [
          {
            guard: ({ event }) => (event.error as ProviderError).kind === "cancelled",
            target: "cancelled",
          },
          {
            target: "failed",
            actions: [
              assign({ error: ({ event }) => event.error as ProviderError }),
              ({ context, event }) =>
                context.emit({
                  type: "stage.failed",
                  stage: "director",
                  error: (event.error as ProviderError).toShape(),
                }),
            ],
          },
        ],
      },
      on: { CANCEL: "cancelled" },
    },
    done: { type: "final" },
    failed: { type: "final" },
    cancelled: { type: "final" },
  },
});
