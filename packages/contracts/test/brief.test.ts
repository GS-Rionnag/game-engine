import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  answerFits,
  BRIEF_FIELDS,
  BRIEF_MAX_BYTES,
  Brief,
  BriefDiff,
  BriefRecord,
  briefDiff,
  briefMatchesAnswers,
  buildEnumCard,
  CARD_CAPS,
  CardContext,
  ENUM_TOPICS,
  EnumTopic,
  FREE_TOPICS,
  isPlaceholder,
  Mismatch,
  NEW_PLAYER,
  QuestionRound,
  QuestionTopic,
  REQUIRED_TOPICS,
  ROUND_SIZE,
  renderBriefMd,
  StudioAnswer,
  StudioQuestion,
} from "../src/brief";
import * as contracts from "../src/index";
import { ENGINE_IDS } from "../src/project";

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), "utf8"));
}

const clone = <T>(v: T): T => structuredClone(v);
const BRIEF = Brief.parse(fixture("brief.json"));
const ROUNDS_FIXTURE = fixture("rounds.json") as { context: unknown; rounds: unknown[] };
const CTX = CardContext.parse(ROUNDS_FIXTURE.context);
const ROUNDS = ROUNDS_FIXTURE.rounds.map((r) => QuestionRound.parse(r));

const characters = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ slug: `hero-${i}`, name: `Hero ${i}` }));
const slugs = (n: number) => Array.from({ length: n }, (_, i) => `place-${i}`);
const ctxWith = (over: Partial<CardContext> = {}): CardContext => ({ ...CTX, ...over });
const values = (q: StudioQuestion) => q.options.map((o) => o.value);
const pick = (questionId: string, ...vals: string[]): StudioAnswer => ({
  questionId,
  answer: { kind: "options", values: vals },
});

/** A round answering one card. */
function round(n: number, q: StudioQuestion, a: StudioAnswer["answer"]): QuestionRound {
  return { n, questions: [q], answers: [{ questionId: q.id, answer: a }] };
}

const HOSTILE: unknown[] = [
  null,
  undefined,
  0,
  "x",
  [],
  {},
  { __proto__: { title: "x" } },
  { title: 5, engine: { value: "unity", decided: "user" } },
  { n: -1, questions: "q", answers: [null] },
  { n: 1, questions: [{}], answers: [{ questionId: 7 }] },
  { n: 1, questions: [null, { id: "a" }], answers: {} },
  {
    id: "a",
    text: "t",
    topic: "nope",
    kind: "enum",
    options: [{ value: "A" }],
    multi: { min: 9, max: 1 },
  },
  { id: "a", text: "t", topic: "engine", kind: "enum", options: null, multi: { min: "1" } },
  {
    version: 1,
    brief: null,
    status: "approved",
    by: "customer",
    at: "x",
    editedFields: ["nope", 1],
  },
  { codexSignedIn: 1, characters: [{ slug: "new" }, null], featuredCandidates: "a" },
  { ...clone(fixture("brief.json") as object), engine: null, art: { value: [1, 2] } },
];

describe("fixtures", () => {
  it("parse", () => {
    expect(Brief.safeParse(fixture("brief.json")).success).toBe(true);
    expect(ROUNDS).toHaveLength(2);
    expect(QuestionRound.array().safeParse(ROUNDS_FIXTURE.rounds).success).toBe(true);
  });

  it("the cards in the rounds fixture are exactly what the engine builds", () => {
    for (const r of ROUNDS) {
      for (const q of r.questions) {
        if (q.kind !== "free") {
          expect(q).toEqual(buildEnumCard(EnumTopic.parse(q.topic), CTX));
        }
      }
    }
  });

  it("the rounds cover every required topic and the brief matches them", () => {
    const topics = new Set(ROUNDS.flatMap((r) => r.questions.map((q) => q.topic)));
    expect([...REQUIRED_TOPICS].filter((t) => !topics.has(t))).toEqual([]);
    expect(briefMatchesAnswers(BRIEF, ROUNDS)).toEqual([]);
  });

  it("is exported from the package index", () => {
    expect(contracts.Brief).toBe(Brief);
    expect(contracts.ROUND_SIZE).toBe(ROUND_SIZE);
    expect(contracts.buildEnumCard).toBe(buildEnumCard);
  });
});

