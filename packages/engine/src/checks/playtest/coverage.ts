import type { Blueprint, PlaytestFailure } from "@ce/contracts";
import { currentNode, type GameState, visibleChoices } from "@ce/player/core";
import { compressSteps, type Explored, explore, pathTo, type WalkOptions } from "./paths";

/**
 * The Completionist's code half: walk every state the core can reach (see `explore`) and report
 * what was covered and what is structurally broken.
 *
 * Failure kinds, most severe first:
 *  - `throw`: the core threw on an action (one per distinct message; repro ends with that action).
 *  - `softlock` (mysteries only): a reachable state from which no justified win (`paths.ts`) is
 *    reachable any more. Reported at the transition that first enters such a state, once per
 *    (where, step); repro leads into it.
 *  - `dead-end`: a dialogue the player can never leave — no sequence of the moves the core offers
 *    inside a dialogue (visible choices, or advance) gets back to walking. One per character.
 *  - `unreachable`: a clue, room or dialogue node no reachable state touches. No repro.
 * Unvisited states left by the bound count as "could still win / leave", so a truncated walk
 * never claims a soft-lock or dead end it did not prove, and reports no `unreachable` items.
 */

const MAX_FAILURES = 50;
const MAX_REPRO = 40;
const MAX_DETAIL = 300;

export interface Coverage {
  states: number;
  truncated: boolean;
  rooms: { reached: string[]; total: number };
  /** Node ids as `characterId:nodeId`. */
  nodes: { reached: string[]; total: number };
  /** Choice ids as `characterId:nodeId#i`, `i` indexing the node's full choice list. */
  choices: { taken: string[]; total: number };
  clues: { found: string[]; unreachable: string[] };
  failures: PlaytestFailure[];
}

export function coverage(bp: Blueprint, opts: WalkOptions = {}): Coverage {
  const walk = explore(bp, opts);
  const totals = {
    rooms: bp.places.length,
    nodes: bp.dialogue.reduce((n, g) => n + g.nodes.length, 0),
    choices: bp.dialogue.reduce(
      (n, g) => n + g.nodes.reduce((m, node) => m + (node.choices?.length ?? 0), 0),
      0,
    ),
  };
  const clueIds = bp.gameType === "mystery" ? bp.mystery.clues.map((c) => c.id) : [];

  if (walk.startError !== undefined) {
    return {
      states: 0,
      truncated: false,
      rooms: { reached: [], total: totals.rooms },
      nodes: { reached: [], total: totals.nodes },
      choices: { taken: [], total: totals.choices },
      clues: { found: [], unreachable: [...clueIds].sort() },
      failures: [failure("throw", `the game cannot start: ${walk.startError}`, [])],
    };
  }

  const rooms = new Set<string>();
  const nodes = new Set<string>();
  const choices = new Set<string>();
  const clues = new Set<string>();
  walk.states.forEach((s, i) => {
    rooms.add(s.placeId);
    for (const c of s.clues) clues.add(c);
    if (s.dialogue) {
      nodes.add(`${s.dialogue.characterId}:${s.dialogue.nodeId}`);
      for (const id of takenChoices(s, walk.edges[i])) choices.add(id);
    }
  });
  const unreachableClues = clueIds.filter((id) => !clues.has(id)).sort();

  const failures: PlaytestFailure[] = [
    ...throwFailures(walk),
    ...softlockFailures(bp, walk),
    ...deadEndFailures(walk),
  ];
  if (!walk.truncated) {
    for (const id of unreachableClues) {
      failures.push(failure("unreachable", `clue ${id} can never be found`));
    }
    for (const p of bp.places) {
      if (!rooms.has(p.placeId)) {
        failures.push(failure("unreachable", `room ${p.placeId} can never be entered`));
      }
    }
    for (const g of bp.dialogue) {
      for (const n of g.nodes) {
        const id = `${g.characterId}:${n.id}`;
        if (!nodes.has(id))
          failures.push(failure("unreachable", `dialogue node ${id} is never shown`));
      }
    }
  }

  return {
    states: walk.states.length,
    truncated: walk.truncated,
    rooms: { reached: [...rooms].sort(), total: totals.rooms },
    nodes: { reached: [...nodes].sort(), total: totals.nodes },
    choices: { taken: [...choices].sort(), total: totals.choices },
    clues: { found: [...clues].sort(), unreachable: unreachableClues },
    failures: failures.slice(0, MAX_FAILURES),
  };
}

function failure(kind: PlaytestFailure["kind"], detail: string, steps?: string[]): PlaytestFailure {
  const out: PlaytestFailure = { kind, detail: detail.slice(0, MAX_DETAIL) };
  if (steps === undefined) return out;
  const repro = compressSteps(steps);
  if (repro.length > MAX_REPRO) {
    out.detail = `${detail.slice(0, MAX_DETAIL - 32)} (repro cut to ${MAX_REPRO} steps)`;
  }
  out.repro = repro.slice(0, MAX_REPRO);
  return out;
}

