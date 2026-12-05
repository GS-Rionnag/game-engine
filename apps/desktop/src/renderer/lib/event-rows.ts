import { DirectorOutput, type EngineEvent, type StageId } from "@ce/contracts";
import { describeBuildFailure, describeProviderError } from "./errors";

export type DirectorView = Pick<DirectorOutput, "title" | "questions">;

type Row =
  | { kind: "event"; key: string; type: string; detail: string }
  | { kind: "thinking"; key: string; stage: StageId; text: string };

export type PanelState = {
  rows: Row[];
  usage: string | null;
  director: DirectorView | null;
  error: string | null;
  finished: boolean;
};

export const initialPanelState: PanelState = {
  rows: [],
  usage: null,
  director: null,
  error: null,
  finished: false,
};

/** Validates a Director stage output with the shared contract schema. */
export function parseDirectorOutput(output: unknown): DirectorView | null {
  const parsed = DirectorOutput.safeParse(output);
  return parsed.success ? { title: parsed.data.title, questions: parsed.data.questions } : null;
}

function usageLabel(event: Extract<EngineEvent, { type: "usage.updated" }>): string | null {
  if (event.utilization === undefined) return null;
  // The CLI reports a 0..1 fraction; tolerate a 0..100 value too.
  const percent = Math.round(event.utilization <= 1 ? event.utilization * 100 : event.utilization);
  const name = event.window === "five_hour" || event.window === undefined ? "5-hour" : event.window;
  return `${name} usage: ${percent}%`;
}

function detailOf(event: EngineEvent): string {
  switch (event.type) {
    case "build.started":
      return event.prompt;
    case "stage.started":
    case "stage.completed":
    case "repair.started":
      return event.stage;
    case "stage.progress":
      return `${event.stage}: ${event.message}`;
    case "agent.tool":
      return `${event.stage}: ${event.name}`;
    case "fact.selected":
      return `${event.stage}: ${event.factId}`;
    case "build.completed":
      return event.gameId;
    case "test.result":
      return `${event.ok ? "ok" : "failed"}: ${event.details}`;
    case "canon.issue":
      return `${event.severity}: ${event.message}`;
    case "blueprint.patched":
      return `${event.stage}: ${event.path}`;
    case "asset.created":
      return `${event.kind}: ${event.path}`;
    default:
      return "";
  }
}

function eventRow(event: EngineEvent, detail = detailOf(event)): Row {
  return { kind: "event", key: String(event.seq), type: event.type, detail };
}

/** Pure reducer: folds one engine event into the panel's display state. */
export function applyEvent(state: PanelState, event: EngineEvent): PanelState {
  switch (event.type) {
    case "agent.thinking": {
      const last = state.rows[state.rows.length - 1];
      if (last?.kind === "thinking" && last.stage === event.stage) {
        const rows = state.rows.slice(0, -1);
        rows.push({ ...last, text: last.text + event.textDelta });
        return { ...state, rows };
      }
      const row: Row = {
        kind: "thinking",
        key: String(event.seq),
        stage: event.stage,
        text: event.textDelta,
      };
      return { ...state, rows: [...state.rows, row] };
    }
    case "usage.updated":
      return { ...state, usage: usageLabel(event) ?? state.usage };
    case "stage.completed": {
      const director = event.stage === "director" ? parseDirectorOutput(event.output) : null;
      return {
        ...state,
        rows: [...state.rows, eventRow(event)],
        director: director ?? state.director,
      };
    }
    case "stage.failed": {
      const message = describeProviderError(event.error);
      return {
        ...state,
        rows: [...state.rows, eventRow(event, `${event.stage}: ${message}`)],
        error: message,
      };
    }
    case "build.failed": {
      const message = describeBuildFailure(event.reason);
      return {
        ...state,
        rows: [...state.rows, eventRow(event, message)],
        // A stage.failed message is usually more specific; keep it if present.
        error: state.error ?? message,
        finished: true,
      };
    }
    case "build.completed":
      return { ...state, rows: [...state.rows, eventRow(event)], finished: true };
    default:
      return { ...state, rows: [...state.rows, eventRow(event)] };
  }
}
