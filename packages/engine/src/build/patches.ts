import type { Blueprint, EngineEvent, Provenance } from "@ce/contracts";

/** A `blueprint.patched` event before the emitter stamps `buildId`, `seq` and `at` onto it. */
export type PatchBody = Omit<
  Extract<EngineEvent, { type: "blueprint.patched" }>,
  "buildId" | "seq" | "at"
>;

/** The key an element is tracked by across rebuilds. */
export const elementKey = (p: Pick<PatchBody, "element">): string =>
  `${p.element?.kind}:${p.element?.id}`;

/** The facts a dialogue graph's lines cite make its provenance; flavour-only graphs are invented. */
function dialogueProvenance(graph: Blueprint["dialogue"][number]): Provenance {
  const cited = [...new Set(graph.nodes.flatMap((n) => n.cites))];
  if (cited.length > 0) return { kind: "canon", facts: cited };
  return {
    kind: "invented",
    buildsOn: [graph.characterId],
    note: "Banter written for this character; it states no facts of the book.",
  };
}

/**
 * One `add` patch per element of the blueprint, in the order the board grows:
 * rooms, then objects, cast, clues and dialogue. Pure.
 */
export function blueprintPatches(bp: Blueprint): PatchBody[] {
  const patches: PatchBody[] = [];
  const add = (
    path: string,
    value: unknown,
    element: PatchBody["element"],
    provenance: Provenance,
  ) =>
    patches.push({
      type: "blueprint.patched",
      stage: "builder",
      op: "add",
      path,
      value,
      element,
      provenance,
    });

  bp.places.forEach((p, i) => {
    add(`/places/${i}`, p, { kind: "room", id: p.placeId }, p.provenance);
  });
  bp.objects.forEach((o, i) => {
    add(
      `/objects/${i}`,
      o,
      { kind: "object", id: o.objectId, placeId: o.placeId, tile: o.tile },
      o.provenance,
    );
  });
  bp.cast.forEach((c, i) => {
    add(
      `/cast/${i}`,
      c,
      { kind: "cast", id: c.characterId, placeId: c.placeId, tile: c.tile },
      c.provenance,
    );
  });
  if (bp.gameType === "mystery") {
    bp.mystery.clues.forEach((c, i) => {
      add(`/mystery/clues/${i}`, c, { kind: "clue", id: c.id }, c.provenance);
    });
  }
  bp.dialogue.forEach((g, i) => {
    add(`/dialogue/${i}`, g, { kind: "dialogue", id: g.characterId }, dialogueProvenance(g));
  });
  return patches;
}

/** The id of the board element a canon-issue path points into, if any (`cast[1].placeId` -> that cast member). */
export function elementIdAt(path: string, bp: Blueprint): string | undefined {
  const at = /^(cast|places|objects|dialogue)\[(\d+)\]/.exec(path);
  if (at) {
    const i = Number(at[2]);
    switch (at[1]) {
      case "cast":
        return bp.cast[i]?.characterId;
      case "places":
        return bp.places[i]?.placeId;
      case "objects":
        return bp.objects[i]?.objectId;
      default:
        return bp.dialogue[i]?.characterId;
    }
  }
  const clue = /^mystery\.clues\[(\d+)\]/.exec(path);
  if (clue && bp.gameType === "mystery") return bp.mystery.clues[Number(clue[1])]?.id;
  return undefined;
}
