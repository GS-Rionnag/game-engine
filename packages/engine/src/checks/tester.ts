import type { Blueprint } from "@ce/contracts";
import { solve } from "@ce/player/core";

/** One named part of the tester's verdict. */
export type TestCheck = { check: string; ok: boolean; reasons: string[] };

/** The tester's verdict; `checks` is the breakdown when the tester made one. */
export type TestResult = { ok: boolean; reasons: string[]; checks?: TestCheck[] };

const verdict = (check: string, reasons: string[]): TestCheck => ({
  check,
  ok: reasons.length === 0,
  reasons,
});

/** Solvability (via the player core) plus dialogue-graph integrity. */
export function testBlueprint(bp: Blueprint): TestResult {
  const reasons = testChecks(bp).flatMap((c) => c.reasons);
  return { ok: reasons.length === 0, reasons };
}

/** The tester's verdict split by what was checked: solvable, clue-placement, dialogue-integrity. */
export function testChecks(bp: Blueprint): TestCheck[] {
  const solvable: string[] = [];
  const solved = solve(bp);
  if (!solved.solvable) solvable.push(...solved.reasons);
  const dialogueReasons: string[] = [];
  const placement: string[] = [];

  const mystery = bp.gameType === "mystery";
  const clueIds = new Set(bp.gameType === "mystery" ? bp.mystery.clues.map((c) => c.id) : []);

  for (const graph of bp.dialogue) {
    const ids = new Set(graph.nodes.map((n) => n.id));
    const who = graph.characterId;
    if (!ids.has(graph.start)) {
      dialogueReasons.push(`dialogue ${who}: start node "${graph.start}" does not exist`);
    }
    const checkTarget = (from: string, target: string) => {
      if (!ids.has(target)) {
        dialogueReasons.push(`dialogue ${who}: node "${from}" points to missing node "${target}"`);
      }
    };
    for (const node of graph.nodes) {
      if (node.next !== undefined) checkTarget(node.id, node.next);
      for (const choice of node.choices ?? []) {
        checkTarget(node.id, choice.next);
        for (const effect of choice.effects ?? []) {
          if ("giveClue" in effect && mystery && !clueIds.has(effect.giveClue)) {
            dialogueReasons.push(
              `dialogue ${who}: node "${node.id}" gives unknown clue "${effect.giveClue}"`,
            );
          }
        }
      }
    }
  }

  if (bp.gameType === "mystery") {
    const objects = new Set(bp.objects.map((o) => o.objectId));
    const cast = new Set(bp.cast.map((c) => c.characterId));
    for (const clue of bp.mystery.clues) {
      const { objectId, characterId } = clue.foundAt;
      if (objectId !== undefined && !objects.has(objectId)) {
        placement.push(`clue ${clue.id}: foundAt object "${objectId}" is not in the blueprint`);
      }
      if (characterId !== undefined && !cast.has(characterId)) {
        placement.push(
          `clue ${clue.id}: foundAt character "${characterId}" is not in the blueprint`,
        );
      }
    }
  }
  return [
    verdict("solvable", solvable),
    verdict("dialogue-integrity", dialogueReasons),
    verdict("clue-placement", placement),
  ];
}
