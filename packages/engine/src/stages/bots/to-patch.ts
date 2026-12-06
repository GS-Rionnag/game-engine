/**
 * Patch mappers (WO11.B4-3): turn one Burrow bot's validated structured output into a workbench `Patch` on the order's
 * write slot, or say why it is not one. Pure: no I/O, inputs are never mutated.
 *
 * Error boundary: a mistake by the CALLER (engine/executor: wrong bot type, an order with no slot, an unknown variant, a
 * slot of the wrong kind) throws (`NotASlotWriterError`, `ToPatchCallerError`), because retrying the model cannot fix it.
 * `{ kind: "invalid" }` is only for problems in the MODEL's output (fails its schema, repeats an id, `playerCharacter`
 * not a player-role cast member of this output), which a retry with the reason can fix.
 *
 * Mapping rules (the field names are the slot fields in `MERGE_RULES`; a field with no rule would make `applyPatch`
 * reject the patch, and `to-patch.test.ts` walks every schema shape to catch that):
 * - list fields become `append` ops. Their items carry the `id` the workbench dedupes by, taken from the schema (cast,
 *   clues, red herrings, art requests, rooms, dialogue nodes, lore cards): no id is derived. An id repeated inside ONE
 *   output is `invalid` (the model can fix it on retry) rather than silently dropped by the workbench.
 * - scalar and object fields become `set` ops.
 * - `noop` / `decline` (read before anything else, so a bare `{ noop }` works) end the run without a patch. When both
 *   are set, decline wins. An Inspector that declines or has nothing to say has therefore never passed (B4-9).
 * - `claims` of every claim-bearing item are collected into `patch.claims`, identical claims once.
 *
 * Per schema:
 * - PlannerCase (`case`): `title`, `logline`, `playerCharacter`, `culprit`, `motive`, `means`, `opportunity`,
 *   `whoIsWhere` set; `cast`, `clues`, `redHerrings` and the art requests `art` (only when non-empty) appended.
 *   `playerCharacter` must be a cast member of this output with role `player`
 *   (only this output's cast is checked: toPatch is pure. After a re-plan `applyPatch` skips an appended cast id that
 *   already exists, so the merged cast can keep an older role; `validateCase` checks the merged case).
 * - PlannerBoard (`board`): `rooms` appended, `layout` set.
 * - ScribeDialogue (`dialogue/<slug>`): `nodes` appended, `voice` set.
 * - InspectorReport (`report`): `verdict`, `summary` set; `rulings` set as `issues`; `suspicions` set (an empty list when
 *   the Inspector had none, so a re-run replaces the old ones).
 * - ArtistArt (`art/<id>`): `style`, `palette`, `prompt`, `asset` set. TunerTuning (`tuning`): `difficulty`, `hints`,
 *   `params` set.
 * - Archivist: its output is the `LoreCard[]` code builds from the dataset (not `ArchivistSelect`), appended to
 *   `lore.cards`; no cards is a noop.
 * - Tinker (repair ops, applied by code in B4-6) and Critic (critic protocol) write no slot: `NotASlotWriterError`.
 */
import type { BotType, CanonClaim } from "@ce/contracts";
import { z } from "zod";
import { slotKind } from "../../burrow/constants";
import type { FieldOp, OrderRecord, Patch, SlotKind } from "../../burrow/types";
import { type BotEntry, entryOf, loadCatalogue, resolveRun } from "./catalogue";
import {
  ArtistArt,
  InspectorReport,
  LoreCard,
  PlannerBoard,
  PlannerCase,
  ScribeDialogue,
  TunerTuning,
} from "./schemas";

/**
 * What `toPatch` made of one output. `invalid` means the MODEL's output cannot be applied as given (it fails its schema,
 * repeats an id, names a player character that is not a player in this output's cast): the executor retries with `reason`.
 * @public
 */
export type ToPatchResult =
  | { kind: "patch"; patch: Patch }
  | { kind: "noop"; reason: string }
  | { kind: "declined"; reason: string }
  | { kind: "invalid"; reason: string };

