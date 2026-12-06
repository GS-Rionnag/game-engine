/**
 * The Live Build view model (DESIGN.md 6 "Live build", 7). A pure fold of the engine event stream: no DOM, no
 * timers, so it can be driven by a live build, a replayed build-log.jsonl, a story or a test alike. Every entry
 * records the `seq` of the event that produced it, so presentation can trail the state (see view.ts `viewAt`).
 */
import { DesignerOutput, type EngineEvent, type Provenance, type StageId } from "@ce/contracts";

export type UiStageId = "director" | "lorekeeper" | "designer" | "writer" | "builder" | "checks";

/** tester + canon share the Checks card; the artist works under the Builder. */
export function uiStage(stage: StageId): UiStageId {
  switch (stage) {
    case "tester":
    case "canon":
      return "checks";
    case "artist":
      return "builder";
    default:
      return stage;
  }
}

export type ElementKind = "room" | "cast" | "object" | "clue" | "dialogue";
export type Side = "north" | "south" | "east" | "west";
export interface Tile {
  x: number;
  y: number;
}
interface Exit {
  to: string;
  side: Side;
  /** The door tile inside this room, once the Builder has placed it. */
  at?: Tile;
}

export interface BoardElement {
  /** `kind:id`: a cast member and their dialogue share an id, so the kind is part of the key. */
  key: string;
  kind: ElementKind;
  id: string;
  name?: string;
  /** Clues only: what the player learns (the Designer's words), for naming the clue in plain status lines. */
  text?: string;
  placeId?: string;
  tile?: Tile;
  /** Rooms only, in tiles. */
  size?: { w: number; h: number };
  exits?: Exit[];
  /** Only the player is called out; the culprit is never recorded (the board must not give it away). */
  role?: "player";
  /** Clues sit on the object or character they are found at; dialogue sits on its speaker. */
  hostKey?: string;
  provenance: Provenance | null;
  /** Seq of the Designer's plan that drafted it (pencil), or null. */
  draftSeq: number | null;
  /** Seq of the `blueprint.patched` that placed it (ink), or null. */
  placedSeq: number | null;
  removedSeq: number | null;
  /** Creation order, for stable rendering. */
  order: number;
}

export interface SelectedFact {
  factId: string;
  /** 1-based, in selection order; the quote's numeral and the thread's knot carry it. */
  footnote: number;
  seq: number;
  why?: string;
  source?: { chapter: number; start: number; end: number };
}

/** Something a stage thought about (`stage.progress.focus`), first time seen. */
export interface FocusNote {
  stage: UiStageId;
  kind: string;
  factId: string;
  seq: number;
}

export interface Focus {
  stage: UiStageId;
  kind: string;
  elementKey?: string;
  factIds: string[];
  seq: number;
}

export interface IssueEntry {
  id: string;
  severity: "error" | "warning";
  message: string;
  factIds: string[];
  elementKey?: string;
  seq: number;
  resolvedSeq: number | null;
}

export interface CheckEntry {
  check?: string;
  ok: boolean;
  details: string;
  seq: number;
}

interface StageLive {
  /** Latest plain-words status (`stage.progress.message`). */
  message: string | null;
  done?: number;
  total?: number;
}

export interface LiveModel {
  title: string | null;
  facts: SelectedFact[];
  elements: Record<string, BoardElement>;
  notes: FocusNote[];
  focus: Focus | null;
  /** Recent focus changes (null = cleared), so presentation can follow the hand step by step. */
  focusTrail: { seq: number; focus: Focus | null }[];
  stages: Record<UiStageId, StageLive>;
  issues: IssueEntry[];
  checks: CheckEntry[];
  /**
   * Seqs of the events that are a paced visual step, ascending (DESIGN.md 4.2 presentation queue): picks, each
   * piece of the Designer's plan (fractional steps just before its event, see `draftFromDesigner`) and each board
   * piece. Verdicts (checks, canon issues) and dialogue ride along with the cursor, so a stage's burst of pieces is
   * paced rather than flushed by the verdicts that follow it.
   */
  steps: number[];
  lastSeq: number;
}

const freshStage = (): StageLive => ({ message: null });

export const initialLiveModel: LiveModel = {
  title: null,
  facts: [],
  elements: {},
  notes: [],
  focus: null,
  focusTrail: [],
  stages: {
    director: freshStage(),
    lorekeeper: freshStage(),
    designer: freshStage(),
    writer: freshStage(),
    builder: freshStage(),
    checks: freshStage(),
  },
  issues: [],
  checks: [],
  steps: [],
  lastSeq: -1,
};

export const elementKey = (kind: ElementKind, id: string) => `${kind}:${id}`;

/** Focus kinds name places "place"; on the board they are rooms. */
function focusElementKind(kind: string): ElementKind | null {
  if (kind === "place") return "room";
  return kind === "cast" || kind === "object" || kind === "clue" || kind === "dialogue"
    ? kind
    : null;
}

