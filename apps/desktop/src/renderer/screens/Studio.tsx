import { Blueprint, type ListGamesResponse } from "@ce/contracts";
import { useCallback, useEffect, useReducer, useState } from "react";
import tinyBlueprintJson from "../../../../../packages/contracts/fixtures/tiny-blueprint.json";
import { Button } from "../components/Button";
import { CueLight } from "../components/CueLight";
import { GameListItem } from "../components/GameListItem";
import { PromptInput } from "../components/PromptInput";
import { QuestionPicker } from "../components/QuestionPicker";
import { useToast } from "../components/Toast";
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
  waiting: "text-faint",
  running: "text-accent",
  done: "text-success",
  failed: "text-danger",
  repairing: "text-warning",
};

function GameList({
  games,
  onOpen,
}: {
  games: ListGamesResponse["games"];
  onOpen: (game: ListGamesResponse["games"][number]) => void;
}) {
  return (
    <section data-testid="games-list" className="space-y-3" aria-labelledby="games-heading">
      <h2 id="games-heading" className="m-0 font-text text-heading text-text">
        Your games
      </h2>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {games.map((g) => (
          <li key={`${g.worldId}/${g.gameId}`} data-testid={`game-${g.gameId}`}>
            <GameListItem
              game={{
                id: `${g.worldId}/${g.gameId}`,
                title: g.title,
                logline: g.logline,
                updatedAt: g.createdAt,
              }}
              onOpen={() => onOpen(g)}
            />
          </li>
        ))}
      </ul>
    </section>
  );
}

const chip = "rounded-full border px-2 py-0.5 text-ui-sm";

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
    <form
      data-testid="director-questions"
      className="flex flex-col gap-6"
      onSubmit={(e) => {
        e.preventDefault();
        if (!disabled)
          onSubmit(
            questions.map((q) => ({ questionId: q.id, answer: answers[q.id] ?? q.default })),
          );
      }}
    >
      <div className="flex items-center gap-2.5">
        <CueLight state="go" decorative />
        <h2 className="m-0 font-text text-heading text-text">A few quick choices</h2>
      </div>
      {questions.map((q) => (
        <QuestionPicker
          key={q.id}
          name={q.id}
          question={q.text}
          value={answers[q.id] ?? q.default}
          options={q.options.map((option) => ({
            id: option,
            label: option,
            suggested: option === q.default,
          }))}
          onChange={(id) => setAnswers((prev) => ({ ...prev, [q.id]: id }))}
        />
      ))}
      <Button
        type="submit"
        variant="primary"
        size="lg"
        data-testid="submit-answers"
        disabled={disabled}
        className="self-start"
      >
        Build the game
      </Button>
    </form>
  );
}