/** `toPatch` was asked about a bot type whose output is not a slot patch (tinker, critic). A caller bug, so it throws. @public */
export class NotASlotWriterError extends Error {
  constructor(readonly botType: BotType) {
    super(
      `${botType} is not a slot writer: ${
        botType === "tinker"
          ? "its repair ops are applied by code (B4-6)"
          : botType === "critic"
            ? "its output feeds the critic protocol"
            : "it writes no slot"
      }`,
    );
    this.name = "NotASlotWriterError";
  }
}

/**
 * `toPatch` was called with an order or variant that does not fit the run: the order writes no slot, the variant is not
 * in the catalogue, or the slot is of another kind than the schema's. The model cannot fix any of these, so the executor
 * must not retry it: it is thrown, never returned as `invalid`. @public
 */
export class ToPatchCallerError extends Error {
  constructor(
    readonly problem: "no-slot" | "unknown-variant" | "unknown-role" | "wrong-slot-kind",
    message: string,
  ) {
    super(message);
    this.name = "ToPatchCallerError";
  }
}

const catalogue = loadCatalogue();

const set = (field: string, value: unknown): FieldOp => ({ op: "set", field, value });
const append = (field: string, items: { id: string }[]): FieldOp => ({
  op: "append",
  field,
  items,
});

/** What a mapper returns: ops and claims, or a reason the output is unusable, or a noop. */
type Mapped = { ops: FieldOp[]; claims: CanonClaim[] } | { invalid: string } | { noop: string };

interface Mapping {
  /** The slot kind the schema's output belongs in. */
  kind: SlotKind;
  run(raw: unknown): Mapped;
}

function issues(error: z.ZodError): string {
  return error.issues
    .slice(0, 5)
    .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
    .join("; ");
}

/** A mapping that parses with `schema` (zod is the source of truth for every bound), then maps. */
function mapping<S extends z.ZodType>(
  kind: SlotKind,
  schema: S,
  map: (out: z.infer<S>) => Mapped,
): Mapping {
  return {
    kind,
    run(raw) {
      const parsed = schema.safeParse(raw);
      return parsed.success ? map(parsed.data) : { invalid: issues(parsed.error) };
    },
  };
}

const claimsOf = (...lists: { claims: CanonClaim[] }[][]): CanonClaim[] =>
  lists.flatMap((l) => l.flatMap((item) => item.claims));

const MAPPINGS: Record<string, Mapping> = {
  PlannerCase: mapping("case", PlannerCase, (o) => {
    const player = o.cast.find((c) => c.id === o.playerCharacter);
    if (player === undefined) {
      return { invalid: `playerCharacter ${o.playerCharacter} is not a member of cast` };
    }
    if (player.role !== "player") {
      return {
        invalid: `playerCharacter ${o.playerCharacter} has role ${player.role} in cast; it must have role player`,
      };
    }
    return {
      ops: [
        set("title", o.title),
        set("logline", o.logline),
        set("playerCharacter", o.playerCharacter),
        append("cast", o.cast),
        set("culprit", o.culprit),
        set("motive", o.motive),
        set("means", o.means),
        set("opportunity", o.opportunity),
        append("clues", o.clues),
        append("redHerrings", o.redHerrings),
        set("whoIsWhere", o.whoIsWhere),
        ...(o.art !== undefined && o.art.length > 0 ? [append("art", o.art)] : []),
      ],
      claims: claimsOf(o.cast, o.clues, o.redHerrings),
    };
  }),
  PlannerBoard: mapping("board", PlannerBoard, (o) => ({
    ops: [append("rooms", o.rooms), set("layout", o.layout)],
    claims: [],
  })),
  ScribeDialogue: mapping("dialogue", ScribeDialogue, (o) => ({
    ops: [append("nodes", o.nodes), set("voice", o.voice)],
    claims: claimsOf(o.nodes),
  })),
  InspectorReport: mapping("report", InspectorReport, (o) => ({
    ops: [
      set("verdict", o.verdict),
      set("summary", o.summary),
      set("issues", o.rulings),
      set("suspicions", o.suspicions ?? []),
    ],
    claims: [],
  })),
  ArtistArt: mapping("art", ArtistArt, (o) => ({
    ops: [
      set("style", o.style),
      set("palette", o.palette),
      set("prompt", o.prompt),
      set("asset", o.asset),
    ],
    claims: [],
  })),
  TunerTuning: mapping("tuning", TunerTuning, (o) => ({
    ops: [set("difficulty", o.difficulty), set("hints", o.hints), set("params", o.params)],
    claims: [],
  })),
  LoreCards: mapping("lore", z.array(LoreCard), (cards) =>
    cards.length === 0
      ? { noop: "no lore cards to add" }
      : { ops: [append("cards", cards)], claims: [] },
  ),
};

