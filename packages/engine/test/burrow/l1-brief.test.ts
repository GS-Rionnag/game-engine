/**
 * Z-L1: the first live build (L1, synthetic mystery world) failed before any code: the Director proposed the brief four
 * times and the gate refused each one — `playerRole` marked "director" although the customer picked "someone new" on
 * the card (a follow-up "who is the new player?" was left to the Director), and featured entities the Director chose
 * after a "you decide" that the card had not listed. The fourth turn was forced and the build failed.
 *
 * `fixtures/l1/journal-to-brief.jsonl` is that build's journal up to the second round's answers (records 1–9, as
 * journaled). The Director's proposal is rebuilt from what it told the customer (its raw brief is not journaled).
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Brief, DatasetWorld, DirectorTurn } from "@ce/contracts";
import { loadDataset } from "@ce/world";
import { beforeAll, describe, expect, it } from "vitest";
import {
  type DatasetIndex,
  fold,
  type JournalRecord,
  reduce,
  type Workbench,
} from "../../src/burrow";
import { canPropose, stampDecided } from "../../src/burrow/brief-gate";
import { checkBudgets } from "../../src/burrow/budgets";
import { runDirectorTurn } from "../../src/burrow/director";
import { buildDirectorSummary } from "../../src/burrow/ledger";
import { validateTurn } from "../../src/burrow/validate";
import { indexDataset } from "../../src/checks";
import { FakeClock } from "./helpers";

const JOURNAL = fileURLToPath(new URL("../fixtures/l1/journal-to-brief.jsonl", import.meta.url));
const WORLD = fileURLToPath(new URL("../fixtures/mystery-dataset", import.meta.url));
const NOW = Date.parse("2026-12-07T23:04:40.000Z");

let world: DatasetWorld;
let idx: DatasetIndex;
let wb0: Workbench;
beforeAll(async () => {
  world = (await loadDataset(WORLD)).world;
  idx = indexDataset(world);
  const records = readFileSync(JOURNAL, "utf8")
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => JSON.parse(l) as JournalRecord);
  wb0 = fold(records);
});

const mark = <T>(value: T, decided: "user" | "director") => ({ value, decided });

/**
 * The Director's L1 proposal as it described it: "Lantern Stars", a glowing square it made up, the Canal District as
 * the setting and the Fair Lantern as a featured object. Its marks are the ones the gate refused.
 */
function l1Brief(over: Partial<Brief> = {}): Brief {
  return {
    title: "Lantern Stars",
    pitch:
      "Guide a small glowing square around one screen to collect 5 stars while one slow enemy patrols a fixed line.",
    coreLoop: mark(
      "Move a square with the arrow keys to pick up stars while dodging one enemy that patrols a fixed line.",
      "user",
    ),
    goal: mark("Collect all 5 stars on the screen.", "user"),
    win: mark("Collect all 5 stars.", "user"),
    lose: mark("Touch the patrolling enemy 3 times.", "user"),
    tone: mark("Bright, simple and friendly.", "user"),
    engine: mark("canvas", "user"),
    art: mark(["code"], "user"),
    sound: mark(["procedural"], "user"),
    controls: mark({ schemes: ["keyboard"], summary: "Arrow keys move the square." }, "user"),
    length: mark("short", "user"),
    difficulty: mark("easy", "user"),
    // The refused mark: the customer picked "someone new" on the card; the Director marked it its own.
    playerRole: mark(
      { kind: "new", description: "A small glowing square spark that collects fallen stars." },
      "director",
    ),
    // Chosen after a "you decide": one the card offered, one it did not (but the world has).
    featured: mark(["canal-district-location", "fair-lantern-object"], "director"),
    userNotes: [],
    ...over,
  } as Brief;
}

const turnWith = (brief: Brief): DirectorTurn => ({
  assessment: {
    satisfied: false,
    progressing: true,
    looping: false,
    note: "All round 1 and 2 topics are answered. Proposing the brief for approval.",
  },
  say: "Here's the plan for your game, Lantern Stars. Please check the brief and approve it.",
  brief,
});

describe("L1 replay (Z-L1)", () => {
  it("the fixture is the L1 build right after round 2's answers", () => {
    expect(wb0.questions?.rounds.map((r) => [r.n, r.answers !== undefined])).toEqual([
      [1, true],
      [2, true],
    ]);
    expect(wb0.turns).toHaveLength(2);
    expect(wb0.brief).toBeUndefined();
  });

  it("the Director's first proposal is accepted: the engine stamps the marks, the world's featured entity counts", async () => {
    const actions = await runDirectorTurn(
      wb0,
      {
        runner: async () => turnWith(l1Brief()),
        idx,
        worldSummary: "The mystery world.",
        clock: new FakeClock(NOW),
        signal: new AbortController().signal,
      },
      false,
    );
    const turn = actions.find((a) => a.t === "director.turn");
    expect(turn && "rejections" in turn ? turn.rejections : undefined).toEqual([]);
    const propose = actions.find((a) => a.t === "brief.propose");
    expect(propose).toMatchObject({
      by: "director",
      worldSlugs: expect.arrayContaining(["fair-lantern-object"]),
    });
    // The journaled proposal carries the engine's marks, not the model's.
    const proposed = propose && propose.t === "brief.propose" ? propose.brief : undefined;
    expect(proposed?.playerRole.decided).toBe("user");
    expect(proposed?.featured.decided).toBe("director");
    // It reduces: brief version 1 waits for the customer.
    let wb = wb0;
    for (const a of actions) wb = reduce(wb, a).wb;
    expect(wb.brief?.records.map((r) => [r.version, r.status, r.by])).toEqual([
      [1, "proposed", "director"],
    ]);
  });
});

