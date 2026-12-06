/** The crew rail (DESIGN.md 1.2, 5): each pipeline stage as a crew card with a cue light and plain words. */
import { type CrewState, deriveStandby } from "../../components/CrewCard/crew-card";
import { isSlugId } from "../../screens/LiveBuild/world-source";
import {
  type BuildState,
  factLabel,
  STAGE_ORDER,
  type StageStatus,
  type UiStageId,
} from "../build-state";
import { RUNNING_LINE } from "../stage-progress";
import type { LiveModel } from "./model";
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
      // A dataset run picks entries (slugs), which have no sources or chapters.
      if (live.facts.every((f) => isSlugId(f.factId)))
        return `Chose ${plural(live.facts.length, "entry", "entries")}`;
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

/** Looks up a world name (character, place, object) by id; the app passes the world pack's names. */
export type NameLookup = (id: string) => string | undefined;

const ID = /\b(?:char|place|obj|clue|event|rule|fact)\.[a-z0-9]+(?:-[a-z0-9]+)*/g;
const CLUE_WORDS_MAX = 34;

/** A clue named by its own words: the first sentence, cut at a word to fit a status line. */
function clueWords(text: string): string {
  const first = (text.split(/(?<=[.!?])\s/)[0] ?? text).trim().replace(/[.!?]+$/, "");
  if (first.length <= CLUE_WORDS_MAX) return first;
  const cut = first.slice(0, CLUE_WORDS_MAX + 1);
  const at = cut.lastIndexOf(" ");
  return `${cut.slice(0, at > 12 ? at : CLUE_WORDS_MAX).replace(/[\s,;:]+$/, "")}…`;
}

/**
 * Status words carry ids from the engine ("Planting a clue: clue.slate-absence"). Show people what they are: the
 * piece's name from the plan or the world, a clue by its own words, else a plain label ("a clue" for an unknown one).
 */
function humanizeStatus(message: string, live: LiveModel, nameOf?: NameLookup): string {
  const byId = new Map<string, LiveModel["elements"][string]>();
  for (const e of Object.values(live.elements)) byId.set(e.id, e);
  return message
    .replace(ID, (id) => {
      const el = byId.get(id);
      if (id.startsWith("clue.")) return el?.text ? clueWords(el.text) : "a clue";
      return el?.name ?? nameOf?.(id) ?? factLabel(id);
    })
    .replace(/\ba clue: a clue\b/, "a clue");
}

export function crewViews(build: BuildState, nameOf?: NameLookup): CrewView[] {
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
        status = humanizeStatus(live.message ?? RUNNING_LINE[id] ?? "", build.live, nameOf);
        progress =
          live.total !== undefined && live.done !== undefined
            ? { done: live.done, total: live.total, unit: UNIT[id] }
            : {};
        break;
      case "done":
        status = doneLine(id, build) ?? live.message ?? "Done";
        break;
      case "failed":
        status = humanizeStatus(live.message ?? "Stopped here", build.live, nameOf);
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