function StageLine({ id, stage }: { id: UiStageId; stage: BuildState["stages"][UiStageId] }) {
  if (stage.status === "done" && stage.summary) {
    return (
      <p data-testid={`summary-${id}`} className="mt-1 text-ui-sm text-muted">
        {stage.summary}
      </p>
    );
  }
  if (stage.status !== "running" && stage.status !== "repairing") return null;
  return (
    <div className="mt-1 space-y-0.5 text-ui-sm text-muted">
      <p className="flex items-center gap-1.5">
        <span>{RUNNING_LINE[id]}</span>
        <span aria-hidden="true" className="ce-dots">
          <i />
          <i />
          <i />
        </span>
        {stage.chars > 0 && (
          <span className="ml-auto tabular-nums text-faint">{formatCount(stage.chars)} chars</span>
        )}
      </p>
      {stage.snippet && <p className="break-words italic text-faint">{stage.snippet}</p>}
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
            className="rounded-md border border-line-soft bg-surface p-3"
          >
            <div className="flex items-baseline justify-between">
              <span className="text-ui font-semibold">{STAGE_TITLE[id]}</span>
              <span className={`text-ui-sm ${STATUS_CLASS[stage.status]}`}>
                {STATUS_LABEL[stage.status]}
              </span>
            </div>
            <StageLine id={id} stage={stage} />
            <div className="mt-1 flex flex-wrap gap-1">
              {stage.facts.map((fact) => (
                <span key={fact} title={fact} className={`${chip} border-line`}>
                  {factLabel(fact)}
                </span>
              ))}
              {isChecks &&
                build.tests.map((t, i) => (
                  <span
                    // biome-ignore lint/suspicious/noArrayIndexKey: append-only list
                    key={i}
                    title={t.details}
                    className={`${chip} ${t.ok ? "border-success text-success" : "border-danger text-danger"}`}
                  >
                    {t.ok ? "Solvable" : "Test failed"}
                  </span>
                ))}
              {isChecks && build.canonPassed && (
                <span className={`${chip} border-success text-success`}>Canon OK</span>
              )}
              {isChecks &&
                build.issues.map((issue) => (
                  <span
                    key={issue.id}
                    title={issue.message}
                    className={`${chip} ${
                      issue.severity === "error"
                        ? "border-danger text-danger"
                        : "border-warning text-warning"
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
                    className={`${chip} border-warning text-warning`}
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
  const toast = useToast();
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
  const statusState =
    statusFailed || claude?.available === false ? "error" : claude ? "clear" : "standby";
  const phase = build.phase;
  const inProgress = phase === "starting" || phase === "awaiting-answers" || phase === "building";
  const ready = claude?.available === true;
  const errorText =
    startError ??
    (phase === "failed" && build.failReason ? describeFailReason(build.failReason) : null);
  const wide = phase === "completed" || phase === "building" || phase === "failed";

  return (
    <main
      className={`mx-auto space-y-8 px-6 py-10 text-text ${wide ? "max-w-4xl" : "max-w-[640px]"}`}
    >
      {phase === "idle" && (
        <header className="space-y-3">

          <p className="m-0 font-text text-read text-muted">

            scene.
          </p>
        </header>
      )}

      {errorText && (
        <div
          role="alert"
          data-testid="error"
          className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-line bg-surface-raised p-5 shadow-1"
        >
          <div className="flex min-w-0 flex-1 gap-3">
            <span className="mt-1.5">
              <CueLight state="error" decorative />
            </span>
            <div className="min-w-0 space-y-1.5">
              <p className="m-0 font-text text-read text-text">{errorText}</p>
              {phase === "failed" && !startError && build.failDetail && (
                <p data-testid="error-detail" className="m-0 break-words text-ui-sm text-muted">
                  {build.failDetail}
                </p>
              )}
              {phase === "failed" && !startError && build.resetsAt !== null && (
                <p data-testid="error-resets" className="m-0 text-ui-sm text-muted">
                  Resets at {formatResetTime(build.resetsAt)}
                </p>
              )}
            </div>
          </div>
          {phase === "failed" && (
            <div className="flex shrink-0 gap-2">
              <Button variant="primary" onClick={newGame}>
                Try again
              </Button>
              {games.length > 0 && (
                <Button
                  data-testid="play-saved"
                  onClick={() => games[0] && void openGame(games[0])}
                >
                  Play a saved game
                </Button>
              )}
            </div>
          )}
        </div>
      )}

      {phase === "idle" && (
        <section className="space-y-3">
          <div data-testid="prompt-box">
            <PromptInput
              value={prompt}
              onChange={setPrompt}
              onSubmit={() => void startBuild()}
              maxLength={MAX_PROMPT}
              disabled={!ready}

              submitLabel="Continue"
            />
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <span className="inline-flex items-center gap-2 text-ui-sm text-muted">
              <CueLight state={statusState} decorative />
              <span data-testid="status">{statusLabel}</span>
            </span>
            {devFixture && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => dispatch({ kind: "play", blueprint: devFixture })}
              >
                Preview sample game (dev)
              </Button>
            )}
          </div>
        </section>
      )}

      {phase === "idle" && games.length > 0 && <GameList games={games} onOpen={openGame} />}

      {phase === "starting" && (
        <p className="m-0 flex items-center gap-2.5 font-text text-read text-muted">
          <CueLight state="go" decorative />
          Starting the build...
        </p>
      )}

      {phase === "awaiting-answers" && (
        <Questions questions={build.questions} disabled={submitting} onSubmit={submit} />
      )}

      {(phase === "building" || phase === "failed") && (
        <div data-testid="build-view">
          <StageList build={build} />
        </div>
      )}

      {inProgress && (
        <Button
          data-testid="cancel"
          disabled={!build.buildId}
          onClick={() => build.buildId && void window.ce.cancelBuild(build.buildId)}
        >
          Cancel
        </Button>
      )}

      {phase === "completed" && build.blueprint && (
        <section className="space-y-4">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0 space-y-1">
              <h2 data-testid="play-title" className="m-0 font-text text-heading text-text">
                {build.blueprint.meta.title}
              </h2>
              <p className="m-0 font-text text-read text-muted">{build.blueprint.meta.logline}</p>
            </div>
            <Button data-testid="new-game" onClick={newGame}>
              New game
            </Button>
          </div>
          <PlayerFrame
            blueprint={build.blueprint}
            onClueGained={(clue) => toast.show({ variant: "success", message: clue.text })}
          />
        </section>
      )}
    </main>
  );
}