describe("topics and bounds", () => {
  it("required topics are every free and enum topic", () => {
    expect([...REQUIRED_TOPICS].sort()).toEqual([...FREE_TOPICS, ...ENUM_TOPICS].sort());
    expect(Object.keys(CARD_CAPS).sort()).toEqual([...QuestionTopic.options].sort());
  });

  it("CARD_CAPS are frozen at the designed values", () => {
    expect(CARD_CAPS.engine).toEqual({ options: 4, pick: 1 });
    expect(CARD_CAPS["art-source"]).toEqual({ options: 3, pick: 3 });
    expect(CARD_CAPS["sound-source"]).toEqual({ options: 4, pick: 3 });
    expect(CARD_CAPS.controls).toEqual({ options: 3, pick: 3 });
    expect(CARD_CAPS.length).toEqual({ options: 3, pick: 1 });
    expect(CARD_CAPS.difficulty).toEqual({ options: 3, pick: 1 });
    expect(CARD_CAPS["player-role"]).toEqual({ options: 61, pick: 1 });
    expect(CARD_CAPS.featured).toEqual({ options: 24, pick: 16 });
    for (const t of [...FREE_TOPICS, "other"] as const) {
      expect(CARD_CAPS[t]).toEqual({ options: 6, pick: 3 });
    }
  });

  it("ROUND_SIZE is the one round bound: 1..8 questions", () => {
    expect(ROUND_SIZE).toEqual({ min: 1, max: 8 });
    const q = ROUNDS[0]?.questions[1] as StudioQuestion;
    const many = (n: number) => Array.from({ length: n }, (_, i) => ({ ...q, id: `q-${i}` }));
    expect(QuestionRound.safeParse({ n: 1, questions: [] }).success).toBe(false);
    expect(QuestionRound.safeParse({ n: 1, questions: many(8) }).success).toBe(true);
    expect(QuestionRound.safeParse({ n: 1, questions: many(9) }).success).toBe(false);
    expect(QuestionRound.safeParse({ n: 0, questions: many(1) }).success).toBe(false);
  });
});