/** The side of a room a door tile sits on. */
function sideOf(at: Tile, size: { w: number; h: number }): Side {
  if (at.x <= 0) return "west";
  if (at.x >= size.w - 1) return "east";
  if (at.y <= 0) return "north";
  return "south";
}

const record = (v: unknown): Record<string, unknown> | null =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const tileOf = (v: unknown): Tile | undefined => {
  const r = record(v);
  return r && typeof r.x === "number" && typeof r.y === "number" ? { x: r.x, y: r.y } : undefined;
};

function upsert(
  model: LiveModel,
  key: string,
  patch: Partial<BoardElement> & Pick<BoardElement, "kind" | "id">,
): Record<string, BoardElement> {
  const prev = model.elements[key];
  const base: BoardElement = prev ?? {
    key,
    kind: patch.kind,
    id: patch.id,
    provenance: null,
    draftSeq: null,
    placedSeq: null,
    removedSeq: null,
    order: Object.keys(model.elements).length,
  };
  const next: BoardElement = { ...base };
  for (const [k, v] of Object.entries(patch)) if (v !== undefined) (next as never)[k] = v as never;
  return { ...model.elements, [key]: next };
}

const withStep = (steps: number[], seq: number) =>
  steps.length > 0 && (steps.at(-1) as number) >= seq
    ? [...steps, seq].sort((a, b) => a - b)
    : [...steps, seq];

/**
 * The Designer's plan, drafted in pencil on the board until the Builder inks each piece. The plan arrives in one
 * event, but it is drawn one piece at a time (rooms, objects, cast, clues), each with its pencil threads: every
 * piece gets its own step between the previous event and this one (`seq - 1 < step <= seq`), so presentation can
 * pace them like the Builder's patches while the model still holds the whole plan at `seq`.
 */
function draftFromDesigner(model: LiveModel, output: unknown, seq: number): LiveModel {
  const parsed = DesignerOutput.safeParse(output);
  if (!parsed.success) return model;
  const plan = parsed.data;
  const count =
    plan.rooms.length + plan.objects.length + plan.cast.length + plan.mystery.clues.length;
  let m = model;
  let steps = model.steps;
  let i = 0;
  const put = (key: string, patch: Partial<BoardElement> & Pick<BoardElement, "kind" | "id">) => {
    i++;
    const step = i === count ? seq : seq - 1 + i / count;
    steps = withStep(steps, step);
    m = { ...m, elements: upsert(m, key, { ...patch, draftSeq: step }) };
  };
  for (const r of plan.rooms)
    put(elementKey("room", r.placeId), {
      kind: "room",
      id: r.placeId,
      placeId: r.placeId,
      size: { w: r.width, h: r.height },
      exits: r.exits.map((e) => ({ to: e.toPlaceId, side: e.side })),
      provenance: r.provenance,
    });
  for (const o of plan.objects)
    put(elementKey("object", o.objectId), {
      kind: "object",
      id: o.objectId,
      placeId: o.placeId,
      tile: { x: o.x, y: o.y },
      provenance: o.provenance,
    });
  for (const c of plan.cast)
    put(elementKey("cast", c.characterId), {
      kind: "cast",
      id: c.characterId,
      placeId: c.placeId,
      tile: { x: c.x, y: c.y },
      role: c.role === "player" ? "player" : undefined,
      provenance: c.provenance,
    });
  for (const clue of plan.mystery.clues) {
    const at = clue.foundAt as { objectId?: string; characterId?: string };
    put(elementKey("clue", clue.id), {
      kind: "clue",
      id: clue.id,
      text: clue.text,
      hostKey: at.objectId
        ? elementKey("object", at.objectId)
        : at.characterId
          ? elementKey("cast", at.characterId)
          : undefined,
      provenance: clue.provenance,
    });
  }
  return { ...m, steps: count === 0 ? withStep(steps, seq) : steps };
}

/** One `blueprint.patched`: the piece is inked (or removed). Fields come from `element` and the patched `value`. */
function applyPatch(model: LiveModel, event: Extract<EngineEvent, { type: "blueprint.patched" }>) {
  const el = event.element;
  if (!el) return model;
  const key = elementKey(el.kind, el.id);
  if (event.op === "remove")
    return {
      ...model,
      elements: upsert(model, key, { kind: el.kind, id: el.id, removedSeq: event.seq }),
      steps: el.kind === "dialogue" ? model.steps : withStep(model.steps, event.seq),
    };
  const value = record(event.value) ?? {};
  const patch: Partial<BoardElement> & Pick<BoardElement, "kind" | "id"> = {
    kind: el.kind,
    id: el.id,
    name: str(value.name),
    placeId: el.placeId ?? str(value.placeId),
    tile: el.tile ?? tileOf(value.tile),
    provenance: event.provenance ?? null,
    placedSeq: model.elements[key]?.placedSeq ?? event.seq,
    removedSeq: null,
  };
  if (el.kind === "room" && typeof value.width === "number" && typeof value.height === "number") {
    const size = { w: value.width, h: value.height };
    patch.size = size;
    if (Array.isArray(value.exits))
      patch.exits = value.exits.flatMap((x) => {
        const r = record(x);
        const at = tileOf(r?.at);
        const to = str(r?.to);
        return to && at ? [{ to, side: sideOf(at, size), at }] : [];
      });
  }
  if (el.kind === "cast" && value.role === "player") patch.role = "player";
  if (el.kind === "clue") {
    const at = record(value.foundAt);
    patch.text = str(value.text);
    const objectId = str(at?.objectId);
    const characterId = str(at?.characterId);
    patch.hostKey = objectId
      ? elementKey("object", objectId)
      : characterId
        ? elementKey("cast", characterId)
        : undefined;
  }
  if (el.kind === "dialogue") patch.hostKey = elementKey("cast", el.id);
  return {
    ...model,
    elements: upsert(model, key, patch),
    // Dialogue rides along with its speaker; it is not a separate visual step.
    steps: el.kind === "dialogue" ? model.steps : withStep(model.steps, event.seq),
  };
}

