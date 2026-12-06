/** The crew rail (DESIGN.md 1.2, 5): each pipeline stage as a crew card with a cue light and plain words. */
import { type CrewState, deriveStandby } from "../../components/CrewCard/crew-card";
import { type BuildState, STAGE_ORDER, type StageStatus, type UiStageId } from "../build-state";
import { RUNNING_LINE } from "../stage-progress";
import { viewAt } from "./view";

export interface CrewView {
  id: UiStageId;
  state: CrewState;
  /** Engine status of the row, for tests and e2e (`data-status`). */
  status: string;
  engineStatus: StageStatus;
  standby: boolean;
  /** Determinate when the stage reports done/total; `{}` is the indeterminate line; null hides it. */
  progress: { done?: number; total?: number; unit?: string } | null;
}

/** What each waiting role will do, in plain words. */
const WAITING_LINE: Record<UiStageId, string> = {
  director: "Reads your idea and asks a few questions",
  lorekeeper: "Chooses the passages the game rests on",
  designer: "Lays out the rooms, the cast and the clues",
  writer: "Starts when the cast is placed",
  builder: "Assembles the playable game",
  checks: "Plays it through, checks it against the book",
};

const UNIT: Partial<Record<UiStageId, string>> = { builder: "pieces", checks: "checks" };

const STATE: Record<StageStatus, CrewState> = {
  waiting: "waiting",
  running: "working",
  repairing: "repairing",
  done: "done",
  failed: "failed",
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function doneLine(id: UiStageId, build: BuildState): string | null {
  const { live } = build;
  switch (id) {
    case "director":
      return live.title ?? build.stages.director.summary;
    case "lorekeeper": {
      if (live.facts.length === 0) return build.stages.lorekeeper.summary;
      const chapters = new Set(live.facts.flatMap((f) => (f.source ? [f.source.chapter] : [])));
      return `Chose ${plural(live.facts.length, "passage")} from ${plural(chapters.size, "chapter")}`;
    }
    case "builder": {
      const { tied, loose } = viewAt(live).counters;
      return tied + loose > 0
        ? `Placed ${plural(tied + loose, "thing")} on the board`
        : build.stages.builder.summary;
    }
    case "checks": {
      if (live.checks.length === 0) return build.canonPassed ? "True to the book" : null;
      const passed = live.checks.filter((c) => c.ok).length;
      const notes = live.issues.filter((i) => i.resolvedSeq === null).length;
      const line = `${passed} of ${plural(live.checks.length, "check")} passed`;
      return notes > 0 ? `${line}, ${plural(notes, "note")}` : line;
    }
    default:
      return build.stages[id].summary;
  }
}

export function crewViews(build: BuildState): CrewView[] {
  const states = STAGE_ORDER.map((id) => STATE[build.stages[id].status]);
  const standby = deriveStandby(states);
  return STAGE_ORDER.map((id, i) => {
    const state = states[i] as CrewState;
    const live = build.live.stages[id];
    let status: string;
    let progress: CrewView["progress"] = null;
    switch (state) {
      case "waiting":
        status = WAITING_LINE[id];
        break;
      case "working":
      case "repairing":
        status = live.message ?? RUNNING_LINE[id] ?? "";
        progress =
          live.total !== undefined && live.done !== undefined
            ? { done: live.done, total: live.total, unit: UNIT[id] }
            : {};
        break;
      case "done":
        status = doneLine(id, build) ?? live.message ?? "Done";
        break;
      case "failed":
        status = live.message ?? "Stopped here";
        break;
    }
    return {
      id,
      state,
      status,
      engineStatus: build.stages[id].status,
      standby: standby[i] ?? false,
      progress,
    };
  });
}