describe("buildEnumCard", () => {
  const all = (ctx: CardContext) => ENUM_TOPICS.map((t) => buildEnumCard(t, ctx));

  it("builds valid, deterministic cards with machine values", () => {
    for (const ctx of [CTX, ctxWith({ codexSignedIn: true, aiAudioKeySet: true })]) {
      for (const q of all(ctx)) {
        expect(StudioQuestion.safeParse(q).success, q.topic).toBe(true);
        expect(q.allowText).toBe(false);
        expect(q).toEqual(buildEnumCard(q.topic as EnumTopic, clone(ctx)));
      }
    }
  });

  it("the engine card lists the four engines, explained, and never offers you-decide", () => {
    const q = buildEnumCard("engine", CTX);
    expect(values(q).sort()).toEqual([...ENGINE_IDS].sort());
    expect(values(q)).toEqual(["phaser", "pixi", "canvas", "three"]);
    expect(q.allowYouDecide).toBe(false);
    expect(q.multi).toBeNull();
    for (const o of q.options) expect(o.explain).toMatch(o.value === "three" ? /^3D\./ : /^2D\./);
    expect(q.text).toMatch(/Phaser.*PixiJS.*Canvas.*2D.*Three\.js.*3D/);
    expect(
      StudioQuestion.safeParse({ ...q, allowYouDecide: true }).success,
      "a hand-written engine card may not offer you-decide",
    ).toBe(false);
  });

  it("offers ai-image only with a Codex sign-in", () => {
    expect(values(buildEnumCard("art-source", ctxWith({ codexSignedIn: false })))).toEqual([
      "code",
      "uploads",
    ]);
    expect(values(buildEnumCard("art-source", ctxWith({ codexSignedIn: true })))).toEqual([
      "code",
      "ai-image",
      "uploads",
    ]);
    expect(buildEnumCard("art-source", ctxWith({ codexSignedIn: false })).multi).toEqual({
      min: 1,
      max: 2,
    });
  });

  it("offers ai-audio only with an AI-audio key, and internet sounds only without one", () => {
    const off = buildEnumCard("sound-source", ctxWith({ aiAudioKeySet: false }));
    expect(values(off)).toEqual(["procedural", "internet", "uploads", "none"]);
    expect(off.recommended).toBe("procedural");
    expect(off.allowYouDecide).toBe(true);
    expect(off.multi).toEqual({ min: 1, max: 3 });
    const on = buildEnumCard("sound-source", ctxWith({ aiAudioKeySet: true }));
    expect(values(on)).toEqual(["procedural", "ai-audio", "uploads", "none"]);
    expect(on.recommended).toBe("procedural");
    expect(on.multi).toEqual({ min: 1, max: 3 });
    for (const q of [off, on]) {
      expect(q.options.length).toBeLessThanOrEqual(CARD_CAPS["sound-source"].options);
    }
  });

  it("player-role is a picker of the characters plus someone new", () => {
    const q = buildEnumCard("player-role", CTX);
    expect(q.kind).toBe("picker");
    expect(values(q)).toEqual(["mira-vale", "old-tock", NEW_PLAYER]);
    expect(q.options[0]?.label).toBe("Mira Vale");
    const full = buildEnumCard("player-role", ctxWith({ characters: characters(60) }));
    expect(full.options).toHaveLength(61);
    expect(StudioQuestion.safeParse(full).success).toBe(true);
    expect(CardContext.safeParse(ctxWith({ characters: characters(61) })).success).toBe(false);
  });

  it("featured is a picker of the candidates, up to 16 picks", () => {
    const q = buildEnumCard("featured", CTX);
    expect(q.kind).toBe("picker");
    expect(values(q)).toEqual(CTX.featuredCandidates);
    expect(q.options.map((o) => o.label)).toEqual([
      "Mira Vale",
      "Old Tock",
      "Lantern market",
      "Clockwork bridge",
    ]);
    expect(q.multi).toEqual({ min: 1, max: 4 });
    const full = buildEnumCard("featured", ctxWith({ featuredCandidates: slugs(24) }));
    expect(full.multi).toEqual({ min: 1, max: 16 });
    expect(StudioQuestion.safeParse(full).success).toBe(true);
    expect(CardContext.safeParse(ctxWith({ featuredCandidates: slugs(25) })).success).toBe(false);
    expect(CardContext.safeParse(ctxWith({ featuredCandidates: [] })).success).toBe(false);
  });

  it("CardContext refuses repeated slugs and a character called new", () => {
    expect(
      CardContext.safeParse(ctxWith({ characters: [...characters(2), ...characters(1)] })).success,
    ).toBe(false);
    expect(
      CardContext.safeParse(ctxWith({ characters: [{ slug: "new", name: "New" }] })).success,
    ).toBe(false);
    expect(CardContext.safeParse(ctxWith({ featuredCandidates: ["a", "a"] })).success).toBe(false);
    expect(CardContext.safeParse(ctxWith({ featuredCandidates: ["A"] })).success).toBe(false);
    expect(CardContext.safeParse(ctxWith({ featuredCandidates: ["a".repeat(65)] })).success).toBe(
      false,
    );
  });
});

