import { Blueprint, type DatasetWorld, type ListGamesResponse } from "@ce/contracts";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import tinyBlueprintJson from "../../../../../packages/contracts/fixtures/tiny-blueprint.json";
import { Button } from "../components/Button";
import { CueLight } from "../components/CueLight";
import { GameListItem } from "../components/GameListItem";
import { PromptInput } from "../components/PromptInput";
import { QuestionPicker } from "../components/QuestionPicker";
import { ReplayPanel } from "../dev/ReplayPanel";
import type { RecordedBuildKind } from "../dev/recorded";
import type { ReplayController } from "../dev/replay";
import {
  applyBuildEvent,
  type BuildState,
  describeFailReason,
  formatResetTime,
  initialBuildState,
  startedBuild,
} from "../lib/build-state";
import { type ClaudeStatus, describeClaudeStatus } from "../lib/status";
import { PlayerFrame } from "../player-frame";
import { BuildReveal, ipcBookSource, LiveBuild } from "./LiveBuild";
import { LiveBuildDatasetContext } from "./LiveBuild/LiveBuild";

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
  const form = useRef<HTMLFormElement>(null);
  // Arriving here, the first question takes focus (its selected option), so the keyboard can start.
  useEffect(() => {
    form.current?.querySelector<HTMLInputElement>('input[type="radio"]:checked')?.focus();
  }, []);
  return (
    <form
      ref={form}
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

export function Studio() {
  const [claude, setClaude] = useState<ClaudeStatus | null>(null);
  const [statusFailed, setStatusFailed] = useState(false);
  const [prompt, setPrompt] = useState("");
  const [build, dispatch] = useReducer(reducer, initialBuildState);
  const [startError, setStartError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [games, setGames] = useState<ListGamesResponse["games"]>([]);

  // The world's dataset, fetched once a build starts. A world without one leaves the book-pane screen as it was.
  const [dataset, setDataset] = useState<DatasetWorld | undefined>();
  const [replay, setReplay] = useState<ReplayController | null>(null);
  const playRef = useRef<HTMLElement>(null);
  const promptBox = useRef<HTMLDivElement>(null);
  const tryAgain = useRef<HTMLDivElement>(null);

  // Build → play reveal: only when this build was watched to completion (not when opening a saved game).
  const [revealing, setRevealing] = useState(false);
  const [seenPhase, setSeenPhase] = useState(build.phase);
  if (seenPhase !== build.phase) {
    setSeenPhase(build.phase);
    setRevealing(seenPhase === "building" && build.phase === "completed");
  }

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

  const building = build.phase === "starting" || build.phase === "building";
  useEffect(() => {
    if (!building || dataset) return;
    let cancelled = false;
    window.ce
      .getDataset(book.worldId)
      .then((r) => {
        if (!cancelled) setDataset(r.world);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [building, dataset, book.worldId]);

  // Focus follows the screen: back at the prompt (after Stop build, a failure or New game) the prompt
  // takes it; on a failure the way out does, since the Stop button it came from is gone.
  const lastPhase = useRef(build.phase);
  useEffect(() => {
    const prev = lastPhase.current;
    lastPhase.current = build.phase;
    if (prev === build.phase) return;
    if (build.phase === "idle") promptBox.current?.querySelector("textarea")?.focus();
    else if (build.phase === "failed") tryAgain.current?.querySelector("button")?.focus();
  }, [build.phase]);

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
    replay?.stop();
    setReplay(null);
    setStartError(null);
    setSubmitting(false);
    dispatch({ kind: "reset" });
  }

  /** Dev only: feeds a recorded build through the same reducer, at its recorded pace. */
  async function replayRecorded(kind: RecordedBuildKind) {
    const [{ createReplay }, { recordedBuild }] = await Promise.all([
      import("../dev/replay"),
      import("../dev/recorded"),
    ]);
    newGame();
    dispatch({ kind: "start" });
    setReplay(
      createReplay(recordedBuild(kind), { onEvent: (event) => dispatch({ kind: "event", event }) }),
    );
  }

  function cancelBuild() {
    if (replay && build.buildId) {
      replay.stop();
      setReplay(null);
      dispatch({
        kind: "event",
        event: {
          type: "build.failed",
          reason: "cancelled",
          buildId: build.buildId,
          seq: build.live.lastSeq + 1,
          at: new Date().toISOString(),
        },
      });
      return;
    }
    if (build.buildId) void window.ce.cancelBuild(build.buildId);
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
  const replayPanel =
    import.meta.env.DEV && replay ? (
      <ReplayPanel
        replay={replay}
        onStop={() => {
          setReplay(null);
          dispatch({ kind: "reset" });
        }}
      />
    ) : null;

  const errorBox = errorText ? (
    <div
      role="alert"
      data-testid="error"
      className="flex w-full max-w-[640px] flex-wrap items-center justify-between gap-4 rounded-lg border border-line bg-surface-raised p-5 shadow-1"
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
        <div ref={tryAgain} className="flex shrink-0 gap-2">
          <Button variant="primary" onClick={newGame}>
            Try again
          </Button>
          {games.length > 0 && (
            <Button data-testid="play-saved" onClick={() => games[0] && void openGame(games[0])}>
              Play a saved game
            </Button>
          )}
        </div>
      )}
    </div>
  ) : null;

  // The live build: crew, book and board (a failure takes the board's place).
  if ((phase === "building" || phase === "failed") && build.buildId) {
    return (
      <div className="h-[calc(100vh-52px)]">
        <LiveBuild
          build={build}
          book={book}
          dataset={dataset}
          onCancel={cancelBuild}
          failure={phase === "failed" ? errorBox : undefined}
        />
        {replayPanel}
      </div>
    );
  }

  if (phase === "completed" && build.blueprint) {
    return (
      <div className="relative h-[calc(100vh-52px)] overflow-hidden">
        {/* The play view fills the window below the header: the game scales inside, the page never scrolls. */}
        <main
          ref={playRef}
          style={revealing ? { opacity: 0 } : undefined}
          className="flex h-full min-h-0 flex-col gap-3 px-6 pb-5 pt-4 text-text"
        >
          <div className="flex shrink-0 items-center justify-between gap-4">
            <div className="flex min-w-0 items-baseline gap-3">
              <h2
                data-testid="play-title"
                className="m-0 shrink-0 font-text text-heading text-text"
              >
                {build.blueprint.meta.title}
              </h2>
              <p className="m-0 min-w-0 truncate font-text text-read text-muted">
                {build.blueprint.meta.logline}
              </p>
            </div>
            <Button data-testid="new-game" onClick={newGame}>
              New game
            </Button>
          </div>
          <div className="min-h-0 flex-1">
            <PlayerFrame blueprint={build.blueprint} />
          </div>
        </main>
        {revealing ? (
          <LiveBuildDatasetContext.Provider value={dataset}>
            <BuildReveal
              build={build}
              book={book}
              playRef={playRef}
              onDone={() => {
                setRevealing(false);
                setReplay(null);
              }}
            />
          </LiveBuildDatasetContext.Provider>
        ) : null}
        {revealing ? replayPanel : null}
      </div>
    );
  }

  return (
    <main className="mx-auto max-w-[640px] space-y-8 px-6 py-10 text-text">
      {phase === "idle" && (
        <header className="space-y-3">

          <p className="m-0 font-text text-read text-muted">

            scene.
          </p>
        </header>
      )}

      {errorBox}

      {phase === "idle" && (
        <section className="space-y-3">
          <div data-testid="prompt-box" ref={promptBox}>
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
            {import.meta.env.DEV && (
              <Button
                variant="ghost"
                size="sm"
                data-testid="replay-recorded"

              >
                Replay recorded build (dev)
              </Button>
            )}
            {import.meta.env.DEV && (
              <Button
                variant="ghost"
                size="sm"
                data-testid="replay-recorded-dataset"
                onClick={() => void replayRecorded("mystery")}
              >
                Replay dataset build (dev)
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

      {inProgress && (
        <Button data-testid="cancel" disabled={!build.buildId} onClick={cancelBuild}>
          Cancel
        </Button>
      )}
    </main>
  );
}
