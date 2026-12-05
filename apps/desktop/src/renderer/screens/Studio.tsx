import { Blueprint, type ListGamesResponse } from "@ce/contracts";
import { useCallback, useEffect, useReducer, useState } from "react";
import tinyBlueprintJson from "../../../../../packages/contracts/fixtures/tiny-blueprint.json";
import {
  applyBuildEvent,
  type BuildState,
  describeFailReason,
  factLabel,
  formatResetTime,
  initialBuildState,
  STAGE_ORDER,
  type StageStatus,
  startedBuild,
  type UiStageId,
} from "../lib/build-state";
import { formatCount, RUNNING_LINE } from "../lib/stage-progress";
import { type ClaudeStatus, describeClaudeStatus } from "../lib/status";
import { PlayerFrame } from "../player-frame";

const MAX_PROMPT = 2000;
const devFixture = import.meta.env.DEV ? Blueprint.parse(tinyBlueprintJson) : null;

type Action =
  | { kind: "start" }
  | { kind: "reset" }
  | { kind: "event"; event: Parameters<typeof applyBuildEvent>[1] }
  | { kind: "play"; blueprint: Blueprint };

function reducer(state: BuildState, action: Action): BuildState {
  switch (action.kind) {
    case "start":
      return startedBuild();
    case "reset":
      return initialBuildState;
    case "event":
      return applyBuildEvent(state, action.event);
    case "play":
      return { ...state, phase: "completed", blueprint: action.blueprint };
  }
}

const STAGE_TITLE: Record<UiStageId, string> = {
  director: "Director",
  lorekeeper: "Lorekeeper",
  designer: "Designer",
  writer: "Writer",
  builder: "Builder",
  checks: "Checks",
};

const STATUS_LABEL: Record<StageStatus, string> = {
  waiting: "Waiting",
  running: "Working",
  done: "Done",
  failed: "Failed",
  repairing: "Repairing",
};

const STATUS_CLASS: Record<StageStatus, string> = {
  waiting: "text-neutral-400",
  running: "text-sky-700",
  done: "text-emerald-700",
  failed: "text-red-700",
  repairing: "text-amber-700",
};