describe("StudioQuestion caps and refines", () => {
  const opts = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ value: `o-${i}`, label: `O ${i}` }));
  const freeQ = (over: Record<string, unknown> = {}) => ({
    id: "q",
    text: "Anything else?",
    topic: "other",
    kind: "free",
    options: [],
    multi: null,
    allowText: true,
    allowYouDecide: true,
    ...over,
  });
  const ok = (v: unknown) => StudioQuestion.safeParse(v).success;

  it("caps options per topic", () => {
    for (const [topic, caps] of Object.entries(CARD_CAPS)) {
      const base = buildEnumCard(
        (ENUM_TOPICS as readonly string[]).includes(topic) ? (topic as EnumTopic) : "length",
        ctxWith({ characters: characters(60), featuredCandidates: slugs(24) }),
      );
      const kind = base.topic === topic ? base.kind : "free";
      const q = {
        ...base,
        topic,
        kind,
        allowText: kind === "free",
        allowYouDecide: topic !== "engine",
        recommended: undefined,
        multi: null,
      };
      expect(ok({ ...q, options: opts(caps.options) }), topic).toBe(true);
      expect(ok({ ...q, options: opts(caps.options + 1) }), topic).toBe(false);
      expect(
        ok({ ...q, options: opts(caps.options), multi: { min: 1, max: caps.pick } }),
        topic,
      ).toBe(true);
      expect(
        ok({ ...q, options: opts(caps.options), multi: { min: 1, max: caps.pick + 1 } }),
        topic,
      ).toBe(false);
    }
  });

  it("refuses repeated values, bad multi, unknown recommendations and mismatched kinds", () => {
    expect(ok(freeQ())).toBe(true);
    expect(ok(freeQ({ options: [...opts(2), ...opts(1)] }))).toBe(false);
    expect(ok(freeQ({ options: opts(3), multi: { min: 3, max: 2 } }))).toBe(false);
    expect(ok(freeQ({ options: opts(2), multi: { min: 1, max: 3 } }))).toBe(false);
    expect(ok(freeQ({ options: opts(2), recommended: "o-9" }))).toBe(false);
    expect(ok(freeQ({ options: opts(2), recommended: "o-1" }))).toBe(true);
    expect(ok(freeQ({ allowText: false }))).toBe(false);
    expect(ok(freeQ({ kind: "enum" }))).toBe(false);
    expect(ok(freeQ({ topic: "featured" }))).toBe(false);
    expect(ok(freeQ({ options: [{ value: "Not Machine", label: "x" }] }))).toBe(false);
    expect(ok({ ...buildEnumCard("controls", CTX), allowText: true })).toBe(false);
    expect(ok({ ...buildEnumCard("length", CTX), kind: "picker" })).toBe(false);
    expect(ok({ ...buildEnumCard("length", CTX), options: [] })).toBe(false);
    expect(ok({ ...buildEnumCard("length", CTX), extra: 1 })).toBe(false);
  });
});

describe("answerFits", () => {
  const controls = buildEnumCard("controls", CTX);
  const length = buildEnumCard("length", CTX);
  const sound = buildEnumCard("sound-source", ctxWith({ aiAudioKeySet: true }));
  const engine = buildEnumCard("engine", CTX);

  it("values must be distinct options, within multi (or exactly one)", () => {
    expect(answerFits(controls, pick(controls.id, "keyboard", "mouse"))).toBe(true);
    expect(answerFits(controls, pick(controls.id, "keyboard", "mouse", "gamepad"))).toBe(true);
    expect(answerFits(controls, pick(controls.id, "keyboard", "keyboard"))).toBe(false);
    expect(answerFits(controls, pick(controls.id, "touch"))).toBe(false);
    expect(answerFits(length, pick(length.id, "short"))).toBe(true);
    expect(answerFits(length, pick(length.id, "short", "long"))).toBe(false);
    expect(answerFits(length, pick("card-other", "short"))).toBe(false);
  });

  it("text and you-decide only where the card allows them", () => {
    expect(answerFits(length, { questionId: length.id, answer: { kind: "you-decide" } })).toBe(
      true,
    );
    expect(answerFits(engine, { questionId: engine.id, answer: { kind: "you-decide" } })).toBe(
      false,
    );
    expect(
      answerFits(engine, { questionId: engine.id, answer: { kind: "text", value: "Unity" } }),
    ).toBe(false);
    const free = ROUNDS[0]?.questions[1] as StudioQuestion;
    expect(answerFits(free, { questionId: free.id, answer: { kind: "text", value: "Jump" } })).toBe(
      true,
    );
  });

  it('"none" sound stands alone', () => {
    expect(answerFits(sound, pick(sound.id, "none"))).toBe(true);
    expect(answerFits(sound, pick(sound.id, "none", "procedural"))).toBe(false);
    expect(answerFits(sound, pick(sound.id, "procedural", "ai-audio", "uploads"))).toBe(true);
    expect(answerFits(sound, pick(sound.id, "procedural", "ai-audio", "uploads", "none"))).toBe(
      false,
    );
  });

  it("QuestionRound refuses answers that do not fit, repeat, or leave a question open", () => {
    const r = clone(ROUNDS[1]) as QuestionRound;
    expect(QuestionRound.safeParse(r).success).toBe(true);
    const bad = (mut: (x: QuestionRound) => void) => {
      const x = clone(r);
      mut(x);
      return QuestionRound.safeParse(x).success;
    };
    expect(bad((x) => x.answers?.pop())).toBe(false);
    expect(bad((x) => x.answers?.push(clone(x.answers[0]) as StudioAnswer))).toBe(false);
    expect(bad((x) => x.answers?.splice(1, 1, pick("card-length", "eternal")))).toBe(false);
    expect(bad((x) => x.answers?.splice(1, 1, pick("nope", "short")))).toBe(false);
    expect(bad((x) => x.questions.push(clone(x.questions[1]) as StudioQuestion))).toBe(false);
    expect(bad((x) => x.questions.push({ ...buildEnumCard("length", CTX), id: "again" }))).toBe(
      false,
    );
    expect(bad((x) => delete x.answers)).toBe(true);
  });
});

