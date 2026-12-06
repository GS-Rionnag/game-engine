/**
 * What the Live Build screen shows at a presentation cursor (DESIGN.md 4.2): the reducer state is always current,
 * presentation trails it step by step. `viewAt(model, cursor)` reveals only what events up to `cursor` produced.
 */
import type { Provenance } from "@ce/contracts";
import type {
  BoardElement,
  CheckEntry,
  Focus,
  FocusNote,
  IssueEntry,
  LiveModel,
  SelectedFact,
} from "./model";

type QuoteState = "untied" | "tied" | "issue";

export interface FactView extends SelectedFact {
  state: QuoteState;
  /** Keys of the placed elements that rest on this fact. */
  usedBy: string[];
  /** Keys of the pencilled (drafted, not yet inked) elements that rest on it. */
  pencilledBy: string[];
  /** The open canon issue's words, when the fact is at issue. */
  issue?: string;
}

export interface ElementView extends BoardElement {
  phase: "draft" | "placed";
  /** Facts this element rests on (canon facts, or what an invented element builds on). */
  restsOn: string[];
  /** Invented elements are tied with a dashed thread. */
  invented: boolean;
  issue: IssueEntry | null;
  /** Had an issue and every one of them is resolved. */
  resolved: boolean;
}

/**
 * One red thread, from a quote span to a board element (the overlay draws these; DESIGN.md 4.1, 6).
 * Quote side: `[data-quote-span="<factId>"]`; board side: `[data-board-anchor="<elementKey>"]`.
 */
export interface ThreadSpec {
  id: string;
  elementKey: string;
  factId: string;
  footnote: number;
  dashed: boolean;
  issue: boolean;
  /** Seq of the step that drew it (draw order): the draft or sketch for a pencil thread, else the patch. */
  seq: number;
  /**
   * Drawn in pencil: the Designer's plan (or its sketch) rests on the fact, the Builder has not inked the piece yet.
   * When it does, the same thread is inked over (same id).
   */
  pencil: boolean;
  /** Ends at the Designer's sketch of the element (the board's sketch tray), not at a piece on the plan. */
  sketch: boolean;
}

export interface LiveView {
  cursor: number;
  facts: FactView[];
  elements: ElementView[];
  threads: ThreadSpec[];
  counters: { tied: number; loose: number };
  /** Open issues, oldest first. */
  issues: IssueEntry[];
  checks: CheckEntry[];
  focus: Focus | null;
  /** Lorekeeper is considering these (not picked yet). */
  considered: FocusNote[];
  /** Designer sketches, shown until its plan lands on the board. */
  sketches: FocusNote[];
}

/** Board pieces counted by the tally; dialogue is words, not a placed thing. */
const PIECES = new Set(["room", "cast", "object", "clue"]);

function restsOn(p: Provenance | null): string[] {
  if (!p) return [];
  return p.kind === "canon" ? p.facts : p.buildsOn;
}

function phaseAt(e: BoardElement, cursor: number): ElementView["phase"] | null {
  if (e.removedSeq !== null && e.removedSeq <= cursor) return null;
  if (e.placedSeq !== null && e.placedSeq <= cursor) return "placed";
  if (e.draftSeq !== null && e.draftSeq <= cursor) return "draft";
  return null;
}

/** The focus as presented: the last change at or before the cursor. */
function focusAt(model: LiveModel, cursor: number): Focus | null {
  for (let i = model.focusTrail.length - 1; i >= 0; i--) {
    const t = model.focusTrail[i];
    if (t && t.seq <= cursor) return t.focus;
  }
  return null;
}