const TRAIL_MAX = 64;
const trail = (m: LiveModel, focus: Focus | null, seq: number) =>
  [...m.focusTrail, { seq, focus }].slice(-TRAIL_MAX);

const NOTE_STAGES: ReadonlySet<UiStageId> = new Set(["lorekeeper", "designer"]);

function applyProgress(model: LiveModel, event: Extract<EngineEvent, { type: "stage.progress" }>) {
  const stage = uiStage(event.stage);
  const prev = model.stages[stage];
  const stages = {
    ...model.stages,
    [stage]: {
      message: event.message || prev.message,
      done: event.done ?? prev.done,
      total: event.total ?? prev.total,
    },
  };
  if (!event.focus) return { ...model, stages };
  const factIds = event.focus.factIds ?? [];
  const kind = focusElementKind(event.focus.kind);
  const targetId = event.focus.elementId ?? factIds[0];
  const focus: Focus = {
    stage,
    kind: event.focus.kind,
    elementKey: kind && targetId ? elementKey(kind, targetId) : undefined,
    factIds,
    seq: event.seq,
  };
  let notes = model.notes;
  if (NOTE_STAGES.has(stage))
    for (const factId of factIds)
      if (!notes.some((n) => n.stage === stage && n.factId === factId))
        notes = [...notes, { stage, kind: event.focus.kind, factId, seq: event.seq }];
  return { ...model, stages, focus, notes, focusTrail: trail(model, focus, event.seq) };
}

/** Pure reducer: folds one engine event into the live model. */
export function applyLiveEvent(model: LiveModel, event: EngineEvent): LiveModel {
  const m = { ...model, lastSeq: Math.max(model.lastSeq, event.seq) };
  switch (event.type) {
    case "stage.started": {
      const stage = uiStage(event.stage);
      // A new stage clears the focus; tester and canon share a card, so keep the first one's counts.
      const keep = stage === "checks" && m.stages.checks.message !== null;
      return {
        ...m,
        focus: null,
        focusTrail: trail(m, null, event.seq),
        stages: { ...m.stages, [stage]: keep ? m.stages[stage] : freshStage() },
      };
    }
    case "stage.progress":
      return applyProgress(m, event);
    case "stage.completed": {
      const out = record(event.output);
      if (event.stage === "director" && typeof out?.title === "string")
        return { ...m, title: out.title };
      if (event.stage === "designer") return draftFromDesigner(m, event.output, event.seq);
      return m.focus?.stage === uiStage(event.stage)
        ? { ...m, focus: null, focusTrail: trail(m, null, event.seq) }
        : m;
    }
    case "fact.selected": {
      if (m.facts.some((f) => f.factId === event.factId)) return m;
      const fact: SelectedFact = {
        factId: event.factId,
        footnote: m.facts.length + 1,
        seq: event.seq,
        why: event.why,
        source: event.source,
      };
      return { ...m, facts: [...m.facts, fact], steps: withStep(m.steps, event.seq) };
    }
    case "blueprint.patched":
      return applyPatch(m, event);
    case "canon.issue": {
      if (m.issues.some((i) => i.id === event.issueId)) return m;
      const target = event.elementId
        ? Object.values(m.elements).find(
            (e) => e.id === event.elementId && e.kind !== "dialogue" && e.kind !== "clue",
          )
        : undefined;
      const issue: IssueEntry = {
        id: event.issueId,
        severity: event.severity,
        message: event.message,
        factIds: event.factIds,
        elementKey: target?.key,
        seq: event.seq,
        resolvedSeq: null,
      };
      return { ...m, issues: [...m.issues, issue] };
    }
    case "canon.resolved":
      return {
        ...m,
        issues: m.issues.map((i) =>
          i.id === event.issueId && i.resolvedSeq === null ? { ...i, resolvedSeq: event.seq } : i,
        ),
      };
    case "test.result":
      return {
        ...m,
        checks: [
          ...m.checks,
          { check: event.check, ok: event.ok, details: event.details, seq: event.seq },
        ],
      };
    default:
      return m;
  }
}