/** The id appended twice in one op list, as `field: id`, if any. */
function repeatedId(ops: FieldOp[]): string | undefined {
  for (const op of ops) {
    if (op.op !== "append") continue;
    const seen = new Set<string>();
    for (const item of op.items) {
      if (seen.has(item.id)) return `${op.field}: ${item.id}`;
      seen.add(item.id);
    }
  }
  return undefined;
}

function dedupe(claims: CanonClaim[]): CanonClaim[] {
  const seen = new Set<string>();
  const out: CanonClaim[] = [];
  for (const c of claims) {
    const key = JSON.stringify([c.subject, c.relation, c.object, c.lineId ?? null]);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(c);
  }
  return out;
}

/** The text of a string `field` of `output`, when `output` is an object that has one. */
function reasonField(output: unknown, field: "noop" | "decline"): string | undefined {
  if (output === null || typeof output !== "object" || Array.isArray(output)) return undefined;
  const v = (output as Record<string, unknown>)[field];
  return typeof v === "string" ? v : undefined;
}

/**
 * Maps one validated bot output onto a patch for `order`'s write slot. `variant` is the catalogue variant the run used
 * (planner `case`/`board`; none for the other writers) and picks the schema the output belongs to. Throws
 * `NotASlotWriterError` for `tinker`, `critic` and `director`, and `ToPatchCallerError` for an order or variant that
 * does not fit the run. Everything wrong with the model's output comes back as a result: see `ToPatchResult`.
 * @public
 */
export function toPatch(
  type: BotType,
  variant: string | undefined,
  output: unknown,
  order: OrderRecord,
): ToPatchResult {
  if (type === "tinker" || type === "critic" || type === "director") {
    throw new NotASlotWriterError(type);
  }

  const decline = reasonField(output, "decline");
  if (decline !== undefined) return { kind: "declined", reason: decline || "declined" };
  const noop = reasonField(output, "noop");
  if (noop !== undefined) return { kind: "noop", reason: noop || "nothing to change" };

  if (order.slot === null) {
    throw new ToPatchCallerError("no-slot", `order ${order.id} writes no slot`);
  }

  let schemaName: string;
  if (type === "archivist") schemaName = "LoreCards";
  else {
    let entry: BotEntry;
    try {
      entry = entryOf(catalogue, type);
    } catch (e) {
      throw new ToPatchCallerError("unknown-role", e instanceof Error ? e.message : String(e));
    }
    try {
      schemaName = resolveRun(entry, variant).schema;
    } catch (e) {
      throw new ToPatchCallerError("unknown-variant", e instanceof Error ? e.message : String(e));
    }
  }
  const m = Object.hasOwn(MAPPINGS, schemaName) ? MAPPINGS[schemaName] : undefined;
  if (m === undefined) throw new NotASlotWriterError(type);
  const have = slotKind(order.slot);
  if (have !== m.kind) {
    throw new ToPatchCallerError(
      "wrong-slot-kind",
      `${schemaName} output belongs in the ${m.kind} slot, order ${order.id} writes ${order.slot}`,
    );
  }

  const mapped = m.run(output);
  const bad = (reason: string): ToPatchResult => ({ kind: "invalid", reason });
  if ("invalid" in mapped) return bad(mapped.invalid);
  if ("noop" in mapped) return { kind: "noop", reason: mapped.noop };
  const repeated = repeatedId(mapped.ops);
  if (repeated !== undefined) return bad(`duplicate id in ${repeated}`);

  const claims = dedupe(mapped.claims);
  const patch: Patch = {
    slot: order.slot,
    ops: mapped.ops,
    ...(claims.length > 0 ? { claims } : {}),
  };
  return { kind: "patch", patch };
}
