import { Blueprint } from "@ce/contracts";
import { useEffect, useReducer, useState } from "react";
import tinyBlueprintJson from "../../../../../packages/contracts/fixtures/tiny-blueprint.json";
import {
  applyEvent,
  type DirectorView,
  initialPanelState,
  type PanelState,
} from "../lib/event-rows";
import { type ClaudeStatus, describeClaudeStatus } from "../lib/status";
import { PlayerFrame } from "../player-frame";

const MAX_PROMPT = 2000;
const tinyBlueprint = Blueprint.parse(tinyBlueprintJson);

type PanelAction = { kind: "reset" } | { kind: "event"; event: Parameters<typeof applyEvent>[1] };

function panelReducer(state: PanelState, action: PanelAction): PanelState {
  return action.kind === "reset" ? initialPanelState : applyEvent(state, action.event);
}

function DirectorQuestions({ director }: { director: DirectorView }) {
  const [answers, setAnswers] = useState<Record<string, string>>(() =>
    Object.fromEntries(director.questions.map((q) => [q.id, q.default])),
  );
  return (
    <section data-testid="director-questions" className="rounded border border-neutral-300 p-3">
      <h2 className="text-base font-semibold">{director.title}</h2>
      <div className="mt-2 space-y-3">
        {director.questions.map((q) => (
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
      </div>
    </section>
  );
}

export function Skeleton() {
  const [claude, setClaude] = useState<ClaudeStatus | null>(null);
  const [statusFailed, setStatusFailed] = useState(false);
  const [prompt, setPrompt] = useState("");
  const [buildId, setBuildId] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [panel, dispatch] = useReducer(panelReducer, initialPanelState);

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
    const unsubscribe = window.ce.onEvent((event) => {
      dispatch({ kind: "event", event });
      if (event.type === "build.completed" || event.type === "build.failed") setRunning(false);
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  async function build() {
    dispatch({ kind: "reset" });
    setStartError(null);
    setBuildId(null);
    setRunning(true);
    try {
      const response = await window.ce.startBuild(prompt.trim());
      setBuildId(response.buildId);
    } catch (error) {
      setRunning(false);
      setStartError(error instanceof Error ? error.message : String(error));
    }
  }

  const statusLabel = statusFailed
    ? "Claude Code status unavailable"
    : (claude?.label ?? "Checking Claude Code...");
  const canBuild = claude?.available === true && !running && prompt.trim().length > 0;
  const errorText = startError ?? panel.error;

  return (
    <main className="mx-auto grid max-w-6xl gap-6 p-6 text-neutral-900 lg:grid-cols-[minmax(0,1fr)_minmax(0,28rem)]">
      <div className="min-w-0 space-y-4">
        <header className="flex items-baseline justify-between gap-4">
          <h1 className="text-lg font-semibold">Character Engine</h1>
          <div className="flex items-baseline gap-4 text-sm text-neutral-600">
            {panel.usage && <span data-testid="usage">{panel.usage}</span>}
            <span data-testid="status">{statusLabel}</span>
          </div>
        </header>

        <div className="space-y-2">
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
              onClick={build}
              className="rounded bg-neutral-900 px-3 py-1.5 text-sm text-white disabled:opacity-40"
            >
              Build
            </button>
            {running && (
              <button
                type="button"
                data-testid="cancel"
                disabled={!buildId}
                onClick={() => buildId && void window.ce.cancelBuild(buildId)}
                className="rounded border border-neutral-400 px-3 py-1.5 text-sm disabled:opacity-40"
              >
                Cancel
              </button>
            )}
            <span className="ml-auto text-xs text-neutral-500">
              {prompt.length}/{MAX_PROMPT}
            </span>
          </div>
        </div>

        {errorText && (
          <p
            role="alert"
            data-testid="error"
            className="rounded border border-red-300 bg-red-50 p-2 text-sm text-red-800"
          >
            {errorText}
          </p>
        )}

        {panel.director && <DirectorQuestions director={panel.director} />}

        <ul
          data-testid="event-list"
          className="max-h-96 space-y-1 overflow-y-auto rounded border border-neutral-200 p-2 font-mono text-xs"
        >
          {panel.rows.length === 0 && <li className="text-neutral-400">No events yet</li>}
          {panel.rows.map((row) =>
            row.kind === "thinking" ? (
              <li key={row.key} className="whitespace-pre-wrap text-neutral-600">
                <span className="mr-2 font-semibold text-neutral-800">{row.stage}</span>
                {row.text}
              </li>
            ) : (
              <li key={row.key}>
                <span className="mr-2 font-semibold">{row.type}</span>
                <span className="text-neutral-600">{row.detail}</span>
              </li>
            ),
          )}
        </ul>
      </div>

      <aside className="min-w-0">
        <PlayerFrame blueprint={tinyBlueprint} />
      </aside>
    </main>
  );
}
