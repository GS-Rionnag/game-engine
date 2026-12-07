/**
 * WO12.B2: the studio reducer's question rounds and brief lifecycle — `questions.ask`, studio `answers`,
 * `brief.propose`, host-only `brief.approve` (with edits), record compaction, `project.import`, the report-or-noop rule
 * for roles without write roots, and mystery builds left unchanged (Phase N §2.2, §2.3, §8).
 */
import { readFileSync } from "node:fs";
import {
  type AssetProvenance,
  Brief,
  type BriefRecord,
  BuildResult,
  CardContext,
  DesignMeta,
  EngineEvent,
  GameJson,
  ProofResult,
  type QuestionRound,
  QuestionRound as QuestionRoundSchema,
  type Sha256,
} from "@ce/contracts";
import { describe, expect, it } from "vitest";
import {
  type BurrowAction,
  type EventBody,
  fold,
  IllegalAction,
  type JournalOrigin,
  type JournalRecord,
  MAX_BRIEF_RECORDS,
  reduce,
  type Workbench,
} from "../../src/burrow";
import { buildRound } from "../../src/burrow/brief-gate";
import { makeBot, makeConfig, makeOrder, makeWb } from "./helpers";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../../../contracts/fixtures/${name}`, import.meta.url), "utf8"));

const ROUNDS_FIXTURE = fixture("rounds.json") as { context: unknown; rounds: unknown[] };
const CTX = CardContext.parse(ROUNDS_FIXTURE.context);
const ROUNDS = ROUNDS_FIXTURE.rounds.map((r) => QuestionRoundSchema.parse(r));
const BRIEF = Brief.parse(fixture("brief.json"));
const GAME = GameJson.parse(fixture("game.phaser.json"));
const DESIGN = DesignMeta.parse(fixture("design-meta.json"));
const h = (n: number): Sha256 => n.toString(16).padStart(64, "0");

type Meta = { origin?: JournalOrigin; at?: number };
const HOST: Meta = { origin: "host" };

function run(
  wb: Workbench,
  ...steps: (BurrowAction | [BurrowAction, Meta])[]
): { wb: Workbench; events: EventBody[] } {
  const events: EventBody[] = [];
  let cur = wb;
  for (const s of steps) {
    const [a, meta] = Array.isArray(s) ? s : [s, {}];
    const r = reduce(cur, a, meta);
    events.push(...r.events);
    cur = r.wb;
  }
  return { wb: cur, events };
}

const types = (events: EventBody[]) => events.map((e) => e.type);
const studio = (over: Partial<Workbench> = {}) => makeWb({ config: makeConfig(), ...over });

/** The fixture's round `i` as asked (no answers) and its answers. */
function asked(i: number): { ask: BurrowAction; answer: [BurrowAction, Meta] } {
  const r = ROUNDS[i] as QuestionRound;
  const { answers, ...round } = r;
  return {
    ask: { t: "questions.ask", round },
    answer: [{ t: "answers", round: r.n, answers: answers ?? [] }, HOST],
  };
}

const ROUNDS_ACTIONS = [asked(0).ask, asked(0).answer, asked(1).ask, asked(1).answer];
const propose = (brief = BRIEF): BurrowAction => ({ t: "brief.propose", brief, by: "director" });
const approve = (
  version: number,
  edits?: Extract<BurrowAction, { t: "brief.approve" }>["edits"],
): [BurrowAction, Meta] => [
  { t: "brief.approve", version, ...(edits ? { edits } : {}) },
  { origin: "host", at: Date.UTC(2026, 11, 6) },
];

/** Every emitted event parses with the frozen contract once stamped. */
function expectValidEvents(events: EventBody[]): void {
  for (const [i, e] of events.entries()) {
    const stamped = { ...e, buildId: "b-test", seq: i + 1, at: "2026-12-06T10:00:00.000Z" };
    const r = EngineEvent.safeParse(stamped);
    if (!r.success) throw new Error(`${e.type}: ${r.error.issues[0]?.message}`);
  }
}

describe("question rounds", () => {
  it("asks a round built from the CardContext and takes its answers", () => {
    const built = buildRound(studio(), { questions: [], cards: ["art-source", "engine"] }, CTX);
    if (!built.ok) throw new Error("expected a round");
    const { wb, events } = run(studio(), { t: "questions.ask", round: built.round });
    expect(wb.questions?.rounds).toHaveLength(1);
    expect(types(events)).toEqual(["questions.asked"]);
    expect(events[0]).toMatchObject({ round: 1, questions: built.round.questions });

    // ai-image was not offered (no Codex sign-in): an answer picking it is refused.
    const ai: BurrowAction = {
      t: "answers",
      round: 1,
      answers: [
        { questionId: "card-art-source", answer: { kind: "options", values: ["ai-image"] } },
        { questionId: "card-engine", answer: { kind: "options", values: ["phaser"] } },
      ],
    };
    expect(() => reduce(wb, ai, HOST)).toThrow(IllegalAction);

    const ok: BurrowAction = {
      t: "answers",
      round: 1,
      answers: [
        { questionId: "card-art-source", answer: { kind: "options", values: ["code"] } },
        { questionId: "card-engine", answer: { kind: "options", values: ["phaser"] } },
      ],
    };
    // Only the customer answers: an engine-origin answer is refused.
    expect(() => reduce(wb, ok)).toThrow(/not-host/);
    expect(() => reduce(wb, ok, { origin: "engine" })).toThrow(/not-host/);
    const done = run(wb, [ok, HOST]);
    expect(done.wb.questions?.rounds[0]?.answers).toEqual(ok.t === "answers" && ok.answers);
    expect(types(done.events)).toEqual(["questions.answered"]);
    expectValidEvents([...events, ...done.events]);
    // Answering twice, or asking while a round is open, is refused.
    expect(() => reduce(done.wb, ok, HOST)).toThrow(/answered/);
    expect(() => reduce(wb, asked(1).ask)).toThrow(/open/);
  });

  it("refuses a free question whose id starts card-", () => {
    const round = {
      n: 1,
      questions: [
        {
          id: "card-tone",
          text: "How should it feel?",
          topic: "tone" as const,
          kind: "free" as const,
          options: [],
          multi: null,
          allowText: true,
          allowYouDecide: true,
        },
      ],
    };
    expect(() => reduce(studio(), { t: "questions.ask", round })).toThrow(/card-/);
  });

  it("keeps the legacy answers variant working in a studio build", () => {
    const { wb } = run(studio(), {
      t: "answers",
      answers: [{ questionId: "q1", answer: "yes" }],
    });
    expect(wb.request.answers).toEqual([{ questionId: "q1", answer: "yes" }]);
  });
});

describe("brief lifecycle", () => {
  it("propose → revise → approve (host) records versions and emits events", () => {
    const rounds = run(studio(), ...ROUNDS_ACTIONS);
    const p1 = run(rounds.wb, propose());
    expect(p1.wb.brief).toMatchObject({ nextVersion: 2 });
    expect(p1.wb.brief?.records.map((r) => [r.version, r.status])).toEqual([[1, "proposed"]]);
    expect(types(p1.events)).toEqual(["brief.proposed"]);

    const revised = { ...BRIEF, pitch: "Mira races the fog across Lanternfall's rooftops." };
    const p2 = run(p1.wb, propose(revised));
    expect(p2.wb.brief?.records.map((r) => [r.version, r.status])).toEqual([
      [1, "superseded"],
      [2, "proposed"],
    ]);
    // Approving the superseded version is refused; the latest one goes through.
    expect(() => reduce(p2.wb, ...approve(1))).toThrow(/proposed/);
    const a = run(p2.wb, approve(2));
    expect(a.wb.brief?.approved).toBe(2);
    expect(a.wb.brief?.records.find((r) => r.version === 2)?.status).toBe("approved");
    expect(a.events).toEqual([{ type: "brief.approved", version: 2, editedFields: [] }]);

    // A revision after approval carries a diff against the approved version.
    const p3 = run(a.wb, propose({ ...revised, title: "Lanternfall Dash" }));
    const ev = p3.events[0] as Extract<EventBody, { type: "brief.proposed" }>;
    expect(ev.diff).toMatchObject({ from: 2, to: 3, changes: [{ field: "title" }] });
    expectValidEvents([...rounds.events, ...p1.events, ...p2.events, ...a.events, ...p3.events]);
  });

  it("refuses a proposal the gate refuses", () => {
    const partial = run(studio(), asked(0).ask, asked(0).answer).wb;
    expect(() => reduce(partial, propose())).toThrow(/topic-unanswered/);
    const rounds = run(studio(), ...ROUNDS_ACTIONS).wb;
    const wrong = { ...BRIEF, length: { value: "long" as const, decided: "user" as const } };
    expect(() => reduce(rounds, propose(wrong))).toThrow(/mismatch/);
  });

  it("refuses brief.approve unless the origin is the host", () => {
    const p = run(studio(), ...ROUNDS_ACTIONS, propose()).wb;
    const a: BurrowAction = { t: "brief.approve", version: 1 };
    expect(() => reduce(p, a)).toThrow(/host/);
    expect(() => reduce(p, a, { origin: "engine" })).toThrow(/host/);
    expect(reduce(p, a, { origin: "host" }).wb.brief?.approved).toBe(1);
  });

  it("approve with edits: a new customer version, edited fields decided by the user", () => {
    const p = run(studio(), ...ROUNDS_ACTIONS, propose()).wb;
    const { wb, events } = run(
      p,
      approve(1, {
        tone: { value: "Bright and brave.", decided: "user" },
        difficulty: { value: "hard", decided: "user" },
      }),
    );
    expect(wb.brief?.approved).toBe(2);
    const rec = wb.brief?.records.find((r) => r.version === 2) as BriefRecord;
    expect(rec).toMatchObject({
      status: "approved",
      by: "customer",
      editedFields: ["tone", "difficulty"],
    });
    expect(rec.brief.tone).toEqual({ value: "Bright and brave.", decided: "user" });
    expect(rec.brief.difficulty).toEqual({ value: "hard", decided: "user" });
    expect(rec.brief.coreLoop).toEqual(BRIEF.coreLoop);
    expect(wb.brief?.records.find((r) => r.version === 1)?.status).toBe("superseded");
    // The UI sees the edited record first (brief.approved carries only field names).
    expect(types(events)).toEqual(["brief.proposed", "brief.approved"]);
    expect(events[0]).toMatchObject({
      record: { version: 2, by: "customer" },
      diff: { from: 1, to: 2 },
    });
    expect(events[1]).toEqual({
      type: "brief.approved",
      version: 2,
      editedFields: ["tone", "difficulty"],
    });
    expectValidEvents(events);
  });

  it("refuses edits that break the schema, or name a slug or source never offered", () => {
    const p = run(studio(), ...ROUNDS_ACTIONS, propose()).wb;
    expect(() =>
      reduce(p, ...approve(1, { featured: { value: ["ghost-town"], decided: "user" } })),
    ).toThrow(/unknown-slug/);
    expect(() =>
      reduce(p, ...approve(1, { sound: { value: ["ai-audio"], decided: "user" } })),
    ).toThrow(/source-unavailable/);
  });

  it(`compacts to ${MAX_BRIEF_RECORDS} records, keeping the approved one and the latest proposal`, () => {
    let wb = run(studio(), ...ROUNDS_ACTIONS, propose(), approve(1)).wb;
    for (let i = 0; i < 30; i++) {
      wb = run(wb, propose({ ...BRIEF, title: `Lanternfall ${i + 2}` })).wb;
    }
    const versions = wb.brief?.records.map((r) => r.version) ?? [];
    expect(versions).toHaveLength(MAX_BRIEF_RECORDS);
    expect(versions).toContain(1);
    expect(wb.brief?.approved).toBe(1);
    expect(versions.at(-1)).toBe(31);
    expect(wb.brief?.nextVersion).toBe(32);
    // The oldest superseded proposals went first.
    expect(versions.slice(0, 3)).toEqual([1, 13, 14]);
    expect(wb.brief?.records.filter((r) => r.status === "proposed").map((r) => r.version)).toEqual([
      31,
    ]);

    // With edits, the user's approved version and the proposal it came from both stay.
    const edited = run(wb, approve(31, { title: "Lanternfall Final" })).wb;
    const kept = edited.brief?.records.map((r) => r.version) ?? [];
    expect(kept).toHaveLength(MAX_BRIEF_RECORDS);
    expect(kept).toEqual(expect.arrayContaining([31, 32]));
    expect(edited.brief?.approved).toBe(32);
  });

  it("replays to the same state", () => {
    const actions: [BurrowAction, Meta][] = [
      [asked(0).ask, {}],
      asked(0).answer,
      [asked(1).ask, {}],
      asked(1).answer,
      [propose(), { at: 1000 }],
      approve(1, { length: { value: "medium", decided: "user" } }),
    ];
    const records: JournalRecord[] = [
      {
        seq: 1,
        at: 0,
        a: {
          t: "build.start",
          buildId: "b-test",
          prompt: "p",
          config: makeConfig(),
        },
      },
      ...actions.map(([a, m], i) => ({
        seq: i + 2,
        at: m.at ?? 0,
        a,
        ...(m.origin ? { origin: m.origin } : {}),
      })),
    ];
    let live = reduce(makeWb(), (records[0] as { a: BurrowAction }).a, { seq: 1 }).wb;
    for (const r of records.slice(1))
      live = reduce(live, (r as { a: BurrowAction }).a, r as never).wb;
    expect(fold(records)).toEqual(live);
    expect(live.brief?.approved).toBe(2);
  });
});

describe("project.import", () => {
  const parentBrief: BriefRecord = {
    version: 4,
    brief: BRIEF,
    status: "approved",
    by: "director",
    at: "2026-12-01T10:00:00.000Z",
  };
  const importAction = (over: Partial<Extract<BurrowAction, { t: "project.import" }>> = {}) =>
    ({
      t: "project.import",
      from: { worldId: "sample-world", gameId: "parent-game" },
      files: [
        { path: "src/game/rules.ts", hash: h(1), bytes: 100 },
        { path: "lore/mira-vale.md", hash: h(2), bytes: 50 },
        { path: "design.md", hash: h(5), bytes: 200 },
      ],
      brief: parentBrief,
      design: DESIGN,
      game: GAME,
      ...over,
    }) as BurrowAction;

  it("imports files at version ≥ 1, the approved brief, design, game and importedFrom", () => {
    const { wb, events } = run(studio(), [importAction(), HOST]);
    expect(wb.version).toBe(1);
    const files = Object.values(wb.files ?? {});
    expect(files).toHaveLength(3);
    expect(files.every((f) => f.version >= 1 && f.by === "engine")).toBe(true);
    expect(wb.importedFrom).toEqual({ worldId: "sample-world", gameId: "parent-game" });
    expect(wb.brief).toEqual({
      records: [parentBrief],
      approved: 4,
      nextVersion: 5,
      roundsAtApproval: 0,
    });
    expect(wb.game).toEqual(GAME);
    expect(wb.design).toEqual(DESIGN);
    expect(types(events).filter((t) => t === "file.written")).toHaveLength(3);
    expect(types(events).slice(-4)).toEqual([
      "game.updated",
      "design.updated",
      "brief.proposed",
      "brief.approved",
    ]);
    expectValidEvents(events);
  });

  it("imports more than one commit's worth of files at one version", () => {
    const files = Array.from({ length: 450 }, (_, i) => ({
      path: `src/game/f${i}.ts`,
      hash: h(i + 1),
      bytes: 10,
    }));
    const { wb } = run(studio(), [importAction({ files }), HOST]);
    expect(Object.keys(wb.files ?? {})).toHaveLength(450);
    expect(wb.version).toBe(1);
    expect(new Set(Object.values(wb.files ?? {}).map((f) => f.version))).toEqual(new Set([1]));
  });

  it("never copies engine-owned files: the engine re-makes the kit, dist, brief.md and game.json", () => {
    for (const path of [
      "src/ce/index.ts",
      "SRC/CE/x.ts",
      "dist/game.js",
      "brief.md",
      "game.json",
    ]) {
      const a = importAction({ files: [{ path, hash: h(1), bytes: 10 }] });
      expect(() => reduce(studio(), a, HOST)).toThrow(/engine-owned/);
    }
  });

  it("only the host imports: a forged approved brief from the engine is refused", () => {
    expect(() => reduce(studio(), importAction())).toThrow(/not-host/);
    expect(() => reduce(studio(), importAction(), { origin: "engine" })).toThrow(/not-host/);
  });

  it("refuses an import after any design, game, message, build or proof record", () => {
    const before: BurrowAction[] = [
      { t: "design.set", design: DESIGN },
      { t: "game.write", game: GAME },
      { t: "message", msg: { from: "engine", to: "customer", kind: "say", text: "Hi." } },
      { t: "build.result", result: BuildResult.parse(fixture("build-result.json")) },
      { t: "proof.result", result: ProofResult.parse(fixture("proof-passed.json")) },
      { t: "gate.result", gate: "brief", atVersion: 0, passed: true },
    ];
    for (const a of before) {
      const wb = run(studio(), a).wb;
      expect(() => reduce(wb, importAction(), HOST)).toThrow(/first/);
    }
  });

  it("checks every imported path and the limits", () => {
    const bad = (path: string, bytes = 10) =>
      importAction({ files: [{ path, hash: h(1), bytes }] });
    expect(() => reduce(studio(), bad("src/game/package.json"), HOST)).toThrow(IllegalAction);
    expect(() => reduce(studio(), bad("src/game/x.js"), HOST)).toThrow(IllegalAction);
    expect(() => reduce(studio(), bad("../etc/passwd"), HOST)).toThrow(IllegalAction);
    expect(() => reduce(studio(), bad("src/game/big.ts", 600 * 1024), HOST)).toThrow(/too-large/);
    const dup = importAction({
      files: [
        { path: "src/Game/a.ts", hash: h(1), bytes: 1 },
        { path: "src/game/A.ts", hash: h(2), bytes: 1 },
      ],
    });
    expect(() => reduce(studio(), dup, HOST)).toThrow(/folded-duplicate|same file|spelling/);
    // A far-apart duplicate (another 200-write chunk) is caught too.
    const far = Array.from({ length: 250 }, (_, i) => ({
      path: i === 249 ? "src/game/F0.ts" : `src/game/f${i}.ts`,
      hash: h(i + 1),
      bytes: 1,
    }));
    expect(() => reduce(studio(), importAction({ files: far }), HOST)).toThrow(IllegalAction);
    const many = Array.from({ length: 2001 }, (_, i) => ({
      path: `src/game/f${i}.ts`,
      hash: h(i + 1),
      bytes: 1,
    }));
    expect(() => reduce(studio(), importAction({ files: many }), HOST)).toThrow(/too-many-files/);
  });

  it("is only the first action and takes an approved brief", () => {
    const afterRound = run(studio(), asked(0).ask).wb;
    expect(() => reduce(afterRound, importAction(), HOST)).toThrow(/first/);
    const twice = run(studio(), [importAction(), HOST]).wb;
    expect(() => reduce(twice, importAction(), HOST)).toThrow(/first/);
    expect(() =>
      reduce(studio(), importAction({ brief: { ...parentBrief, status: "proposed" } }), HOST),
    ).toThrow(/approved/);
  });

  it("the parent's brief answers every topic: a remix proposal needs no full rounds", () => {
    const imported = run(studio(), [importAction(), HOST]).wb;
    const { wb, events } = run(imported, propose({ ...BRIEF, pitch: "Mira runs again, faster." }));
    expect(wb.brief?.records.map((r) => [r.version, r.status])).toEqual([
      [4, "approved"],
      [5, "proposed"],
    ]);
    expect(events[0]).toMatchObject({ diff: { from: 4, to: 5 } });
    // An unasked field may not drift from the parent.
    const drift = {
      ...BRIEF,
      difficulty: { value: "hard" as const, decided: "director" as const },
    };
    expect(() => reduce(imported, propose(drift))).toThrow(/mismatch/);
  });

  describe("provenance (A4)", () => {
    const credits = fixture("provenance.json") as { files: AssetProvenance[] };
    const [cc0] = credits.files as [AssetProvenance];
    const sound = { path: cc0.path, hash: cc0.sha256, bytes: cc0.bytes };
    const withSound = (provenance: unknown[], files = [sound]) =>
      importAction({ files, provenance: provenance as AssetProvenance[] });

    it("carries the parent's provenance records into the workbench, and the credits file", () => {
      const creditsFile = { path: "sounds/CREDITS.json", hash: h(9), bytes: 400 };
      const { wb } = run(studio(), [withSound([cc0], [sound, creditsFile]), HOST]);
      expect(wb.provenance).toEqual([cc0]);
      expect(wb.files?.["sounds/credits.json"]?.by).toBe("engine");
      expect(run(studio(), [importAction(), HOST]).wb.provenance).toBeUndefined();
    });

    it("refuses a record that names no imported file with its hash", () => {
      expect(() => reduce(studio(), withSound([cc0], []), HOST)).toThrow(/no imported file/);
      const other = [{ ...sound, hash: h(7) }];
      expect(() => reduce(studio(), withSound([cc0], other), HOST)).toThrow(/no imported file/);
      const folded = [{ ...sound, path: "sounds/Coin-Pickup.ogg" }];
      expect(run(studio(), [withSound([cc0], folded), HOST]).wb.provenance).toEqual([cc0]);
    });

    it("refuses invalid records: a CC BY file without consent, duplicates, hostile shapes", () => {
      const { attribution: _a, ...approval } = credits.files[1]?.approval ?? {};
      const ccby = { ...credits.files[1], approval };
      for (const bad of [[ccby], [cc0, cc0], [null], [{ ...cc0, licence: "CC-BY-SA-4.0" }]]) {
        expect(() => reduce(studio(), withSound(bad), HOST)).toThrow(/provenance is not valid/);
      }
    });
  });
});

describe("bots never decide for the user", () => {
  it("an engine-origin answer is refused, so a brief cannot be proposed on it", () => {
    const wb = run(studio(), asked(0).ask).wb;
    const forged = asked(0).answer[0];
    expect(() => reduce(wb, forged)).toThrow(/not-host/);
    expect(() => reduce(wb, forged, { origin: "engine" })).toThrow(/not-host/);
    expect(() => reduce(wb, propose())).toThrow(/round-open/);
  });
});

describe("revisions after an approval", () => {
  const edited = () =>
    run(
      studio(),
      ...ROUNDS_ACTIONS,
      propose(),
      approve(1, { difficulty: { value: "hard", decided: "user" } }),
    ).wb;
  const hard = { ...BRIEF, difficulty: { value: "hard" as const, decided: "user" as const } };

  it("records how many rounds were answered at approval", () => {
    expect(edited().brief?.roundsAtApproval).toBe(2);
  });

  it("a re-proposal keeps the customer's edit; reverting it to the old answer is refused", () => {
    const wb = edited();
    const r = run(wb, propose({ ...hard, pitch: "Mira races the fog, and it is fast now." }));
    expect(r.wb.brief?.records.at(-1)).toMatchObject({ version: 3, status: "proposed" });
    expect(() => reduce(wb, propose(BRIEF))).toThrow(/mismatch/);
  });

  /** Rounds 1–2, v1 proposed, then round 3 answers difficulty while v1 still waits. */
  const answeredWhilePending = () => {
    const p = run(studio(), ...ROUNDS_ACTIONS, propose()).wb;
    const built = buildRound(p, { questions: [], cards: ["difficulty"] }, CTX);
    if (!built.ok) throw new Error("expected a round");
    return run(p, { t: "questions.ask", round: built.round }, [
      {
        t: "answers",
        round: 3,
        answers: [{ questionId: "card-difficulty", answer: { kind: "options", values: ["easy"] } }],
      },
      HOST,
    ]).wb;
  };
  const easy = { ...BRIEF, difficulty: { value: "easy" as const, decided: "user" as const } };

  it("a round answered while the approved proposal waited still counts", () => {
    const wb = run(answeredWhilePending(), approve(1)).wb;
    expect(wb.brief?.roundsAtApproval).toBe(2);
    expect(run(wb, propose(easy)).wb.brief?.records.at(-1)).toMatchObject({
      version: 2,
      status: "proposed",
    });
    expect(() => reduce(wb, propose(BRIEF))).toThrow(/mismatch/);
  });

  it("an edit at approval outranks an answer given before it", () => {
    const wb = run(
      answeredWhilePending(),
      approve(1, { difficulty: { value: "hard", decided: "user" } }),
    ).wb;
    expect(wb.brief).toMatchObject({ approved: 2, roundsAtApproval: 2, editsAt: 3 });
    expect(run(wb, propose(hard)).wb.brief?.records.at(-1)?.status).toBe("proposed");
    expect(() => reduce(wb, propose(easy))).toThrow(/mismatch/);
  });

  it("a later round's answer can still change a topic", () => {
    const wb = edited();
    const built = buildRound(wb, { questions: [], cards: ["difficulty"] }, CTX);
    if (!built.ok) throw new Error("expected a round");
    expect(built.round.n).toBe(3);
    const asked3 = run(wb, { t: "questions.ask", round: built.round }).wb;
    // No proposal while the round waits for answers.
    expect(() => reduce(asked3, propose(hard))).toThrow(/round-open/);
    const answered = run(asked3, [
      {
        t: "answers",
        round: 3,
        answers: [{ questionId: "card-difficulty", answer: { kind: "options", values: ["easy"] } }],
      },
      HOST,
    ]).wb;
    expect(run(answered, propose(easy)).wb.brief?.records.at(-1)?.status).toBe("proposed");
    expect(() => reduce(answered, propose(hard))).toThrow(/mismatch/);
  });
});

describe("completions of roles without write roots", () => {
  const critic = () =>
    makeOrder({
      id: "o-crit",
      botType: "critic",
      state: "running",
      attempt: 1,
    });
  const done = (
    extra: Partial<Extract<BurrowAction, { t: "order.complete" }>> = {},
  ): BurrowAction => ({
    t: "order.complete",
    orderId: "o-crit",
    writes: [],
    reads: [],
    costUsd: 0.1,
    ...extra,
  });
  const wb = () =>
    studio({ orders: { "o-crit": critic() }, bots: { "critic-1": makeBot({ type: "critic" }) } });

  it("needs a report or a noop", () => {
    expect(run(wb(), done()).wb.orders["o-crit"]?.reason).toMatch(/^empty-without-report/);
    expect(run(wb(), done({ report: { summary: "Fun." } })).wb.orders["o-crit"]?.state).toBe(
      "completed",
    );
    expect(run(wb(), done({ noop: "nothing to review" })).wb.orders["o-crit"]?.state).toBe(
      "completed",
    );
  });
});