describe("provenance is the engine's (Z-L1)", () => {
  it("stampDecided overwrites every mark from the answers ledger", () => {
    const wrong = l1Brief({
      coreLoop: mark(l1Brief().coreLoop.value, "director"),
      engine: mark("canvas", "director"),
      length: mark("short", "director"),
    });
    const b = stampDecided(wb0, wrong) as Brief;
    expect(b.coreLoop.decided).toBe("user"); // typed by the customer
    expect(b.engine.decided).toBe("user"); // always
    expect(b.length.decided).toBe("user"); // picked on the card
    expect(b.playerRole.decided).toBe("user"); // "someone new" picked on the card
    expect(b.featured.decided).toBe("director"); // "you decide"
    expect(b.featured.value).toEqual(wrong.featured.value); // values untouched
    expect(canPropose(wb0, b, ["fair-lantern-object", "canal-district-location"])).toEqual([]);
  });

  it("a brief is never refused over a mark, but a real contradiction still is", () => {
    // The customer picked "someone new"; a brief that makes the player an existing character contradicts it.
    const contradicts = stampDecided(
      wb0,
      l1Brief({ playerRole: mark({ kind: "character", slug: "wren-ostle-character" }, "user") }),
    );
    const why = canPropose(wb0, contradicts, ["wren-ostle-character"]);
    expect(why.map((r) => r.code)).toContain("mismatch");
    expect(why.map((r) => r.message).join(" ")).toMatch(
      /playerRole is wren-ostle-character but the answer was new/,
    );
    // A picked length that the brief changes is a contradiction too.
    const longer = stampDecided(wb0, l1Brief({ length: mark("long", "user") }));
    expect(
      canPropose(wb0, longer)
        .map((r) => r.message)
        .join(" "),
    ).toMatch(/length is long but the answer was short/);
  });

  it("'you decide' on featured admits any world entity, never an unknown one", () => {
    const b = stampDecided(wb0, l1Brief()) as Brief;
    // Without the engine's world check, the unoffered object is refused; with it, it is fine.
    expect(canPropose(wb0, b).map((r) => r.message)).toEqual([
      "Featured fair-lantern-object were never offered",
    ]);
    expect(canPropose(wb0, b, ["fair-lantern-object"])).toEqual([]);
    // validateTurn finds the world's entities itself; an id the world doesn't know is refused.
    const ok = validateTurn(turnWith(l1Brief()), wb0, idx, NOW);
    expect(ok.rejections).toEqual([]);
    expect(ok.worldSlugs).toEqual(expect.arrayContaining(["fair-lantern-object"]));
    const made = validateTurn(
      turnWith(
        l1Brief({
          featured: mark(["canal-district-location", "moon-palace-landmark"], "director"),
        }),
      ),
      wb0,
      idx,
      NOW,
    );
    expect(made.rejections).toEqual([
      { path: "brief", reason: "unknown-slug: Featured moon-palace-landmark were never offered" },
    ]);
  });
});

describe("the brief phase's repair loop (Z-L1)", () => {
  /** A turn whose brief the gate refuses (an unknown featured id). */
  const bad = turnWith(l1Brief({ featured: mark(["moon-palace-landmark"], "director") }));

  it("each refusal reaches the next turn's delta, one line per problem", async () => {
    const actions = await runDirectorTurn(
      wb0,
      {
        runner: async () => bad,
        idx,
        worldSummary: "The mystery world.",
        clock: new FakeClock(NOW),
        signal: new AbortController().signal,
      },
      false,
    );
    let wb = wb0;
    for (const a of actions) wb = reduce(wb, a).wb;
    const summary = buildDirectorSummary(wb, {
      sinceSeq: wb.turns.at(-1)?.seq ?? 0,
      worldSummary: "The mystery world.",
    });
    expect(summary.delta).toContain(
      "REJECTED in turn 3 brief: unknown-slug: Featured moon-palace-landmark were never offered",
    );
  });

  it("a second refused proposal in a row makes the engine propose its own brief from the answers", async () => {
    let wb = wb0;
    const run = async () => {
      const actions = await runDirectorTurn(
        wb,
        {
          runner: async () => bad,
          idx,
          worldSummary: "The mystery world.",
          clock: new FakeClock(NOW),
          signal: new AbortController().signal,
        },
        false,
      );
      for (const a of actions) wb = reduce(wb, a).wb;
      return actions;
    };
    const first = await run();
    expect(first.some((a) => a.t === "brief.propose")).toBe(false);
    const second = await run();
    const propose = second.find((a) => a.t === "brief.propose");
    expect(propose).toMatchObject({ by: "engine" });
    expect(wb.brief?.records.map((r) => [r.status, r.by])).toEqual([["proposed", "engine"]]);
    const record = second.find((a) => a.t === "director.turn");
    expect(JSON.stringify(record)).toContain("the engine proposed its own brief");
  });

  it("brief-phase turns never count toward the stall, so no forced final turn fails the build before a brief", () => {
    let wb = wb0;
    for (let i = 0; i < 6; i++) {
      wb = reduce(wb, {
        t: "director.turn",
        turn: turnWith(l1Brief()),
        rejections: [{ path: "brief", reason: "mismatch: something" }],
        forced: false,
      }).wb;
    }
    expect(wb.turns.every((t) => t.briefPhase === true)).toBe(true);
    expect(checkBudgets(wb, NOW, NOW).forceFinal).toBe(false);
    expect(checkBudgets(wb, NOW, NOW).stall).toBe(0);
  });
});