/** Choices picked from an expanded dialogue state, by their index in the node's full list. */
function takenChoices(s: GameState, edges: Explored["edges"][number]): string[] {
  const node = currentNode(s);
  if (!node?.choices || !edges || !s.dialogue) return [];
  const visible = visibleChoices(s);
  const ids: string[] = [];
  for (const e of edges) {
    const m = /^choose:(\d+)$/.exec(e.step);
    const choice = m ? visible[Number(m[1])] : undefined;
    if (choice) {
      ids.push(`${s.dialogue.characterId}:${node.id}#${node.choices.indexOf(choice)}`);
    }
  }
  return ids;
}

function throwFailures(walk: Explored): PlaytestFailure[] {
  const seen = new Set<string>();
  const out: PlaytestFailure[] = [];
  for (const t of walk.throws) {
    if (seen.has(t.message)) continue;
    seen.add(t.message);
    out.push(
      failure("throw", `the core threw on "${t.step}": ${t.message}`, [
        ...pathTo(walk, t.from),
        t.step,
      ]),
    );
  }
  return out;
}

/**
 * Marks every state from which some state in `goal` is reachable. Unexpanded states (the bound
 * stopped the walk there) count as reaching the goal: nothing is proven about them.
 */
function canReach(walk: Explored, goal: (i: number) => boolean): boolean[] {
  const n = walk.states.length;
  const back: number[][] = Array.from({ length: n }, () => []);
  walk.edges.forEach((edges, from) => {
    for (const e of edges ?? []) if (e.to >= 0) back[e.to]?.push(from);
  });
  const ok = Array.from({ length: n }, (_, i) => walk.edges[i] === undefined || goal(i));
  const queue = ok.flatMap((v, i) => (v ? [i] : []));
  for (let q = 0; q < queue.length; q++) {
    for (const from of back[queue[q] as number] ?? []) {
      if (!ok[from]) {
        ok[from] = true;
        queue.push(from);
      }
    }
  }
  return ok;
}

/** Dialogue states the player can never walk away from. */
function stuckInDialogue(walk: Explored): boolean[] {
  const leaves = canReach(walk, (i) => walk.states[i]?.dialogue === null);
  return leaves.map((ok) => !ok);
}

function deadEndFailures(walk: Explored): PlaytestFailure[] {
  const stuck = stuckInDialogue(walk);
  const byCharacter = new Map<string, { first: number; nodes: Set<string> }>();
  stuck.forEach((isStuck, i) => {
    const d = walk.states[i]?.dialogue;
    if (!isStuck || !d) return;
    const entry = byCharacter.get(d.characterId) ?? { first: i, nodes: new Set<string>() };
    entry.nodes.add(d.nodeId);
    byCharacter.set(d.characterId, entry);
  });
  return [...byCharacter].map(([who, { first, nodes }]) =>
    failure(
      "dead-end",
      `the dialogue with ${who} can never be left once it reaches node ${walk.states[first]?.dialogue?.nodeId} (stuck among: ${[...nodes].sort().join(", ")})`,
      pathTo(walk, first),
    ),
  );
}

function softlockFailures(bp: Blueprint, walk: Explored): PlaytestFailure[] {
  if (bp.gameType !== "mystery") return [];
  const winnable = canReach(walk, (i) => walk.canWin[i] === true);
  const stuck = stuckInDialogue(walk);
  const seen = new Set<string>();
  const out: PlaytestFailure[] = [];
  walk.states.forEach((s, i) => {
    if (winnable[i] || stuck[i]) return;
    const p = walk.parent[i] ?? -1;
    if (p >= 0 && !winnable[p]) return; // not the first lost state on this path
    const from = p >= 0 ? walk.states[p] : undefined;
    const where = from
      ? from.dialogue
        ? `${from.dialogue.characterId}:${from.dialogue.nodeId}`
        : from.placeId
      : "";
    const step = walk.via[i] ?? "";
    const change = from ? progressChange(from, s) : "";
    const key = `${where}|${step}|${change}`;
    if (seen.has(key)) return;
    seen.add(key);
    const held = [...s.clues].sort().join(", ") || "none";
    const detail = from
      ? `after "${step}" at ${where}${change ? ` (${change})` : ""} no justified win (clues that single out the culprit) is reachable; clues held: ${held}`
      : "no justified win (clues that single out the culprit) is reachable from the start";
    out.push(failure("softlock", detail, pathTo(walk, i)));
  });
  return out;
}

/** What an action changed in the progress that decides winnability: clues gained, variables set. */
function progressChange(from: GameState, to: GameState): string {
  const parts = to.clues.filter((c) => !from.clues.includes(c)).map((c) => `gains ${c}`);
  for (const k of Object.keys(to.vars).sort()) {
    if (to.vars[k] !== from.vars[k]) parts.push(`sets ${k}=${JSON.stringify(to.vars[k])}`);
  }
  return parts.join("; ");
}
