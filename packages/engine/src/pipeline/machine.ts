import {
  type Blueprint,
  type BuildFailReason,
  type DesignerOutput,
  type DirectorOutput,
  type EngineEvent,
  type LorekeeperOutput,
  ProviderError,
  type StageId,
  type WriterOutput,
} from "@ce/contracts";
import { assign, fromPromise, setup } from "xstate";
import { elementIdAt } from "../build";
import type { CanonIssue, TestResult } from "../checks";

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
  builder?: BuilderOutput;
  checks?: ChecksOutput;
  /** Notes for the stages' next run, set when a repair round sends the build back. */
  repair?: RepairNotes;
}

/** What the Builder stage produces: the assembled game plus what it had to adjust. */
interface BuilderOutput {
  blueprint: Blueprint;
  adjustments: string[];
}

/** What the checks stage produces: the tester's verdict and every canon issue. */
export interface ChecksOutput {
  test: TestResult;
  issues: CanonIssue[];
}

/** What went wrong, per stage that has to try again. */
export interface RepairNotes {
  designer?: string[];
  writer?: string[];
}

/** What the tester says while it works on each check, in the player's words. */
const CHECK_MESSAGE: Record<string, string> = {
  solvable: "Playing the game through to see it can be won…",
  "dialogue-integrity": "Following every conversation to its end…",
  "clue-placement": "Making sure every clue can be found…",
};
const CHECK_PASSED: Record<string, string> = {
  solvable: "The culprit can be found and accused.",
  "dialogue-integrity": "Every conversation leads somewhere.",
  "clue-placement": "Every clue is where the design says it is.",
};

/** At most one repair round per build. */
const MAX_REPAIRS = 1;

/** One stage's work. `signal` aborts when the build is cancelled or the stage is left. */
export type StageRunner = (data: BuildData, signal: AbortSignal) => Promise<unknown>;

export type StageKey = "director" | "lorekeeper" | "designer" | "writer" | "builder" | "checks";

export interface BuildMachineInput {
  emit: (event: EventBody) => void;
  /** Where in the book a fact is told (its first source); fact.selected carries it. */
  sourceOf?: (factId: string) => { chapter: number; start: number; end: number } | undefined;
  runners: Record<StageKey, StageRunner>;
}

