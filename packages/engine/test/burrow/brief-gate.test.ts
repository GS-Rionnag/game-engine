/**
 * WO12.B2: the pure brief gate (Phase N §2.3) — round and answer checks, `buildRound` from `AskStudio` + `CardContext`,
 * `canPropose` (one test per reason code), `canApprove` (host only, edits re-checked) and `pendingRevisionBlocksMakers`.
 */
import { readFileSync } from "node:fs";
import {
  type AskStudio,
  Brief,
  type BriefRecord,
  CardContext,
  QuestionRound,
  type StudioQuestion,
} from "@ce/contracts";
import { describe, expect, it } from "vitest";
import {
  answerProblems,
  approvedBrief,
  buildRound,
  canApprove,
  canPropose,
  mergeEdits,
  pendingRevisionBlocksMakers,
  roundProblems,
} from "../../src/burrow/brief-gate";
import type { Workbench } from "../../src/burrow/types";
import { makeConfig, makeWb } from "./helpers";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../../../contracts/fixtures/${name}`, import.meta.url), "utf8"));

const ROUNDS_FIXTURE = fixture("rounds.json") as { context: unknown; rounds: unknown[] };
const CTX = CardContext.parse(ROUNDS_FIXTURE.context);
const ROUNDS = ROUNDS_FIXTURE.rounds.map((r) => QuestionRound.parse(r));
const BRIEF = Brief.parse(fixture("brief.json"));

const codes = (rs: { code: string }[]) => rs.map((r) => r.code);

function record(version: number, status: BriefRecord["status"], brief = BRIEF): BriefRecord {
  return { version, brief, status, by: "director", at: "2026-12-06T10:00:00.000Z" };
}

function wbWith(over: Partial<Workbench> = {}): Workbench {
  return makeWb({ config: makeConfig(), questions: { rounds: ROUNDS }, ...over });
}

const free = (id: string, topic: StudioQuestion["topic"] = "other"): StudioQuestion => ({
  id,
  text: "Anything else?",
  topic,
  kind: "free",
  options: [],
  multi: null,
  allowText: true,
  allowYouDecide: true,
});

describe("buildRound", () => {
  it("builds cards from the CardContext: no ai-image without Codex, ai-audio xor internet by key", () => {
    const ask: AskStudio = {
      questions: [free("tone", "tone")],
      cards: ["art-source", "sound-source"],
    };
    const off = buildRound(makeWb(), ask, CTX);
    if (!off.ok) throw new Error(JSON.stringify(off.reasons));
    expect(off.round.n).toBe(1);
    expect(off.round.questions.map((q) => q.id)).toEqual([
      "tone",
      "card-art-source",
      "card-sound-source",
    ]);
    const values = (q?: StudioQuestion) => q?.options.map((o) => o.value);
    expect(values(off.round.questions[1])).toEqual(["code", "uploads"]);
    expect(values(off.round.questions[2])).toEqual(["procedural", "internet", "uploads", "none"]);

    const on = buildRound(makeWb(), ask, { ...CTX, codexSignedIn: true, aiAudioKeySet: true });
    if (!on.ok) throw new Error("expected a round");
    expect(values(on.round.questions[1])).toContain("ai-image");
    expect(values(on.round.questions[2])).toContain("ai-audio");
    expect(values(on.round.questions[2])).not.toContain("internet");
  });

  it("never offers you-decide on the engine card", () => {
    const r = buildRound(makeWb(), { questions: [], cards: ["engine"] }, CTX);
    if (!r.ok) throw new Error("expected a round");
    expect(r.round.questions[0]?.allowYouDecide).toBe(false);
  });

  it("numbers rounds after the asked ones and refuses while one is open", () => {
    const answered = buildRound(wbWith(), { questions: [free("more")], cards: [] }, CTX);
    expect(answered.ok && answered.round.n).toBe(3);
    const open = { ...ROUNDS[1], answers: undefined } as QuestionRound;
    const r = buildRound(
      wbWith({ questions: { rounds: [ROUNDS[0] as QuestionRound, open] } }),
      {
        questions: [free("more")],
        cards: [],
      },
      CTX,
    );
    expect(!r.ok && codes(r.reasons)).toEqual(["round-open"]);
  });

  it("refuses free ids starting card- and empty or oversized rounds", () => {
    const r = buildRound(makeWb(), { questions: [free("card-engine")], cards: [] }, CTX);
    expect(!r.ok && codes(r.reasons)).toContain("card-id");
    const empty = buildRound(makeWb(), { questions: [], cards: [] }, CTX);
    expect(!empty.ok && codes(empty.reasons)).toEqual(["invalid-round"]);
    const big = buildRound(
      makeWb(),
      {
        questions: [free("a"), free("b"), free("c"), free("d"), free("e")],
        cards: ["engine", "length", "difficulty", "controls"],
      },
      CTX,
    );
    expect(!big.ok && codes(big.reasons)).toEqual(["invalid-round"]);
  });

  it("refuses an invalid CardContext", () => {
    const r = buildRound(makeWb(), { questions: [], cards: ["featured"] }, {
      ...CTX,
      featuredCandidates: [],
    } as CardContext);
    expect(!r.ok && codes(r.reasons)).toEqual(["invalid-context"]);
  });
});

describe("roundProblems / answerProblems", () => {
  it("accepts the fixture's first round as round 1", () => {
    const { answers: _a, ...asked } = ROUNDS[0] as QuestionRound;
    expect(roundProblems(makeWb(), asked)).toEqual([]);
  });

  it("refuses a free id starting card-, a card under another id, answers, and a wrong n", () => {
    const { answers: _a, ...asked } = ROUNDS[0] as QuestionRound;
    const freeCard = { ...asked, questions: [free("card-tone", "tone")] };
    expect(codes(roundProblems(makeWb(), freeCard))).toEqual(["card-id"]);
    const misnamed = {
      ...asked,
      questions: asked.questions.map((q) => (q.id === "card-engine" ? { ...q, id: "engine" } : q)),
    };
    expect(codes(roundProblems(makeWb(), misnamed))).toEqual(["card-id"]);
    expect(codes(roundProblems(makeWb(), ROUNDS[0] as QuestionRound))).toEqual(["invalid-round"]);
    expect(codes(roundProblems(makeWb(), { ...asked, n: 2 }))).toEqual(["round-number"]);
  });

  it("checks answers against the open round's cards", () => {
    const open = { ...(ROUNDS[0] as QuestionRound), answers: undefined };
    const wb = wbWith({ questions: { rounds: [open] } });
    const answers = (ROUNDS[0] as QuestionRound).answers ?? [];
    expect(answerProblems(wb, 1, answers)).toEqual([]);
    const aiImage = answers.map((a) =>
      a.questionId === "card-art-source"
        ? { questionId: a.questionId, answer: { kind: "options" as const, values: ["ai-image"] } }
        : a,
    );
    expect(codes(answerProblems(wb, 1, aiImage))).toEqual(["invalid-answers"]);
    expect(codes(answerProblems(wb, 1, answers.slice(1)))).toEqual(["invalid-answers"]);
    expect(codes(answerProblems(wb, 2, answers))).toEqual(["no-round"]);
    expect(codes(answerProblems(wbWith(), 1, answers))).toEqual(["round-answered"]);
  });
});

describe("canPropose", () => {
  it("accepts the fixture brief for the fixture rounds", () => {
    expect(canPropose(wbWith(), BRIEF)).toEqual([]);
  });

  it("invalid-brief: a schema-invalid brief", () => {
    expect(codes(canPropose(wbWith(), { ...BRIEF, title: "TBD" }))).toEqual(["invalid-brief"]);
  });

  it("topic-unanswered: a required topic never answered", () => {
    const r = canPropose(wbWith({ questions: { rounds: [ROUNDS[0] as QuestionRound] } }), BRIEF);
    expect(codes(r)).toContain("topic-unanswered");
    expect(r.find((x) => x.code === "topic-unanswered")?.message).toMatch(/tone/);
    // No proposal while a round waits for answers.
    const open = { ...(ROUNDS[1] as QuestionRound), answers: undefined };
    const r2 = canPropose(
      wbWith({ questions: { rounds: [ROUNDS[0] as QuestionRound, open] } }),
      BRIEF,
    );
    expect(codes(r2)).toEqual(["round-open"]);
  });

  it("mismatch: an enum field differs from the answer, or a mark is wrong", () => {
    const hard = { ...BRIEF, length: { value: "long" as const, decided: "user" as const } };
    expect(codes(canPropose(wbWith(), hard))).toEqual(["mismatch"]);
    const marked = { ...BRIEF, tone: { ...BRIEF.tone, decided: "user" as const } };
    expect(codes(canPropose(wbWith(), marked))).toEqual(["mismatch"]);
  });

  it("unknown-slug: a featured or player slug no card offered", () => {
    // Featured left to the Director, who names a place no card offered.
    const rounds = ROUNDS.map((r) =>
      r.n === 2
        ? {
            ...r,
            answers: (r.answers ?? []).map((a) =>
              a.questionId === "card-featured"
                ? { ...a, answer: { kind: "you-decide" as const } }
                : a,
            ),
          }
        : r,
    );
    const ghost = {
      ...BRIEF,
      featured: { value: ["mira-vale", "ghost-town"], decided: "director" as const },
    };
    expect(codes(canPropose(wbWith({ questions: { rounds } }), ghost))).toEqual(["unknown-slug"]);
  });

  it("source-unavailable: a source the card did not offer", () => {
    // Art left to the Director, who picks ai-image although Codex was not signed in.
    const rounds = ROUNDS.map((r) =>
      r.n === 1
        ? {
            ...r,
            answers: (r.answers ?? []).map((a) =>
              a.questionId === "card-art-source"
                ? { ...a, answer: { kind: "you-decide" as const } }
                : a,
            ),
          }
        : r,
    );
    const ai = { ...BRIEF, art: { value: ["ai-image" as const], decided: "director" as const } };
    expect(codes(canPropose(wbWith({ questions: { rounds } }), ai))).toEqual([
      "source-unavailable",
    ]);
  });

  it("engine-not-user: the engine was not picked by the user", () => {
    const rounds = ROUNDS.map((r) =>
      r.n === 1
        ? {
            ...r,
            answers: (r.answers ?? []).map((a) =>
              a.questionId === "card-engine"
                ? { ...a, answer: { kind: "you-decide" as const } }
                : a,
            ),
          }
        : r,
    );
    expect(codes(canPropose(wbWith({ questions: { rounds } }), BRIEF))).toContain(
      "engine-not-user",
    );
  });

  it("a remix: the parent's approved brief answers every topic not re-asked", () => {
    const parent = record(7, "approved");
    const wb = makeWb({
      config: makeConfig(),
      importedFrom: { worldId: "sample-world", gameId: "parent-game" },
      brief: { records: [parent], approved: 7, nextVersion: 8 },
    });
    expect(canPropose(wb, BRIEF)).toEqual([]);
    // Without an approved brief the same workbench has no answers at all.
    const { brief: _b, ...plain } = wb;
    expect(codes(canPropose(plain, BRIEF))).toContain("topic-unanswered");
    // A remix may not silently change a field it did not re-ask.
    const changed = { ...BRIEF, engine: { value: "pixi" as const, decided: "user" as const } };
    expect(codes(canPropose(wb, changed))).toEqual(["mismatch"]);
  });
});

describe("canApprove", () => {
  const proposed = () => wbWith({ brief: { records: [record(1, "proposed")], nextVersion: 2 } });

  it("refuses anything but the host", () => {
    expect(codes(canApprove(proposed(), 1, undefined, undefined))).toEqual(["not-host"]);
    expect(codes(canApprove(proposed(), 1, undefined, "engine"))).toEqual(["not-host"]);
    expect(canApprove(proposed(), 1, undefined, "host")).toEqual([]);
  });

  it("approves only a pending proposal", () => {
    expect(codes(canApprove(proposed(), 2, undefined, "host"))).toEqual(["no-such-version"]);
    const done = wbWith({
      brief: { records: [record(1, "approved")], approved: 1, nextVersion: 2 },
    });
    expect(codes(canApprove(done, 1, undefined, "host"))).toEqual(["not-proposed"]);
  });

  it("re-checks edits: schema, slugs and sources, but not topic coverage", () => {
    const wb = proposed();
    expect(
      canApprove(wb, 1, { tone: { value: "Bright and loud.", decided: "user" } }, "host"),
    ).toEqual([]);
    expect(
      codes(canApprove(wb, 1, { tone: { value: "Bright", decided: "director" } } as never, "host")),
    ).toEqual(["invalid-edits"]);
    expect(
      codes(canApprove(wb, 1, { featured: { value: ["ghost-town"], decided: "user" } }, "host")),
    ).toEqual(["unknown-slug"]);
    expect(
      codes(canApprove(wb, 1, { art: { value: ["ai-image"], decided: "user" } }, "host")),
    ).toEqual(["source-unavailable"]);
    // Topic coverage is not re-run: a workbench whose rounds are gone still approves a valid edit.
    const bare = wbWith({ questions: { rounds: [] }, brief: wb.brief });
    expect(canApprove(bare, 1, { length: { value: "long", decided: "user" } }, "host")).toEqual([]);
  });

  it("mergeEdits marks the edited fields decided by the user", () => {
    const { brief, editedFields } = mergeEdits(BRIEF, {
      difficulty: { value: "hard", decided: "user" },
      title: "Lanternfall Rush",
    });
    expect(editedFields).toEqual(["title", "difficulty"]);
    expect(brief.difficulty).toEqual({ value: "hard", decided: "user" });
    expect(brief.tone.decided).toBe("director");
  });
});

describe("pendingRevisionBlocksMakers / approvedBrief", () => {
  it("is true while a proposal waits, false otherwise", () => {
    expect(pendingRevisionBlocksMakers(makeWb())).toBe(false);
    const approved = wbWith({
      brief: { records: [record(1, "approved")], approved: 1, nextVersion: 2 },
    });
    expect(pendingRevisionBlocksMakers(approved)).toBe(false);
    expect(approvedBrief(approved)?.version).toBe(1);
    const revising = wbWith({
      brief: {
        records: [record(1, "approved"), record(2, "proposed")],
        approved: 1,
        nextVersion: 3,
      },
    });
    expect(pendingRevisionBlocksMakers(revising)).toBe(true);
    expect(approvedBrief(revising)?.version).toBe(1);
  });
});