describe("Brief", () => {
  const ok = (v: unknown) => Brief.safeParse(v).success;
  const withField = (field: string, value: unknown) => ({ ...clone(BRIEF), [field]: value });

  it("rejects placeholders in every free-text field", () => {
    for (const p of [
      "tbd",
      "TBD",
      "  You Decide ",
      "todo",
      "?",
      "???",
      "To be decided.",
      "n/a",
      "-",
      // Whole words anywhere in the value.
      "TBD later",
      "TBD (after playtest)",
      "Jump over gaps, tba",
      "Boss fight: TBC.",
      "todo: write the loop",
      // A whole word "todo": write "to-do" instead.
      "A todo list game",
      // Spelled out with dots or spaces.
      "T.B.D.",
      "t.b.d",
      "t b d",
      "T. B. A.",
      "Ending: T.B.C.",
      // With a plural or possessive s.
      "tbd's",
      "TBDs for now",
      "the tba's",
      // Whole phrases, case/space/punctuation-insensitive.
      "Director's choice",
      "directors choice!",
      "Up to you",
      "Up to the Director",
      "Your call.",
      "undecided",
      "To be  confirmed",
      "Placeholder",
      "Lorem ipsum",
    ]) {
      expect(isPlaceholder(p), p).toBe(true);
      expect(ok(withField("title", p)), p).toBe(false);
      expect(ok(withField("pitch", p)), p).toBe(false);
      for (const f of ["coreLoop", "goal", "win", "lose", "tone"]) {
        expect(ok(withField(f, { value: p, decided: "director" })), `${f} ${p}`).toBe(false);
      }
      expect(
        ok(
          withField("controls", { value: { schemes: ["keyboard"], summary: p }, decided: "user" }),
        ),
      ).toBe(false);
      expect(
        ok(withField("playerRole", { value: { kind: "new", description: p }, decided: "user" })),
      ).toBe(false);
      expect(ok(withField("userNotes", [p]))).toBe(false);
    }
    for (const fine of [
      "Today",
      "To do or not to do",
      "Why?",
      "Tick off the todos before dawn.",
      "Plan the heist in Todoist.",
      "A to-do list game",
      "Tick the todos, then the todo's twin.",
      "Plan B: a U turn at the T junction.",
      "An A to Z of lanterns.",
      "The ghost answers your call when you ring the bell.",
      "Swap the placeholder sprites for lanterns.",
    ]) {
      expect(isPlaceholder(fine), fine).toBe(false);
      expect(ok(withField("goal", { value: fine, decided: "user" })), fine).toBe(true);
    }
  });

  it("rejects line breaks, control, bidi and zero-width characters in text", () => {
    expect(ok(withField("title", "Two\nlines"))).toBe(false);
    const hidden = [
      7, 0x2028, 0x2029, 0x200b, 0x200c, 0x200d, 0xfeff, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e,
      0x2066, 0x2067, 0x2068, 0x2069,
    ];
    for (const c of hidden) {
      const s = `A${String.fromCharCode(c)}B`;
      expect(ok(withField("pitch", s)), c.toString(16)).toBe(false);
      expect(ok(withField("tone", { value: s, decided: "user" })), c.toString(16)).toBe(false);
      expect(ok(withField("userNotes", [s])), c.toString(16)).toBe(false);
    }
    expect(ok(withField("pitch", `A${String.fromCharCode(0x2010)}B`)), "a hyphen is fine").toBe(
      true,
    );
  });

  it('a character cannot be called "new" (reserved for someone new)', () => {
    expect(
      ok(
        withField("playerRole", {
          value: { kind: "character", slug: NEW_PLAYER },
          decided: "user",
        }),
      ),
    ).toBe(false);
    expect(
      ok(withField("playerRole", { value: { kind: "character", slug: "newt" }, decided: "user" })),
    ).toBe(true);
  });

  it("the engine is always decided by the user", () => {
    expect(ok(withField("engine", { value: "phaser", decided: "director" }))).toBe(false);
    expect(ok(withField("engine", { value: "unity", decided: "user" }))).toBe(false);
  });

  it("checks lists: bounds, repeats, sound none alone", () => {
    expect(ok(withField("art", { value: ["code", "code"], decided: "user" }))).toBe(false);
    expect(ok(withField("art", { value: [], decided: "user" }))).toBe(false);
    expect(ok(withField("sound", { value: ["none", "procedural"], decided: "user" }))).toBe(false);
    expect(ok(withField("sound", { value: ["none"], decided: "user" }))).toBe(true);
    expect(ok(withField("featured", { value: slugs(16), decided: "user" }))).toBe(true);
    expect(ok(withField("featured", { value: slugs(17), decided: "user" }))).toBe(false);
    expect(ok(withField("featured", { value: ["a", "a"], decided: "user" }))).toBe(false);
    expect(ok(withField("userNotes", Array(13).fill("Note")))).toBe(false);
    expect(ok({ ...clone(BRIEF), extra: true })).toBe(false);
  });

  it("is at most 4 KiB serialised", () => {
    const big = withField(
      "userNotes",
      Array.from({ length: 12 }, (_, i) => `${i} ${"é".repeat(190)}`),
    );
    // Under 4096 characters, over 4096 UTF-8 bytes: the cap counts bytes.
    expect(JSON.stringify(big).length).toBeLessThan(BRIEF_MAX_BYTES);
    expect(new TextEncoder().encode(JSON.stringify(big)).length).toBeGreaterThan(BRIEF_MAX_BYTES);
    expect(ok(big)).toBe(false);
    expect(ok(withField("userNotes", ["Note one", "Note two"]))).toBe(true);
  });

  it("BriefRecord: edited fields only from the customer, and marked user", () => {
    const rec = {
      version: 2,
      brief: clone(BRIEF),
      status: "approved",
      by: "customer",
      at: "2026-12-06T10:00:00Z",
    };
    const okRec = (v: unknown) => BriefRecord.safeParse(v).success;
    expect(okRec(rec)).toBe(true);
    expect(okRec({ ...rec, editedFields: ["goal", "title"] })).toBe(true);
    expect(okRec({ ...rec, editedFields: ["tone"] })).toBe(false); // tone is the Director's
    expect(okRec({ ...rec, by: "director", editedFields: ["goal"] })).toBe(false);
    expect(okRec({ ...rec, editedFields: ["goal", "goal"] })).toBe(false);
    expect(okRec({ ...rec, editedFields: [] })).toBe(false);
    expect(okRec({ ...rec, version: 0 })).toBe(false);
  });
});

