import { randomUUID } from "node:crypto";
import {
  type AgentProvider,
  type AgentRunRequest,
  type AgentRunResult,
  type Blueprint,
  type DatasetWorld,
  type EngineEvent,
  ProviderError,
  type ProviderEvent,
  type StageId,
  type WorldPack,
} from "@ce/contracts";
import { createActor, toPromise } from "xstate";
import { blueprintPatches, buildBlueprint, elementKey } from "../build";
import {
  type CanonIssue,
  checkCanon,
  checkCanonV2,
  indexDataset,
  testBlueprint,
  testChecks,
  toCanonIssues,
} from "../checks";
import { saveGame } from "../games";
import { runDesigner } from "../stages/designer";
import { type DirectorOutput, runDirector } from "../stages/director";
import { runLorekeeper } from "../stages/lorekeeper";
import type { StageUsage } from "../stages/run-stage";
import { createWorldView } from "../stages/world-view";
import { runWriter } from "../stages/writer";
import { createFocusTracker } from "./focus";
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
  /** Reports what a finished provider call cost; the cost and cache token counts become `usage.updated`. */
  onUsage: (u: StageUsage) => void;
}

type StageImpl = (data: BuildData, ctx: StageContext) => Promise<unknown>;

export interface RunBuildOptions {
  prompt: string;
  /** Legacy world pack. Not needed (and ignored) when `dataset` is given. */
  world?: WorldPack;
  /** Dataset world (slugs, canon v2). When set, every stage and check runs on it instead of `world`. */
  dataset?: DatasetWorld;
  /**
   * The id the blueprint and the saved game carry. Defaults to the world pack's id, or the
   * dataset's world slug.
   */
  worldId?: string;
  provider: AgentProvider;
  onEvent: (e: EngineEvent) => void;
  signal?: AbortSignal;
  buildId?: string;
  /** Where finished games are saved (`<gamesDir>/<worldId>/<gameId>/`); not saved when omitted. */
  gamesDir?: string;
  /** Replaces individual stage implementations (tests). */
  stages?: Partial<Record<StageKey, StageImpl>>;
}

/** What `report.json` holds about a finished build. */
export interface BuildReport {
  gameId: string;
  worldId: string;
  buildId: string;
  durationMs: number;
  /** Summed over every agent call, when the provider reports cost. */
  costUsd?: number;
  repairs: number;
  test: { ok: boolean; reasons: string[] };
  canon: { errors: number; warnings: number; issues: CanonIssue[] };
  adjustments: string[];
}

/** Everything a finished build produced. */
export interface BuildResult
  extends Required<Pick<BuildData, "director" | "answers" | "lorekeeper" | "designer" | "writer">> {
  buildId: string;
  blueprint: Blueprint;
  gameId: string;
  report: BuildReport;
  /** The saved game's directory; absent when no `gamesDir` was given. */
  gameDir?: string;
}