function relativeDate(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "";
  const mins = Math.round((Date.now() - ms) / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? "yesterday" : `${days} days ago`;
}

function GameList({
  games,
  onOpen,
}: {
  games: ListGamesResponse["games"];
  onOpen: (game: ListGamesResponse["games"][number]) => void;
}) {
  return (
    <section data-testid="games-list" className="space-y-2">
      <h2 className="text-base font-semibold">Your games</h2>
      <ul className="space-y-2">
        {games.map((g) => (
          <li key={`${g.worldId}/${g.gameId}`}>
            <button
              type="button"
              data-testid={`game-${g.gameId}`}
              onClick={() => onOpen(g)}
              className="w-full rounded border border-neutral-200 p-3 text-left hover:bg-neutral-50"
            >
              <span className="flex items-baseline justify-between gap-3">
                <span className="text-sm font-semibold">{g.title}</span>
                <span className="text-xs text-neutral-500">{relativeDate(g.createdAt)}</span>
              </span>
              <span className="block text-xs text-neutral-600">{g.logline}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

const chip = "rounded-full border px-2 py-0.5 text-xs";

function Questions({
  questions,
  disabled,
  onSubmit,
}: {
  questions: BuildState["questions"];
  disabled: boolean;
  onSubmit: (answers: { questionId: string; answer: string }[]) => void;
}) {
  const [answers, setAnswers] = useState<Record<string, string>>(() =>
    Object.fromEntries(questions.map((q) => [q.id, q.default])),
  );
  return (
    <section data-testid="director-questions" className="space-y-4">
      <h2 className="text-base font-semibold">A few quick choices</h2>
      {questions.map((q) => (
        <fieldset key={q.id}>
          <legend className="text-sm font-medium">{q.text}</legend>
          <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
            {q.options.map((option) => (
              <label key={option} className="flex items-center gap-1.5 text-sm">
                <input
                  type="radio"
                  name={q.id}
                  value={option}
                  checked={answers[q.id] === option}
                  onChange={() => setAnswers((prev) => ({ ...prev, [q.id]: option }))}
                />
                {option}
              </label>
            ))}
          </div>
        </fieldset>
      ))}
      <button
        type="button"
        data-testid="submit-answers"
        disabled={disabled}
        onClick={() =>
          onSubmit(questions.map((q) => ({ questionId: q.id, answer: answers[q.id] ?? q.default })))
        }
        className="rounded bg-neutral-900 px-3 py-1.5 text-sm text-white disabled:opacity-40"
      >
        Build the game
      </button>
    </section>
  );
}

function StageLine({ id, stage }: { id: UiStageId; stage: BuildState["stages"][UiStageId] }) {
  if (stage.status === "done" && stage.summary) {
    return (
      <p data-testid={`summary-${id}`} className="mt-1 text-xs text-neutral-600">
        {stage.summary}
      </p>
    );
  }
  if (stage.status !== "running" && stage.status !== "repairing") return null;
  return (
    <div className="mt-1 space-y-0.5 text-xs text-neutral-500">
      <p className="flex items-center gap-1.5">
        <span>{RUNNING_LINE[id]}</span>
        <span aria-hidden="true" className="ce-dots">
          <i />
          <i />
          <i />
        </span>
        {stage.chars > 0 && (
          <span className="ml-auto tabular-nums text-neutral-400">
            {formatCount(stage.chars)} chars
          </span>
        )}
      </p>
      {stage.snippet && <p className="break-words italic text-neutral-400">{stage.snippet}</p>}
    </div>
  );
}

function StageList({ build }: { build: BuildState }) {
  return (
    <ol className="space-y-2">
      {STAGE_ORDER.map((id) => {
        const stage = build.stages[id];
        const isChecks = id === "checks";
        return (
          <li
            key={id}
            data-testid={`stage-${id}`}
            data-status={stage.status}
            className="rounded border border-neutral-200 p-3"
          >
            <div className="flex items-baseline justify-between">
              <span className="text-sm font-semibold">{STAGE_TITLE[id]}</span>
              <span className={`text-xs ${STATUS_CLASS[stage.status]}`}>
                {STATUS_LABEL[stage.status]}
              </span>
            </div>
            <StageLine id={id} stage={stage} />
            <div className="mt-1 flex flex-wrap gap-1">
              {stage.facts.map((fact) => (
                <span key={fact} title={fact} className={`${chip} border-neutral-300`}>
                  {factLabel(fact)}
                </span>
              ))}
              {isChecks &&
                build.tests.map((t, i) => (
                  <span
                    // biome-ignore lint/suspicious/noArrayIndexKey: append-only list
                    key={i}
                    title={t.details}
                    className={`${chip} ${t.ok ? "border-emerald-300 text-emerald-800" : "border-red-300 text-red-800"}`}
                  >
                    {t.ok ? "Solvable" : "Test failed"}
                  </span>
                ))}
              {isChecks && build.canonPassed && (
                <span className={`${chip} border-emerald-300 text-emerald-800`}>Canon OK</span>
              )}
              {isChecks &&
                build.issues.map((issue) => (
                  <span
                    key={issue.id}
                    title={issue.message}
                    className={`${chip} ${
                      issue.severity === "error"
                        ? "border-red-300 text-red-800"
                        : "border-amber-300 text-amber-800"
                    } ${issue.resolved ? "line-through opacity-60" : ""}`}
                  >
                    {issue.message}
                  </span>
                ))}
              {build.repairs
                .filter(
                  (r) =>
                    r.stage === id || (isChecks && (r.stage === "tester" || r.stage === "canon")),
                )
                .map((r, i) => (
                  <span
                    // biome-ignore lint/suspicious/noArrayIndexKey: append-only list
                    key={i}
                    title={r.reason}
                    className={`${chip} border-amber-300 text-amber-800`}
                  >
                    Repairing: {r.reason}
                  </span>
                ))}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

export function Studio() {
  const [claude, setClaude] = useState<ClaudeStatus | null>(null);
  const [statusFailed, setStatusFailed] = useState(false);
  const [prompt, setPrompt] = useState("");
  const [build, dispatch] = useReducer(reducer, initialBuildState);
  const [startError, setStartError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [games, setGames] = useState<ListGamesResponse["games"]>([]);

  const refreshGames = useCallback(() => {
    window.ce
      .listGames()
      .then((r) => setGames(r.games))
      .catch(() => setGames([]));
  }, []);

  // Reload whenever we return to the prompt screen or a build ends.
  useEffect(() => {
    if (build.phase === "idle" || build.phase === "failed") refreshGames();
  }, [build.phase, refreshGames]);

  async function openGame(game: ListGamesResponse["games"][number]) {
    setStartError(null);
    try {
      const { blueprint } = await window.ce.getGame(game.worldId, game.gameId);
      dispatch({ kind: "play", blueprint });
    } catch (error) {
      setStartError(error instanceof Error ? error.message : String(error));
    }
  }

  useEffect(() => {
    let cancelled = false;
    window.ce
      .getStatus()
      .then((status) => {
        if (!cancelled) setClaude(describeClaudeStatus(status));
      })
      .catch(() => {
        if (!cancelled) setStatusFailed(true);
      });
    const unsubscribe = window.ce.onEvent((event) => dispatch({ kind: "event", event }));
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  function newGame() {
    setStartError(null);
    setSubmitting(false);
    dispatch({ kind: "reset" });
  }

  async function startBuild() {
    setStartError(null);
    setSubmitting(false);
    dispatch({ kind: "start" });
    try {
      await window.ce.startBuild(prompt.trim());
    } catch (error) {
      dispatch({ kind: "reset" });
      setStartError(error instanceof Error ? error.message : String(error));
    }
  }

  async function submit(answers: { questionId: string; answer: string }[]) {
    if (!build.buildId) return;
    setSubmitting(true);
    try {
      await window.ce.submitAnswers(build.buildId, answers);
    } catch (error) {
      setSubmitting(false);
      setStartError(error instanceof Error ? error.message : String(error));
    }
  }

  const statusLabel = statusFailed
    ? "Claude Code status unavailable"
    : (claude?.label ?? "Checking Claude Code...");
  const phase = build.phase;
  const inProgress = phase === "starting" || phase === "awaiting-answers" || phase === "building";
  const canBuild = claude?.available === true && prompt.trim().length > 0;
  const errorText =
    startError ??
    (phase === "failed" && build.failReason ? describeFailReason(build.failReason) : null);

  return (
    <main className="mx-auto max-w-3xl space-y-5 p-6 text-neutral-900">
      <header className="flex items-baseline justify-between gap-4">
        <h1 className="text-lg font-semibold">Character Engine</h1>
        <span data-testid="status" className="text-sm text-neutral-600">
          {statusLabel}
        </span>
      </header>

      {errorText && (
        <div
          role="alert"
          data-testid="error"
          className="flex items-center justify-between gap-3 rounded border border-red-300 bg-red-50 p-3 text-sm text-red-800"
        >
          <div className="space-y-1">
            <p>{errorText}</p>
            {phase === "failed" && !startError && build.failDetail && (
              <p data-testid="error-detail" className="break-words text-xs">
                {build.failDetail}
              </p>
            )}
            {phase === "failed" && !startError && build.resetsAt !== null && (
              <p data-testid="error-resets" className="text-xs">
                Resets at {formatResetTime(build.resetsAt)}
              </p>
            )}
          </div>
          {phase === "failed" && (
            <div className="flex shrink-0 gap-2">
              <button
                type="button"
                onClick={newGame}
                className="rounded border border-red-400 px-3 py-1 text-sm"
              >
                Try again
              </button>
              {games.length > 0 && (
                <button
                  type="button"
                  data-testid="play-saved"
                  onClick={() => games[0] && void openGame(games[0])}
                  className="rounded border border-red-400 px-3 py-1 text-sm"
                >
                  Play a saved game
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {phase === "idle" && (
        <section className="space-y-2">
          <textarea
            data-testid="prompt"
            aria-label="Describe your game"
            rows={4}
            maxLength={MAX_PROMPT}
            placeholder="Describe the game you want to build"
            className="w-full resize-y rounded border border-neutral-300 p-2 text-sm"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
          />
          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="build"
              disabled={!canBuild}
              onClick={startBuild}
              className="rounded bg-neutral-900 px-3 py-1.5 text-sm text-white disabled:opacity-40"
            >
              Build
            </button>
            {devFixture && (
              <button
                type="button"
                onClick={() => dispatch({ kind: "play", blueprint: devFixture })}
                className="text-xs text-neutral-500 underline"
              >
                Preview sample game (dev)
              </button>
            )}
            <span className="ml-auto text-xs text-neutral-500">
              {prompt.length}/{MAX_PROMPT}
            </span>
          </div>
        </section>
      )}

      {phase === "idle" && games.length > 0 && <GameList games={games} onOpen={openGame} />}

      {phase === "starting" && <p className="text-sm text-neutral-600">Starting the build...</p>}

      {phase === "awaiting-answers" && (
        <Questions questions={build.questions} disabled={submitting} onSubmit={submit} />
      )}

      {(phase === "building" || phase === "failed") && (
        <div data-testid="build-view">
          <StageList build={build} />
        </div>
      )}

      {inProgress && (
        <button
          type="button"
          data-testid="cancel"
          disabled={!build.buildId}
          onClick={() => build.buildId && void window.ce.cancelBuild(build.buildId)}
          className="rounded border border-neutral-400 px-3 py-1.5 text-sm disabled:opacity-40"
        >
          Cancel
        </button>
      )}

      {phase === "completed" && build.blueprint && (
        <section className="space-y-3">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 data-testid="play-title" className="text-xl font-semibold">
                {build.blueprint.meta.title}
              </h2>
              <p className="text-sm text-neutral-600">{build.blueprint.meta.logline}</p>
            </div>
            <button
              type="button"
              data-testid="new-game"
              onClick={newGame}
              className="shrink-0 rounded border border-neutral-400 px-3 py-1.5 text-sm"
            >
              New game
            </button>
          </div>
          <PlayerFrame blueprint={build.blueprint} />
        </section>
      )}
    </main>
  );
}