describe("briefMatchesAnswers", () => {
  const fields = (ms: Mismatch[]) => ms.map((m) => m.field);
  const withField = <K extends keyof Brief>(k: K, v: Brief[K]): Brief => ({
    ...clone(BRIEF),
    [k]: v,
  });

  it("flags a wrong engine, a wrong set, and wrong marks", () => {
    expect(
      fields(briefMatchesAnswers(withField("engine", { value: "three", decided: "user" }), ROUNDS)),
    ).toEqual(["engine"]);
    expect(
      fields(
        briefMatchesAnswers(
          withField("art", { value: ["code", "uploads"], decided: "user" }),
          ROUNDS,
        ),
      ),
    ).toEqual(["art"]);
    expect(
      fields(
        briefMatchesAnswers(
          withField("featured", {
            value: ["mira-vale", "lantern-market"].reverse(),
            decided: "user",
          }),
          ROUNDS,
        ),
      ),
      "sets, not order",
    ).toEqual([]);
    expect(
      fields(
        briefMatchesAnswers(
          withField("playerRole", {
            value: { kind: "new", description: "A lamplighter's cat." },
            decided: "user",
          }),
          ROUNDS,
        ),
      ),
    ).toEqual(["playerRole"]);
  });

  it('flags "director" without a you-decide, and "user" after one', () => {
    expect(
      fields(
        briefMatchesAnswers(withField("length", { value: "short", decided: "director" }), ROUNDS),
      ),
    ).toEqual(["length"]);
    expect(
      fields(
        briefMatchesAnswers(withField("goal", { ...BRIEF.goal, decided: "director" }), ROUNDS),
      ),
    ).toEqual(["goal"]);
    expect(
      fields(briefMatchesAnswers(withField("tone", { ...BRIEF.tone, decided: "user" }), ROUNDS)),
    ).toEqual(["tone"]);
    expect(
      fields(
        briefMatchesAnswers(
          withField("difficulty", { value: "hard", decided: "director" }),
          ROUNDS,
        ),
      ),
      "any concrete value after you-decide",
    ).toEqual([]);
    expect(
      fields(
        briefMatchesAnswers(withField("difficulty", { value: "hard", decided: "user" }), ROUNDS),
      ),
    ).toEqual(["difficulty"]);
  });

  it("flags missing topics", () => {
    const first = ROUNDS.slice(0, 1);
    expect(fields(briefMatchesAnswers(BRIEF, first))).toEqual([
      "tone",
      "length",
      "difficulty",
      "player-role",
      "featured",
    ]);
    const unanswered = ROUNDS.map((r, i) => (i === 1 ? { n: r.n, questions: r.questions } : r));
    expect(fields(briefMatchesAnswers(BRIEF, unanswered))).toContain("featured");
    expect(fields(briefMatchesAnswers(BRIEF, []))).toEqual([...REQUIRED_TOPICS]);
  });

  it("the latest round wins for a re-asked topic", () => {
    const card = buildEnumCard("length", CTX);
    const later = [...ROUNDS, round(3, card, { kind: "options", values: ["long"] })];
    expect(fields(briefMatchesAnswers(BRIEF, later))).toEqual(["length"]);
    expect(
      briefMatchesAnswers(withField("length", { value: "long", decided: "user" }), later),
    ).toEqual([]);
  });

  it("an engine answered with you-decide (hand-made card) is refused", () => {
    const card = { ...buildEnumCard("engine", CTX), allowYouDecide: true };
    const rounds = [...ROUNDS, round(3, card, { kind: "you-decide" })];
    expect(fields(briefMatchesAnswers(BRIEF, rounds))).toEqual(["engine"]);
  });

  it("remix: topics not re-asked are answered by the parent and keep its value and mark", () => {
    const parent = BRIEF;
    const engineCard = buildEnumCard("engine", CTX);
    const reask = [round(1, engineCard, { kind: "options", values: ["three"] })];
    const child = withField("engine", { value: "three", decided: "user" });
    expect(briefMatchesAnswers(child, reask, parent)).toEqual([]);
    expect(fields(briefMatchesAnswers(child, reask))).toHaveLength(REQUIRED_TOPICS.length - 1);
    const drifted = { ...child, art: { value: ["uploads" as const], decided: "user" as const } };
    expect(fields(briefMatchesAnswers(drifted, reask, parent))).toEqual(["art"]);
    const remarked = { ...child, tone: { ...child.tone, decided: "user" as const } };
    expect(fields(briefMatchesAnswers(remarked, reask, parent))).toEqual(["tone"]);
    expect(fields(briefMatchesAnswers(BRIEF, reask, parent))).toEqual(["engine"]);
  });

  it("mismatches are valid and bounded", () => {
    for (const m of briefMatchesAnswers(
      withField("engine", { value: "three", decided: "user" }),
      [],
    )) {
      expect(Mismatch.safeParse(m).success).toBe(true);
    }
  });
});