export function viewAt(model: LiveModel, cursor = Number.POSITIVE_INFINITY): LiveView {
  const facts = model.facts.filter((f) => f.seq <= cursor);
  const footnoteOf = new Map(facts.map((f) => [f.factId, f.footnote]));
  const seen = model.issues.filter((i) => i.seq <= cursor);
  const open = seen.filter((i) => i.resolvedSeq === null || i.resolvedSeq > cursor);

  const elements: ElementView[] = [];
  for (const e of Object.values(model.elements).sort((a, b) => a.order - b.order)) {
    const phase = phaseAt(e, cursor);
    if (!phase) continue;
    const mine = seen.filter((i) => i.elementKey === e.key);
    const issue = open.find((i) => i.elementKey === e.key) ?? null;
    elements.push({
      ...e,
      phase,
      restsOn: restsOn(e.provenance),
      invented: e.provenance?.kind === "invented",
      issue,
      resolved: mine.length > 0 && issue === null,
    });
  }

  const threads: ThreadSpec[] = [];
  let tied = 0;
  let loose = 0;
  const shownKeys = new Set(elements.map((e) => e.key));
  // Before its plan lands, the Designer's sketch of a place, person or thing is tied in pencil to its quote.
  const notes = model.notes.filter((n) => n.seq <= cursor);
  for (const n of notes) {
    if (n.stage !== "designer") continue;
    const kind = n.kind === "place" ? "room" : n.kind;
    if (kind !== "room" && kind !== "cast" && kind !== "object") continue;
    const key = `${kind}:${n.factId}`;
    const footnote = footnoteOf.get(n.factId);
    if (shownKeys.has(key) || footnote === undefined) continue;
    threads.push({
      id: `${key}~${n.factId}`,
      elementKey: key,
      factId: n.factId,
      footnote,
      dashed: false,
      issue: false,
      seq: n.seq,
      pencil: true,
      sketch: true,
    });
  }
  for (const e of elements) {
    const pencil = e.phase === "draft";
    if (!pencil && PIECES.has(e.kind)) {
      if (e.restsOn.length > 0) tied++;
      else loose++;
    }
    for (const factId of e.restsOn) {
      const footnote = footnoteOf.get(factId);
      if (footnote === undefined) continue;
      threads.push({
        id: `${e.key}~${factId}`,
        elementKey: e.key,
        factId,
        footnote,
        dashed: !pencil && e.invented,
        issue: !pencil && e.issue !== null,
        seq: (pencil ? e.draftSeq : e.placedSeq) ?? 0,
        pencil,
        sketch: false,
      });
    }
  }

  const factViews: FactView[] = facts.map((f) => {
    const mine = threads.filter((t) => t.factId === f.factId);
    const usedBy = mine.filter((t) => !t.pencil).map((t) => t.elementKey);
    const pencilledBy = mine.filter((t) => t.pencil && !t.sketch).map((t) => t.elementKey);
    const issue = open.find((i) => i.factIds.includes(f.factId));
    const state: QuoteState = issue ? "issue" : usedBy.length > 0 ? "tied" : "untied";
    return { ...f, usedBy, pencilledBy, state, issue: issue?.message };
  });

  const picked = new Set(facts.map((f) => f.factId));
  return {
    cursor,
    facts: factViews,
    elements,
    threads,
    counters: { tied, loose },
    issues: open,
    checks: model.checks.filter((c) => c.seq <= cursor),
    focus: focusAt(model, cursor),
    considered: notes.filter((n) => n.stage === "lorekeeper" && !picked.has(n.factId)),
    sketches: elements.length > 0 ? [] : notes.filter((n) => n.stage === "designer"),
  };
}

/**
 * What the book pane draws, as a string: it only re-renders when this changes (a burst queuing behind the
 * presentation cursor changes the model on every event, but not what is shown).
 */
export function bookSignature(view: LiveView): string {
  const shown = new Set(view.facts.map((f) => f.factId));
  return [
    view.facts
      .map((f) => `${f.factId}:${f.state}:${f.usedBy.join(",")}:${f.issue ?? ""}`)
      .join("|"),
    view.focus?.factIds.filter((id) => shown.has(id)).join(",") ?? "",
    view.considered.map((n) => n.factId).join(","),
  ].join("#");
}

/** What the board pane draws, as a string (see `bookSignature`). */
export function boardSignature(view: LiveView): string {
  const keys = new Set(view.elements.map((e) => e.key));
  const focus = view.focus?.elementKey && keys.has(view.focus.elementKey) ? view.focus : null;
  return [
    view.elements.map((e) => `${e.key}:${e.phase}:${e.issue?.id ?? ""}:${e.resolved}`).join("|"),
    focus ? `${focus.stage}:${focus.elementKey}:${focus.seq}` : "",
    view.checks.map((c) => `${c.seq}:${c.ok}`).join(","),
    view.issues.map((i) => i.id).join(","),
    `${view.counters.tied}/${view.counters.loose}`,
    view.sketches.map((n) => n.factId).join(","),
  ].join("#");
}
