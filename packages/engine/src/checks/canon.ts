import { createHash } from "node:crypto";
import type { Blueprint, FactId, Provenance, StageId, WorldPack } from "@ce/contracts";
import { indexWorld } from "@ce/world";

export type CanonIssue = {
  issueId: string;
  severity: "error" | "warning";
  message: string;
  factIds: string[];
  path: string;
  stage: StageId;
};

/** Deterministic canon rules: every id exists, fact lines are cited, placement matches the world. */
export function checkCanon(bp: Blueprint, world: WorldPack): CanonIssue[] {
  const index = indexWorld(world);
  const issues: CanonIssue[] = [];
  const add = (
    severity: CanonIssue["severity"],
    stage: StageId,
    path: string,
    message: string,
    factIds: string[],
  ) => {
    const issueId = createHash("sha256").update(`${path}\n${message}`).digest("hex").slice(0, 12);
    issues.push({ issueId, severity, message, factIds, path, stage });
  };
  // A missing id is reported once (first occurrence wins), not at every place it is mentioned.
  const reportedMissing = new Set<string>();
  const exists = (id: FactId, kind: string, path: string, stage: StageId) => {
    if (index.byId(id)) return true;
    if (reportedMissing.has(id)) return false;
    reportedMissing.add(id);
    add("error", stage, path, `${kind} "${id}" does not exist in the world`, [id]);
    return false;
  };
  const provenance = (p: Provenance, path: string) => {
    const ids = p.kind === "canon" ? p.facts : p.buildsOn;
    for (const id of ids) {
      exists(id, "provenance fact", `${path}.provenance`, "designer");
    }
  };

  bp.cast.forEach((member, i) => {
    const path = `cast[${i}]`;
    const ok = exists(member.characterId, "character", `${path}.characterId`, "designer");
    exists(member.placeId, "place", `${path}.placeId`, "designer");
    provenance(member.provenance, path);
    const character = ok ? world.characters.find((c) => c.id === member.characterId) : undefined;
    if (
      character &&
      character.usualPlaces.length > 0 &&
      !character.usualPlaces.includes(member.placeId)
    ) {
      add(
        "warning",
        "designer",
        `${path}.placeId`,
        `${member.characterId} is placed in ${member.placeId}, outside their usual places`,
        [member.characterId, member.placeId],
      );
    }
  });
  bp.places.forEach((place, i) => {
    exists(place.placeId, "place", `places[${i}].placeId`, "designer");
    provenance(place.provenance, `places[${i}]`);
    place.exits.forEach((exit, j) => {
      exists(exit.to, "place", `places[${i}].exits[${j}].to`, "designer");
    });
  });
  bp.objects.forEach((obj, i) => {
    exists(obj.objectId, "object", `objects[${i}].objectId`, "designer");
    exists(obj.placeId, "place", `objects[${i}].placeId`, "designer");
    provenance(obj.provenance, `objects[${i}]`);
  });
  bp.dialogue.forEach((graph, g) => {
    exists(graph.characterId, "character", `dialogue[${g}].characterId`, "writer");
    graph.nodes.forEach((node, n) => {
      const path = `dialogue[${g}].nodes[${n}]`;
      for (const id of node.cites) exists(id, "cited fact", `${path}.cites`, "writer");
      if (node.kind === "fact" && node.cites.length === 0) {
        add("error", "writer", `${path}.cites`, `fact line "${node.id}" has no citation`, [
          graph.characterId,
        ]);
      }
    });
  });
  if (bp.gameType === "mystery") {
    const cast = new Set(bp.cast.map((c) => c.characterId));
    if (!cast.has(bp.mystery.culprit)) {
      add(
        "error",
        "designer",
        "mystery.culprit",
        `culprit "${bp.mystery.culprit}" is not in the cast`,
        [bp.mystery.culprit],
      );
    }
    bp.mystery.clues.forEach((clue, i) => {
      const path = `mystery.clues[${i}]`;
      if (!cast.has(clue.implies)) {
        add(
          "error",
          "designer",
          `${path}.implies`,
          `clue "${clue.id}" implies "${clue.implies}", who is not in the cast`,
          [clue.implies],
        );
      }
      provenance(clue.provenance, path);
    });
  }
  return issues;
}