describe("briefDiff and renderBriefMd", () => {
  const edited: Brief = {
    ...clone(BRIEF),
    title: "Lanternfall Run: Fogbound",
    engine: { value: "three", decided: "user" },
    tone: { value: "Cosy and a little spooky, like a bedtime story.", decided: "user" },
    featured: { value: ["lantern-market"], decided: "director" },
  };

  it("lists changed fields in fixed order, mark changes included", () => {
    const d = briefDiff({ version: 1, brief: BRIEF }, { version: 2, brief: edited });
    expect(BriefDiff.safeParse(d).success).toBe(true);
    expect(d.changes.map((c) => c.field)).toEqual(["title", "tone", "engine", "featured"]);
    expect(d).toEqual(
      briefDiff({ version: 1, brief: clone(BRIEF) }, { version: 2, brief: clone(edited) }),
    );
    expect(d).toMatchInlineSnapshot(`
      {
        "changes": [
          {
            "after": "Lanternfall Run: Fogbound",
            "before": "Lanternfall Run",
            "field": "title",
          },
          {
            "after": "Cosy and a little spooky, like a bedtime story.",
            "before": "Cosy and a little spooky, like a bedtime story. (Director's choice)",
            "field": "tone",
          },
          {
            "after": "Three.js 0.187.0 (3D)",
            "before": "Phaser 4.2.1 (2D)",
            "field": "engine",
          },
          {
            "after": "lantern-market (Director's choice)",
            "before": "mira-vale, lantern-market",
            "field": "featured",
          },
        ],
        "from": 1,
        "to": 2,
      }
    `);
    expect(briefDiff({ version: 1, brief: BRIEF }, { version: 1, brief: BRIEF }).changes).toEqual(
      [],
    );
    expect(d.changes.every((c) => BRIEF_FIELDS.includes(c.field))).toBe(true);
  });

  it("renders stable Markdown with user text escaped", () => {
    const text = renderBriefMd(BRIEF);
    expect(renderBriefMd(clone(BRIEF))).toBe(text);
    expect(text).toMatchInlineSnapshot(`
      "# Lanternfall Run

      Mira dashes across the rooftops of Lanternfall to relight the lanterns before the fog swallows the market\\. One night, one run\\.

      ## Core loop

      Run along the rooftops, jump the gaps and touch each dark lantern to relight it before the fog rises\\.

      ## Goal

      Relight all seven lanterns of the night market\\.

      ## Win

      The seventh lantern is lit before the fog reaches the roofs\\.

      ## Lose

      Mira falls into the fog or the bell tower strikes midnight\\.

      ## Controls

      Keyboard\\: Arrow keys or A/D to run, Space to jump\\.

      ## Engine

      Phaser 4\\.2\\.1 \\(2D\\)

      ## Art

      Drawn in code

      ## Sound

      Made in code

      ## Length

      Short

      ## Difficulty

      Normal _\\(Director's choice\\)_

      ## Player

      Character mira\\-vale

      ## Featured

      - mira\\-vale
      - lantern\\-market

      ## Tone

      Cosy and a little spooky, like a bedtime story\\. _\\(Director's choice\\)_

      ## Your notes

      - Keep the fog purple\\.
      - No \\*enemies\\* \\- only the clock \\[really\\]\\.
      "
    `);
  });

  it("cannot inject HTML, headings or links", () => {
    const evil: Brief = {
      ...clone(BRIEF),
      title: "<script>alert(1)</script> # [x](javascript:alert(1))",
      userNotes: [
        "## Heading",
        "![img](https://example.test/x.png)",
        "<img src=x onerror=alert(1)>",
      ],
    };
    expect(Brief.safeParse(evil).success).toBe(true);
    const text = renderBriefMd(evil);
    expect(text).not.toMatch(/(^|[^\\])[<>]/);
    expect(text).not.toMatch(/(^|[^\\])\[/);
    expect(text).not.toMatch(/(^|[^\\])\]\(/);
    expect(text.split("\n").filter((l) => l.startsWith("#"))).toHaveLength(15);
  });
});

describe("hostile input", () => {
  it("never throws from any schema", () => {
    const schemas = [
      Brief,
      BriefRecord,
      QuestionRound,
      StudioQuestion,
      StudioAnswer,
      CardContext,
      BriefDiff,
      Mismatch,
    ];
    for (const s of schemas) {
      for (const v of HOSTILE) {
        expect(() => s.safeParse(v)).not.toThrow();
        expect(s.safeParse(v).success).toBe(false);
      }
    }
  });

  it("a round with broken questions and answers is refused without throwing", () => {
    const r = clone(ROUNDS[0]) as unknown as Record<string, unknown[]>;
    (r.questions as unknown[]).push({ id: "BAD", topic: "engine", options: [{}] });
    (r.answers as unknown[]).push({ questionId: "BAD", answer: { kind: "options", values: [] } });
    expect(() => QuestionRound.safeParse(r)).not.toThrow();
    expect(QuestionRound.safeParse(r).success).toBe(false);
  });
});