export interface BuildHandle {
  buildId: string;
  /** Answers the Director's questions; ignored unless the build is waiting for them. */
  submitAnswers(answers: Answer[]): void;
  cancel(): void;
  /**
   * Resolves after `build.completed`. On any failure the build emits `build.failed` and this
   * REJECTS with the ProviderError (a stage's own error; a `cancelled` one for cancellation;
   * anything unexpected wrapped as `exited`). Callers must handle the rejection.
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

const BUILD_VERB = {
  room: "Laying out",
  object: "Placing",
  cast: "Bringing in",
  clue: "Planting a clue:",
  dialogue: "Writing the words of",
} as const;

/** What each stage says it is doing the moment it starts, in the player's words. */
const START_MESSAGE: Record<StageId, string> = {
  director: "Reading your idea…",
  lorekeeper: "Reading chapters for people, places and clues…",
  designer: "Sketching the rooms and who stands where…",
  writer: "Writing what each character says…",
  artist: "Drawing the pictures…",
  builder: "Putting the game together…",
  tester: "Playing the game through to see it can be won…",
  canon: "Checking every piece against the book…",
};

/** Keeps a progress message within the 80 characters the live view has room for. */
const brief = (message: string): string =>
  message.length <= 80 ? message : `${message.slice(0, 79)}…`;

const FOCUS_KIND = {
  room: "place",
  cast: "cast",
  object: "object",
  clue: "clue",
  dialogue: "dialogue",
} as const;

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

/** Appends what a failed check found to a stage's request, for the repair round. */
function withRepairNotes(prompt: string, notes: string[] | undefined): string {
  if (!notes?.length) return prompt;
  return [
    prompt,
    "# Repair: problems found in the previous attempt",
    `Your earlier result was rejected by the game's checks. Fix every one of these, keep what already works:\n${notes.map((n) => `- ${n}`).join("\n")}`,
  ].join("\n\n");
}

/** A stage's input that an earlier stage should have produced. */
function required<T>(value: T | undefined, name: string): T {
  if (value === undefined) throw new Error(`The ${name} output is missing`);
  return value;
}

type FinishedData = Required<
  Pick<
    BuildData,
    "director" | "answers" | "lorekeeper" | "designer" | "writer" | "builder" | "checks"
  >
>;

/**
 * Starts the build pipeline: director -> (wait for the player's answers) -> lorekeeper -> designer
 * -> writer -> builder -> checks (tester + canon), with one repair round when a check fails.
 * A passing build is saved under `gamesDir` (when given) before `build.completed` is emitted.
 *
 * Emits events with seq 0,1,2... in order. No events are emitted after `build.completed` /
 * `build.failed`, even if a provider ignores cancellation and keeps talking.
 */
export function runBuild(opts: RunBuildOptions): BuildHandle {
  const buildId = opts.buildId ?? randomUUID();
  const { world, dataset, prompt } = opts;
  if (!world && !dataset) throw new Error("runBuild needs a dataset or a world pack");
  const view = dataset ? createWorldView(dataset) : undefined;
  const worldId = opts.worldId ?? dataset?.world.slug ?? world?.meta.id ?? "";
  /** What the stages read the world from: the dataset wins, the world pack is the legacy path. */
  const source = dataset ? { dataset } : { world: world as WorldPack };
  const startedAt = Date.now();
  let seq = 0;
  let closed = false;
  let costUsd: number | undefined;
  /** Everything emitted, for the saved build log. */
  const log: EngineEvent[] = [];

  // Sums what every agent call reports it cost.
  const provider: AgentProvider = {
    id: opts.provider.id,
    detect: () => opts.provider.detect(),
    run: async <T>(req: AgentRunRequest<T>): Promise<AgentRunResult<T>> => {
      const result = await opts.provider.run(req);
      if (result.costUsd !== undefined) costUsd = (costUsd ?? 0) + result.costUsd;
      return result;
    },
  };

  const stamp = (body: EventBody): EngineEvent =>
    ({ ...body, buildId, seq, at: new Date().toISOString() }) as EngineEvent;
  const send = (event: EngineEvent): void => {
    seq = event.seq + 1;
    log.push(event);
    opts.onEvent(event);
  };
  const emit = (body: EventBody): void => {
    if (!closed) send(stamp(body));
  };
  const close = (body: EventBody): void => {
    send(stamp(body));
    closed = true;
  };

  const names = new Map<string, string>();
  const sources = new Map<string, { chapter: number; start: number; end: number }>();
  // The dataset has no book, so only the world pack knows where a fact is told.
  for (const f of world && !dataset
    ? [...world.characters, ...world.places, ...world.objects, ...world.events, ...world.rules]
    : []) {
    if ("name" in f) names.set(f.id, f.name);
    const first = f.sources[0];
    if (first) sources.set(f.id, { chapter: first.chapter, start: first.start, end: first.end });
  }
  const nameOf = (id: string): string | undefined => (view ? view.nameOf(id) : names.get(id));
  /** Elements a Builder pass has announced, so a rebuild after repair updates instead of adding. */
  let announced = new Set<string>();

  const canonIndex = dataset ? indexDataset(dataset) : undefined;
  /** The part of the stage context every stage run takes. */
  const stageCtx = (ctx: StageContext) => ({
    signal: ctx.signal,
    onEvent: ctx.onProviderEvent,
    onUsage: ctx.onUsage,
  });

  const defaults: Record<StageKey, StageImpl> = {
    director: (_data, ctx) => runDirector(provider, { prompt, ...source }, stageCtx(ctx)),
    lorekeeper: (data, ctx) =>
      runLorekeeper(
        provider,
        {
          prompt,
          director: required(data.director, "director"),
          answers: required(data.answers, "answers"),
          ...source,
        },
        stageCtx(ctx),
      ),
    designer: (data, ctx) =>
      runDesigner(
        provider,
        {
          prompt: withRepairNotes(prompt, data.repair?.designer),
          director: required(data.director, "director"),
          answers: required(data.answers, "answers"),
          selection: required(data.lorekeeper, "lorekeeper"),
          ...source,
        },
        stageCtx(ctx),
      ),
    writer: (data, ctx) =>
      runWriter(
        provider,
        {
          prompt: withRepairNotes(prompt, data.repair?.writer),
          answers: required(data.answers, "answers"),
          selection: required(data.lorekeeper, "lorekeeper"),
          design: required(data.designer, "designer"),
          ...source,
        },
        stageCtx(ctx),
      ),
    builder: async (data) => {
      const built = buildBlueprint({
        worldId,
        prompt,
        director: required(data.director, "director"),
        answers: required(data.answers, "answers"),
        selection: required(data.lorekeeper, "lorekeeper"),
        design: required(data.designer, "designer"),
        writing: required(data.writer, "writer"),
        ...(dataset ? { nameOf } : { world }),
      });
      if (!built.blueprint) {
        throw new ProviderError(
          "bad-output",
          `Could not assemble the game: ${built.errors.join("; ")}`,
        );
      }
      const patches = blueprintPatches(built.blueprint);
      const now = new Set(patches.map(elementKey));
      for (const key of announced) {
        if (now.has(key)) continue;
        const [kind, id] = key.split(":");
        emit({
          type: "blueprint.patched",
          stage: "builder",
          op: "remove",
          path: "",
          value: null,
          element: { kind: kind as keyof typeof FOCUS_KIND, id: id ?? "" },
        });
      }
      patches.forEach((patch, i) => {
        const el = patch.element;
        const name = (el && nameOf(el.id)) ?? el?.id ?? "";
        emit({
          type: "stage.progress",
          stage: "builder",
          message: brief(`${BUILD_VERB[el?.kind ?? "room"]} ${name}`),
          done: i + 1,
          total: patches.length,
          ...(el && { focus: { kind: FOCUS_KIND[el.kind], elementId: el.id } }),
        });
        emit({ ...patch, op: announced.has(elementKey(patch)) ? "update" : "add" });
      });
      announced = now;
      return { blueprint: built.blueprint, adjustments: built.adjustments };
    },
    checks: async (data) => {
      const { blueprint } = required(data.builder, "builder");
      return {
        test: { ...testBlueprint(blueprint), checks: testChecks(blueprint) },
        issues: canonIndex
          ? toCanonIssues(checkCanonV2(canonIndex, { blueprint }), blueprint)
          : checkCanon(blueprint, world as WorldPack),
      };
    },
  };

  const runners = {} as Record<StageKey, StageRunner>;
  for (const key of Object.keys(defaults) as StageKey[]) {
    const base = opts.stages?.[key] ?? defaults[key];
    const impl: StageImpl =
      key === "director"
        ? async (data, ctx) => {
            const out = (await base(data, ctx)) as DirectorOutput;
            if (out.gameType === "mystery") return out;
            // v1 only builds mysteries; never let another type reach the paid stages.
            emit({
              type: "stage.progress",
              stage: AGENT_STAGE.director,
              message: `Director chose "${out.gameType}"; building a mystery instead.`,
            });
            return { ...out, gameType: "mystery" };
          }
        : base;
    runners[key] = (data, signal) => {
      const stage = AGENT_STAGE[key];
      for (const s of key === "checks" ? (["tester", "canon"] as const) : [stage]) {
        emit({ type: "stage.progress", stage: s, message: START_MESSAGE[s] });
      }
      const focus = createFocusTracker({
        onFocus: (f) => {
          const id = f.factIds[0];
          emit({
            type: "stage.progress",
            stage,
            message: brief(`Thinking about ${nameOf(id) ?? id}…`),
            focus: f,
          });
        },
        ...(view && { kindOf: view.kindOf }),
      });
      return impl(data, {
        signal,
        onProviderEvent: (e) => {
          emit(providerEventBody(stage, e));
          if (e.type === "text-delta") focus.push(e.text);
        },
        onUsage: (u) => {
          const read = u.usage?.cacheReadTokens;
          const created = u.usage?.cacheCreationTokens;
          if (read === undefined && created === undefined && u.costUsd === undefined) return;
          emit({
            type: "usage.updated",
            status: "ok",
            stage: u.stage,
            ...(u.costUsd !== undefined && { costUsd: u.costUsd }),
            ...(read !== undefined && { cacheReadTokens: read }),
            ...(created !== undefined && { cacheCreationTokens: created }),
          });
        },
      });
    };
  }

  emit({ type: "build.started", prompt });

  const actor = createActor(buildMachine, {
    input: { emit, runners, sourceOf: (id) => sources.get(id) },
  });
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

  /** Saves a passing build and emits `build.completed`; a save failure fails the build instead. */
  async function complete(data: FinishedData, repairs: number): Promise<BuildResult> {
    const { blueprint, adjustments } = data.builder;
    const gameId = blueprint.meta.id;
    const { test, issues } = data.checks;
    const report: BuildReport = {
      gameId,
      worldId,
      buildId,
      durationMs: Date.now() - startedAt,
      ...(costUsd !== undefined && { costUsd }),
      repairs,
      test,
      canon: {
        errors: issues.filter((i) => i.severity === "error").length,
        warnings: issues.filter((i) => i.severity === "warning").length,
        issues,
      },
      adjustments,
    };
    // Nothing more is emitted from here: the completion is the next (and last) event.
    closed = true;
    const completed = stamp({ type: "build.completed", gameId, blueprint });
    let gameDir: string | undefined;
    try {
      if (opts.gamesDir !== undefined) {
        // The thinking deltas are noise in a saved log; the rest tells the build's story.
        const saved = [...log, completed].filter((e) => e.type !== "agent.thinking");
        gameDir = await saveGame(opts.gamesDir, worldId, blueprint, saved, report);
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      close({ type: "build.failed", reason: "exited" });
      throw new ProviderError("exited", `Could not save the game: ${message}`);
    }
    send(completed);
    const { director, answers, lorekeeper, designer, writer } = data;
    return {
      buildId,
      director,
      answers,
      lorekeeper,
      designer,
      writer,
      blueprint,
      gameId,
      report,
      ...(gameDir !== undefined && { gameDir }),
    };
  }

  const done = (async (): Promise<BuildResult> => {
    try {
      await toPromise(actor);
    } finally {
      opts.signal?.removeEventListener("abort", cancel);
    }
    const snapshot = actor.getSnapshot();
    const { director, answers, lorekeeper, designer, writer, builder, checks } =
      snapshot.context.data;
    if (
      snapshot.value === "done" &&
      director &&
      answers &&
      lorekeeper &&
      designer &&
      writer &&
      builder &&
      checks
    ) {
      return complete(
        { director, answers, lorekeeper, designer, writer, builder, checks },
        snapshot.context.repairs,
      );
    }
    const error =
      snapshot.value === "failed" && snapshot.context.error
        ? snapshot.context.error
        : new ProviderError("cancelled", "Build cancelled");
    close({ type: "build.failed", reason: snapshot.context.failReason ?? error.kind });
    throw error;
  })();

  return { buildId, submitAnswers, cancel, done };
}
