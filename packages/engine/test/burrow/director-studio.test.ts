/**
 * WO12.B7b — the studio fallback Director (Phase N §2.6 director row, §8 B2/B4 reviews): cards for open topics → a
 * brief from the answers (you decide → template default, never the engine) → wait for approval → designer → one
 * order per module → Builder → tester → Inspector → finish; a brief is proposed before any order, and never from
 * stale answers.
 */
import { readFileSync } from "node:fs";
import {
  Brief,
  type BriefRecord,
  BuildResult,
  CardContext,
  DesignMeta,
  type DirectorTurn,
  ProofResult,
  type QuestionRound,
  QuestionRound as QuestionRoundSchema,
  type Sha256,
} from "@ce/contracts";
import { describe, expect, it } from "vitest";
import {
  type BurrowAction,
  type DatasetIndex,
  type FileRecord,
  fallbackTurn,
  type GateKeys,
  reduce,
  runDirectorTurn,
  type Workbench,
} from "../../src/burrow";
import { canPropose } from "../../src/burrow/brief-gate";
import { FakeClock, makeBot, makeConfig, makeOrder, makeWb } from "./helpers";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../../../contracts/fixtures/${name}`, import.meta.url), "utf8"));

const ROUNDS_FIXTURE = fixture("rounds.json") as { context: unknown; rounds: unknown[] };
const CTX = CardContext.parse(ROUNDS_FIXTURE.context);
const ROUNDS = ROUNDS_FIXTURE.rounds.map((r) => QuestionRoundSchema.parse(r));
const BRIEF = Brief.parse(fixture("brief.json"));
const DESIGN = DesignMeta.parse(fixture("design-meta.json"));
const k = (c: string): Sha256 => c.repeat(64);
const P = k("1");
const D = k("2");
const CLEAN = BuildResult.parse({
  ...(fixture("build-result.json") as object),
  key: P,
  dist: { key: D, bytes: 1 },
});
const PROOF = ProofResult.parse({ ...(fixture("proof-passed.json") as object), key: D });
const KEYS: GateKeys = { project: P, dist: D, canon: k("3"), inspector: k("4") };

const approved: BriefRecord = {
  version: 1,
  brief: BRIEF,
  status: "approved",
  by: "director",
  at: "2026-12-06T00:00:00.000Z",
};
const APPROVED = {
  records: [approved],
  approved: 1,
  nextVersion: 2,
  roundsAt: { 1: 2 },
  roundsAtApproval: 2,
};

const studio = (over: Partial<Workbench> = {}): Workbench =>
  makeWb({
    config: makeConfig({ studio: true, critics: "off" }),
    bots: { "director-1": makeBot({ id: "director-1", type: "director", name: "Dee" }) },
    ...over,
  });
const idx: DatasetIndex = { bySlug: new Map() };

/** A workbench with the given rounds answered (no brief yet). */
const answered = (rounds: QuestionRound[] = ROUNDS, over: Partial<Workbench> = {}) =>
  studio({ questions: { rounds }, ...over });

const file = (path: string): FileRecord => ({
  path,
  hash: k("a"),
  bytes: 1,
  version: 1,
  by: "o-x",
});

/** Approved, designed, every module has files, a clean build at the keys. */
const built = (over: Partial<Workbench> = {}): Workbench =>
  studio({
    questions: { rounds: ROUNDS },
    brief: APPROVED,
    design: DESIGN,
    files: Object.fromEntries(
      [
        "src/game/main.ts",
        "src/hud/bar.ts",
        "assets/sprites/a.png",
        "src/audio/s.ts",
        "src/text/t.ts",
      ].map((p) => [p, file(p)]),
    ),
    build: { test: CLEAN },
    ...over,
  });

const directorFails = async (): Promise<DirectorTurn> => {
  throw new Error("down");
};
const run = (wb: Workbench, keys: GateKeys | undefined = KEYS, runner = directorFails) =>
  runDirectorTurn(
    wb,
    {
      runner,
      idx,
      worldSummary: "w",
      clock: new FakeClock(0),
      signal: new AbortController().signal,
      cards: CTX,
      ...(keys ? { keys } : {}),
    },
    false,
  );
const kinds = (acts: readonly BurrowAction[]) => acts.map((a) => a.t);
const reduceAll = (wb: Workbench, acts: readonly BurrowAction[]): Workbench =>
  acts.reduce((cur, a) => reduce(cur, a).wb, wb);

describe("1. cards for the open topics", () => {
  it("a fresh build asks free questions first, then cards, within one round", async () => {
    const t = fallbackTurn(studio());
    expect(t.ask?.studio?.questions.map((q) => q.topic)).toEqual([
      "game-kind",
      "core-loop",
      "goal",
      "win-lose",
      "tone",
    ]);
    expect(t.ask?.studio?.cards).toEqual(["engine", "art-source", "sound-source"]);
    const acts = await run(studio());
    expect(kinds(acts)).toEqual(["director.failed", "director.turn", "questions.ask"]);
    const round = (acts[2] as Extract<BurrowAction, { t: "questions.ask" }>).round;
    expect(round.questions).toHaveLength(8);
    // The engine card never offers "you decide".
    expect(round.questions.find((q) => q.topic === "engine")).toMatchObject({
      allowYouDecide: false,
    });
    expect(() => reduceAll(studio(), acts)).not.toThrow();
  });

  it("the next round asks what is still open", () => {
    expect(fallbackTurn(answered([ROUNDS[0] as QuestionRound])).ask?.studio).toEqual({
      questions: [expect.objectContaining({ topic: "tone", kind: "free", allowYouDecide: true })],
      cards: ["length", "difficulty", "player-role", "featured"],
    });
  });

  it("an engine answered with anything but a pick is asked again", () => {
    const [r1, r2] = ROUNDS as [QuestionRound, QuestionRound];
    const engineText = {
      ...r1,
      answers: (r1.answers ?? []).map((a) =>
        a.questionId === "card-engine" ? { ...a, answer: { kind: "you-decide" as const } } : a,
      ),
    };
    expect(fallbackTurn(answered([engineText, r2])).ask?.studio?.cards).toEqual(["engine"]);
  });

  it("waits while a round is open, and without a card context the ask is rejected", async () => {
    const open = { n: 1, questions: (ROUNDS[0] as QuestionRound).questions };
    expect(fallbackTurn(answered([open])).ask).toBeUndefined();
    const acts = await runDirectorTurn(
      studio(),
      {
        runner: directorFails,
        idx,
        worldSummary: "w",
        clock: new FakeClock(0),
        signal: new AbortController().signal,
      },
      false,
    );
    expect(kinds(acts)).toEqual(["director.failed", "director.turn"]);
    const turn = acts[1] as Extract<BurrowAction, { t: "director.turn" }>;
    expect(turn.rejections).toEqual([
      { path: "ask.studio", reason: expect.stringMatching(/card context/) },
    ]);
    expect(turn.turn.ask).toBeUndefined();
  });
});

describe("2–3. a brief from the answers, then wait for the approval", () => {
  it("proposes a brief that matches the answers; you-decide → the template default, marked director", () => {
    const wb = answered();
    const t = fallbackTurn(wb);
    expect(t.brief).toBeDefined();
    const b = t.brief as Brief;
    expect(canPropose(wb, b)).toEqual([]);
    expect(b.engine).toEqual({ value: "phaser", decided: "user" });
    expect(b.tone).toEqual({ value: "Light and playful.", decided: "director" });
    expect(b.difficulty).toEqual({ value: "normal", decided: "director" });
    expect(b.coreLoop).toEqual({
      value: "Run the rooftops and relight the lanterns.",
      decided: "user",
    });
    expect(b.playerRole).toEqual({
      value: { kind: "character", slug: "mira-vale" },
      decided: "user",
    });
    expect(b.featured.value).toEqual(["lantern-market", "mira-vale"]);
  });

  it("emits brief.propose (by the engine) right after the turn, and the reducer takes it", async () => {
    const wb = answered();
    const acts = await run(wb);
    expect(kinds(acts)).toEqual(["director.failed", "director.turn", "brief.propose"]);
    expect(acts[2]).toMatchObject({ t: "brief.propose", by: "engine" });
    const after = reduceAll(wb, acts);
    expect(after.brief?.records.at(-1)).toMatchObject({ status: "proposed", by: "engine" });
  });

  it("waits for the customer while a proposal is pending", () => {
    const pending = { ...approved, status: "proposed" as const };
    const t = fallbackTurn(
      answered(ROUNDS, { brief: { records: [pending], nextVersion: 2, roundsAt: { 1: 2 } } }),
    );
    expect(t.brief).toBeUndefined();
    expect(t.orders).toBeUndefined();
    expect(t.assessment.note).toMatch(/approve brief version 1/);
  });

  it("never re-proposes from answers a proposal already covered", () => {
    const t = fallbackTurn(answered(ROUNDS, { brief: APPROVED }));
    expect(t.brief).toBeUndefined();
    expect(t.orders?.[0]).toMatchObject({ id: "fb1-design" }); // straight on to the designer
  });

  it("a round answered after the approval makes a revision from the approved brief plus the new answers", () => {
    const r3 = QuestionRoundSchema.parse({
      n: 3,
      questions: [
        {
          id: "q3-tone",
          text: "Tone?",
          topic: "tone",
          kind: "free",
          options: [],
          multi: null,
          allowText: true,
          allowYouDecide: true,
        },
      ],
      answers: [{ questionId: "q3-tone", answer: { kind: "text", value: "Grim and rainy." } }],
    });
    const wb = answered([...ROUNDS, r3], { brief: APPROVED });
    const t = fallbackTurn(wb);
    expect(t.brief?.tone).toEqual({ value: "Grim and rainy.", decided: "user" });
    expect(t.brief?.title).toBe(BRIEF.title); // not re-asked: kept
    expect(t.brief?.engine).toEqual(BRIEF.engine);
    expect(canPropose(wb, t.brief)).toEqual([]);
  });

  it("a real Director's brief is proposed before its (Archivist) order", async () => {
    const wb = answered(ROUNDS, {
      bots: {
        "director-1": makeBot({ id: "director-1", type: "director" }),
        "archivist-1": makeBot({ id: "archivist-1", type: "archivist", name: "Ash" }),
      },
    });
    const proposal = fallbackTurn(wb).brief as Brief;
    const turn: DirectorTurn = {
      assessment: { satisfied: false, progressing: true, looping: false, note: "n" },
      brief: proposal,
      orders: [{ id: "o-lore", to: "archivist-1", task: "Gather lore." }],
    };
    const acts = await run(wb, KEYS, async () => turn);
    expect(kinds(acts)).toEqual(["director.turn", "brief.propose", "order.create"]);
    expect(acts[1]).toMatchObject({ by: "director" });
    expect(() => reduceAll(wb, acts)).not.toThrow();
  });
});

describe("4–9. designer → modules → Builder → tester → Inspector → finish", () => {
  it("4. orders the designer when there is no design (hiring one)", () => {
    const t = fallbackTurn(studio({ questions: { rounds: ROUNDS }, brief: APPROVED }));
    expect(t.spawn).toEqual([{ type: "designer", name: "Designer" }]);
    expect(t.orders).toEqual([expect.objectContaining({ id: "fb1-design", to: "designer-1" })]);
  });

  it("5. one order per module without files, to its owner role, with the module", async () => {
    const wb = built({ files: { "src/hud/bar.ts": file("src/hud/bar.ts") }, build: undefined });
    const t = fallbackTurn(wb, KEYS);
    expect(t.orders?.map((o) => [o.id, o.to, o.module])).toEqual([
      ["fb1-game-core", "coder-1", "game-core"],
      ["fb1-sprites", "artist-1", "sprites"],
      ["fb1-sfx", "sound-1", "sfx"],
      ["fb1-text", "scribe-1", "text"],
    ]);
    expect(t.spawn?.map((s) => s.type)).toEqual(["coder", "artist", "sound", "scribe"]);
    const acts = await run(wb);
    expect(kinds(acts).filter((x) => x === "order.create")).toHaveLength(4);
    expect(() => reduceAll(wb, acts)).not.toThrow();
  });

  it("waits while makers are still at work", () => {
    const live = makeOrder({
      id: "o-c",
      botType: "coder",
      slot: null,
      state: "running",
      module: "hud",
    });
    const wb = built({ orders: { "o-c": live }, build: undefined });
    expect(fallbackTurn(wb, KEYS).orders).toBeUndefined();
  });

  it("6. the Builder on a failing test build of the current files", () => {
    const failing = BuildResult.parse({
      mode: "test",
      key: P,
      ok: false,
      diagnostics: [{ source: "tsc", severity: "error", file: "src/game/main.ts", message: "bad" }],
      counts: { errors: 1, warnings: 0 },
      truncated: false,
      durationMs: 1,
    });
    const t = fallbackTurn(built({ build: { test: failing } }), KEYS);
    expect(t.orders).toEqual([expect.objectContaining({ id: "fb1-fix", to: "builder-1" })]);
    // A failing build of older files waits for the engine's new build (no Builder on stale errors).
    expect(
      fallbackTurn(built({ build: { test: failing } }), { ...KEYS, project: k("9") }).orders,
    ).toBeUndefined();
  });

  it("7. a tester when no route has passed, or the re-check failed; otherwise the engine re-checks", () => {
    expect(fallbackTurn(built(), KEYS).orders).toEqual([
      expect.objectContaining({ id: "fb1-test" }),
    ]);
    const failedRecheck = ProofResult.parse({
      ...PROOF,
      recheckOf: "r-1",
      replay: { ...PROOF.replay, won: false },
      passed: false,
    });
    expect(fallbackTurn(built({ proof: failedRecheck, passedProof: PROOF }), KEYS).orders).toEqual([
      expect.objectContaining({ id: "fb1-test" }),
    ]);
    // A passed route on an older build: no tester; the finish attempt has the engine re-check it.
    const old = { ...PROOF, key: k("8") };
    expect(fallbackTurn(built({ proof: old, passedProof: old }), KEYS)).toMatchObject({
      finish: { title: BRIEF.title },
    });
  });

  it("8. the Inspector once canon is clean at its key; 9. then finish with the brief's title", () => {
    const ready = built({
      proof: PROOF,
      passedProof: PROOF,
      canon: { atVersion: 0, key: KEYS.canon, report: { errors: [], warnings: [] } },
    });
    expect(fallbackTurn(ready, KEYS).orders).toEqual([
      expect.objectContaining({ id: "fb1-inspect" }),
    ]);
    const ruled = {
      ...ready,
      gates: {
        inspector: { gate: "inspector" as const, atVersion: 0, passed: true, key: KEYS.inspector },
      },
    };
    expect(fallbackTurn(ruled, KEYS)).toMatchObject({
      finish: { title: BRIEF.title, pitch: BRIEF.pitch },
    });
  });

  it("a finish refused by the studio gates is dropped, not a failure; deterministic for the same input", async () => {
    const wb = built({ proof: PROOF, passedProof: PROOF });
    const acts = await run(wb, { ...KEYS, inspector: undefined });
    expect(kinds(acts)).toEqual(["director.failed", "director.turn"]);
    const turn = acts[1] as Extract<BurrowAction, { t: "director.turn" }>;
    expect(turn.rejections.some((r) => r.path === "finish")).toBe(true);
    expect(fallbackTurn(wb, KEYS)).toEqual(fallbackTurn(structuredClone(wb), KEYS));
  });

  it("a mystery build keeps the old playbook", () => {
    expect(fallbackTurn(makeWb()).orders?.[0]).toMatchObject({ slot: "lore" });
  });
});