interface BuildContext extends BuildMachineInput {
  data: BuildData;
  error?: ProviderError;
  /** Why the build ended in `failed` when the cause is a failed check rather than a stage. */
  failReason?: BuildFailReason;
  repairs: number;
  /** Canon issues already announced, so a re-check only reports what changed. */
  announced: CanonIssue[];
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

const errorsOf = (checks: ChecksOutput) => checks.issues.filter((i) => i.severity === "error");

const checksPassed = (checks: ChecksOutput | undefined): boolean =>
  checks?.test.ok === true && errorsOf(checks).length === 0;

/** Tester reasons about dialogue graphs are the Writer's to fix; everything else is the design's. */
const isDialogueReason = (reason: string) => reason.startsWith("dialogue ");

/** Splits the failures into what each stage has to put right. */
function repairNotes(checks: ChecksOutput): RepairNotes {
  const designer: string[] = [];
  const writer: string[] = [];
  for (const reason of checks.test.reasons) {
    (isDialogueReason(reason) ? writer : designer).push(reason);
  }
  for (const issue of errorsOf(checks)) {
    (issue.stage === "writer" ? writer : designer).push(issue.message);
  }
  return {
    ...(designer.length > 0 && { designer }),
    ...(writer.length > 0 && { writer }),
  };
}

/** One line per fix the next stage run has to make: the repair.started reason. */
const reasonOf = (notes: string[]) => notes.join("\n");

/** Why a build with a failing check ends: the tester's word wins over canon. */
function failureOf(checks: ChecksOutput): { reason: BuildFailReason; message: string } {
  if (!checks.test.ok) {
    return { reason: "unsolvable", message: `Unsolvable: ${checks.test.reasons.join("; ")}` };
  }
  return {
    reason: "canon",
    message: `Canon violations: ${errorsOf(checks)
      .map((i) => i.message)
      .join("; ")}`,
  };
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
    checksPassed: ({ context }) => checksPassed(context.data.checks),
    repairsExhausted: ({ context }) => context.repairs >= MAX_REPAIRS,
    designerMustRepair: ({ context }) =>
      context.data.checks !== undefined && repairNotes(context.data.checks).designer !== undefined,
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
      const output = (event as { output?: unknown }).output;
      switch (params.key) {
        case "lorekeeper": {
          const picks = output as LorekeeperOutput;
          for (const { id, why } of [
            ...picks.characters,
            ...picks.places,
            ...picks.objects,
            ...picks.rules,
          ]) {
            const source = context.sourceOf?.(id);
            context.emit({
              type: "fact.selected",
              stage: "lorekeeper",
              factId: id,
              why,
              ...(source && { source }),
            });
          }
          context.emit({ type: "stage.completed", stage: "lorekeeper", output });
          break;
        }
        case "builder": {
          const built = output as BuilderOutput;
          context.emit({
            type: "stage.completed",
            stage: "builder",
            output: {
              title: built.blueprint.meta.title,
              places: built.blueprint.places.length,
              cast: built.blueprint.cast.length,
              objects: built.blueprint.objects.length,
              adjustments: built.adjustments,
            },
          });
          break;
        }
        case "checks":
          break; // reportChecks speaks for the tester and the canon checker
        default:
          for (const stage of REPORTED[params.key]) {
            context.emit({ type: "stage.completed", stage, output });
          }
      }
    },
    reportChecks: ({ context, event }) => {
      const checks = (event as unknown as { output: ChecksOutput }).output;
      const errors = errorsOf(checks);
      // On the last round a failure ends the build, so the failing stage is failed, not completed.
      const final = !checksPassed(checks) && context.repairs >= MAX_REPAIRS;
      const fail = (message: string) => new ProviderError("bad-output", message).toShape();

      const parts = checks.test.checks;
      if (parts && parts.length > 0) {
        parts.forEach((part, i) => {
          context.emit({
            type: "stage.progress",
            stage: "tester",
            message: CHECK_MESSAGE[part.check] ?? "Checking the game…",
            done: i + 1,
            total: parts.length,
          });
          context.emit({
            type: "test.result",
            check: part.check,
            ok: part.ok,
            details: part.ok ? (CHECK_PASSED[part.check] ?? "Passed.") : part.reasons.join("\n"),
          });
        });
      } else {
        context.emit({
          type: "test.result",
          ok: checks.test.ok,
          details: checks.test.ok
            ? "Solvable, dialogue consistent."
            : checks.test.reasons.join("\n"),
        });
      }
      if (final && !checks.test.ok) {
        context.emit({
          type: "stage.failed",
          stage: "tester",
          error: fail(failureOf(checks).message),
        });
      } else {
        context.emit({ type: "stage.completed", stage: "tester", output: checks.test });
      }

      const now = new Set(checks.issues.map((i) => i.issueId));
      const before = new Set(context.announced.map((i) => i.issueId));
      for (const issue of context.announced) {
        if (!now.has(issue.issueId))
          context.emit({ type: "canon.resolved", issueId: issue.issueId, byStage: issue.stage });
      }
      const blueprint = context.data.builder?.blueprint;
      for (const issue of checks.issues) {
        if (before.has(issue.issueId)) continue;
        const elementId = blueprint && elementIdAt(issue.path, blueprint);
        context.emit({
          type: "canon.issue",
          issueId: issue.issueId,
          path: issue.path,
          stage: issue.stage,
          severity: issue.severity,
          message: issue.message,
          factIds: issue.factIds,
          ...(elementId && { elementId }),
        });
      }
      if (errors.length === 0) context.emit({ type: "canon.passed" });
      if (final && errors.length > 0) {
        context.emit({
          type: "stage.failed",
          stage: "canon",
          error: fail(`Canon violations: ${errors.map((i) => i.message).join("; ")}`),
        });
      } else {
        context.emit({
          type: "stage.completed",
          stage: "canon",
          output: { issues: checks.issues },
        });
      }
    },
    rememberIssues: assign({
      announced: ({ event }) => (event as unknown as { output: ChecksOutput }).output.issues,
    }),
    announceRepair: ({ context }) => {
      const notes = repairNotes(context.data.checks as ChecksOutput);
      const stage = notes.designer ? "designer" : "writer";
      context.emit({
        type: "repair.started",
        stage,
        reason: reasonOf(notes[stage] ?? []),
      });
    },
    applyRepair: assign({
      repairs: ({ context }) => context.repairs + 1,
      data: ({ context }) => ({
        ...context.data,
        repair: repairNotes(context.data.checks as ChecksOutput),
      }),
    }),
    failChecks: assign(({ context }) => {
      const failure = failureOf(context.data.checks as ChecksOutput);
      return {
        failReason: failure.reason,
        error: new ProviderError("bad-output", failure.message),
      };
    }),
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
  context: ({ input }) => ({
    emit: input.emit,
    ...(input.sourceOf && { sourceOf: input.sourceOf }),
    runners: input.runners,
    data: {},
    repairs: 0,
    announced: [],
  }),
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
    checks: stageState("checks", "evaluate", ["reportChecks", "rememberIssues"]),
    // Judges the checks: done, one repair round to the stage at fault, or failed.
    evaluate: {
      always: [
        { guard: "checksPassed", target: "done" },
        { guard: "repairsExhausted", target: "failed", actions: "failChecks" },
        {
          guard: "designerMustRepair",
          target: "designer",
          actions: ["announceRepair", "applyRepair"],
        },
        { target: "writer", actions: ["announceRepair", "applyRepair"] },
      ],
    },
    done: { type: "final" },
    failed: { type: "final" },
    cancelled: { type: "final" },
  },
});

/** A state that runs one stage: announces it, invokes its runner, and routes the outcome. */
function stageState<Next extends string>(
  key: StageKey,
  next: Next,
  after: ("reportChecks" | "rememberIssues")[] = [],
) {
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
        actions: [{ type: "storeOutput", params }, { type: "completeStage", params }, ...after],
      },
      onError: [
        { guard: "wasCancelled", target: "cancelled" },
        { target: "failed", actions: ["storeError", { type: "failStage", params }] },
      ],
    },
    on: { CANCEL: "cancelled" },
  } as const;
}
