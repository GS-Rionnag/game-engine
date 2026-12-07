import { z } from "zod";
import { DatasetSlug } from "./dataset";
import { ArtSource, ENGINE_IDS, ENGINE_PINS, EngineId, SoundSource } from "./project";

/**
 * Question rounds and the brief (S3 §4.2). The Director asks free questions; the engine builds the enum cards from a
 * `CardContext`, so their values are machine values and only offer sources that are really available. Everything here
 * may come from a bot or the renderer: strings and arrays are bounded, objects are strict, and the pure helpers below
 * are shared by the engine (brief gate) and the UI.
 */

/**
 * Cross-field refines run only on data that is otherwise valid: zod 4 still runs an object's refines after a field's
 * own (non-aborting) check failed.
 */
const ONLY_IF_VALID = {
  when: (payload: { issues: readonly unknown[] }) => payload.issues.length === 0,
};

function unique<T>(xs: readonly T[]): boolean {
  return new Set(xs).size === xs.length;
}

function sameSet<T>(a: readonly T[], b: readonly T[]): boolean {
  const sa = new Set(a);
  const sb = new Set(b);
  return sa.size === sb.size && [...sa].every((x) => sb.has(x));
}

// ── topics ─────────────────────────────────────────────────────────────────────

export const FREE_TOPICS = ["game-kind", "core-loop", "goal", "win-lose", "tone"] as const;
export const FreeTopic = z.enum(FREE_TOPICS);
export type FreeTopic = z.infer<typeof FreeTopic>;

export const ENUM_TOPICS = [
  "engine",
  "art-source",
  "sound-source",
  "controls",
  "length",
  "difficulty",
  "player-role",
  "featured",
] as const;
export const EnumTopic = z.enum(ENUM_TOPICS);
export type EnumTopic = z.infer<typeof EnumTopic>;

/** Every topic round one must cover before a brief may be proposed (in a remix the parent's brief covers the rest). */
export const REQUIRED_TOPICS = [...FREE_TOPICS, ...ENUM_TOPICS] as const;
export type RequiredTopic = (typeof REQUIRED_TOPICS)[number];

/** A question's topic: a required topic, or "other" for whatever a later round digs into. */
export const QuestionTopic = z.enum([...REQUIRED_TOPICS, "other"]);
export type QuestionTopic = z.infer<typeof QuestionTopic>;

/** Topics whose card is a searchable list in the UI. */
const PICKER_TOPICS: ReadonlySet<QuestionTopic> = new Set(["player-role", "featured"]);
const ENUM_TOPIC_SET: ReadonlySet<QuestionTopic> = new Set(ENUM_TOPICS);

/** Per-topic caps on a card's options and on how many a multi-select may pick. Frozen. */
export const CARD_CAPS = {
  engine: { options: 4, pick: 1 },
  "art-source": { options: 3, pick: 3 },
  "sound-source": { options: 4, pick: 3 },
  controls: { options: 3, pick: 3 },
  length: { options: 3, pick: 1 },
  difficulty: { options: 3, pick: 1 },
  /** ≤ 60 characters + "new". */
  "player-role": { options: 61, pick: 1 },
  /** = Brief.featured cap. */
  featured: { options: 24, pick: 16 },
  "game-kind": { options: 6, pick: 3 },
  "core-loop": { options: 6, pick: 3 },
  goal: { options: 6, pick: 3 },
  "win-lose": { options: 6, pick: 3 },
  tone: { options: 6, pick: 3 },
  other: { options: 6, pick: 3 },
} as const satisfies Record<QuestionTopic, { options: number; pick: number }>;

// ── cards ──────────────────────────────────────────────────────────────────────

/** A machine value on a card (and a dataset slug when the card lists world entities). */
export const OptionValue = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);
export type OptionValue = z.infer<typeof OptionValue>;

/** A dataset slug as the brief and cards carry it: bounded so it is also a valid `OptionValue`. */
export const EntitySlug = DatasetSlug.max(64);
export type EntitySlug = z.infer<typeof EntitySlug>;

/** The player-role card's value for "someone new" (never a character slug). */
export const NEW_PLAYER = "new";

export const CardContext = z
  .strictObject({
    codexSignedIn: z.boolean(),
    aiAudioKeySet: z.boolean(),
    characters: z
      .array(z.strictObject({ slug: EntitySlug, name: z.string().trim().min(1).max(80) }))
      .max(60),
    /** Never empty: a world always has someone or somewhere to feature, and a picker needs options. */
    featuredCandidates: z.array(EntitySlug).min(1).max(24),
  })
  .superRefine((c, ctx) => {
    const slugs = c.characters.map((ch) => ch.slug);
    if (!unique(slugs)) {
      ctx.addIssue({ code: "custom", path: ["characters"], message: "Character slugs repeat" });
    }
    if (slugs.includes(NEW_PLAYER)) {
      ctx.addIssue({
        code: "custom",
        path: ["characters"],
        message: `"${NEW_PLAYER}" is reserved for someone new`,
      });
    }
    if (!unique(c.featuredCandidates)) {
      ctx.addIssue({ code: "custom", path: ["featuredCandidates"], message: "Slugs repeat" });
    }
  }, ONLY_IF_VALID);
export type CardContext = z.infer<typeof CardContext>;

export const Option = z.strictObject({
  value: OptionValue,
  label: z.string().min(1).max(80),
  explain: z.string().min(1).max(300).optional(),
});
export type Option = z.infer<typeof Option>;

export const QuestionId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/);
export type QuestionId = z.infer<typeof QuestionId>;

export const QuestionKind = z.enum(["free", "enum", "picker"]);
export type QuestionKind = z.infer<typeof QuestionKind>;

/** The kind a topic's question must be: picker for player-role/featured, enum for other enum topics, else free. */
function kindFor(topic: QuestionTopic): QuestionKind {
  if (PICKER_TOPICS.has(topic)) return "picker";
  return ENUM_TOPIC_SET.has(topic) ? "enum" : "free";
}

export const StudioQuestion = z
  .strictObject({
    id: QuestionId,
    text: z.string().min(1).max(300),
    topic: QuestionTopic,
    kind: QuestionKind,
    options: z.array(Option).max(61),
    /** null = pick exactly one (when there are options). */
    multi: z.strictObject({ min: z.int().min(1).max(16), max: z.int().min(1).max(16) }).nullable(),
    allowText: z.boolean(),
    allowYouDecide: z.boolean(),
    recommended: OptionValue.optional(),
  })
  .superRefine((q, ctx) => {
    const caps = CARD_CAPS[q.topic];
    const values = q.options.map((o) => o.value);
    if (q.kind !== kindFor(q.topic)) {
      ctx.addIssue({
        code: "custom",
        path: ["kind"],
        message: `A ${q.topic} question is a ${kindFor(q.topic)} card`,
      });
    }
    if (q.options.length > caps.options) {
      ctx.addIssue({
        code: "custom",
        path: ["options"],
        message: `A ${q.topic} card has at most ${caps.options} options`,
      });
    }
    if (!unique(values)) {
      ctx.addIssue({ code: "custom", path: ["options"], message: "Option values repeat" });
    }
    if (q.multi) {
      if (q.multi.min > q.multi.max) {
        ctx.addIssue({ code: "custom", path: ["multi"], message: "multi.min is above multi.max" });
      }
      if (q.multi.max > caps.pick) {
        ctx.addIssue({
          code: "custom",
          path: ["multi", "max"],
          message: `A ${q.topic} card picks at most ${caps.pick}`,
        });
      }
      if (q.multi.max > q.options.length) {
        ctx.addIssue({
          code: "custom",
          path: ["multi", "max"],
          message: "multi.max is above the number of options",
        });
      }
    }
    if (q.kind !== "free") {
      if (q.options.length === 0) {
        ctx.addIssue({ code: "custom", path: ["options"], message: "A card needs options" });
      }
      if (q.allowText) {
        ctx.addIssue({
          code: "custom",
          path: ["allowText"],
          message: "Cards take machine values, not text",
        });
      }
    } else if (q.options.length === 0 && !q.allowText) {
      ctx.addIssue({
        code: "custom",
        path: ["allowText"],
        message: "A free question without options must allow text",
      });
    }
    if (q.topic === "engine" && q.allowYouDecide) {
      ctx.addIssue({
        code: "custom",
        path: ["allowYouDecide"],
        message: "The user picks the engine",
      });
    }
    if (q.recommended !== undefined && !values.includes(q.recommended)) {
      ctx.addIssue({
        code: "custom",
        path: ["recommended"],
        message: "The recommended value is not an option",
      });
    }
  }, ONLY_IF_VALID);
export type StudioQuestion = z.infer<typeof StudioQuestion>;

export const StudioAnswer = z.strictObject({
  questionId: QuestionId,
  answer: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("options"), values: z.array(OptionValue).min(1).max(16) }),
    z.strictObject({ kind: z.literal("text"), value: z.string().trim().min(1).max(500) }),
    z.strictObject({ kind: z.literal("you-decide") }),
  ]),
});
export type StudioAnswer = z.infer<typeof StudioAnswer>;

/**
 * Whether an answer fits its card: the ids match; picked values are distinct options and their count is within the
 * card's `multi` (or exactly one); text and "you decide" only where the card allows them. Never throws.
 */
export function answerFits(question: StudioQuestion, answer: StudioAnswer): boolean {
  if (answer.questionId !== question.id) return false;
  const a = answer.answer;
  switch (a.kind) {
    case "text":
      return question.allowText;
    case "you-decide":
      return question.allowYouDecide;
    case "options": {
      const values = question.options.map((o) => o.value);
      if (!unique(a.values) || !a.values.every((v) => values.includes(v))) return false;
      const { min, max } = question.multi ?? { min: 1, max: 1 };
      if (a.values.length < min || a.values.length > max) return false;
      // Mirrors the brief: no sound stands alone.
      return !(
        question.topic === "sound-source" &&
        a.values.includes("none") &&
        a.values.length > 1
      );
    }
    default:
      return false;
  }
}

/** The one bound on questions per round: `DirectorTurn.ask`, `questions.asked` and `submitAnswers` all use it. */
export const ROUND_SIZE = { min: 1, max: 8 } as const;

export const QuestionRound = z
  .strictObject({
    n: z.int().min(1).max(999),
    questions: z.array(StudioQuestion).min(ROUND_SIZE.min).max(ROUND_SIZE.max),
    /** Present once the round is answered: one fitting answer per question. */
    answers: z.array(StudioAnswer).max(ROUND_SIZE.max).optional(),
  })
  .superRefine((r, ctx) => {
    const ids = r.questions.map((q) => q.id);
    if (!unique(ids)) {
      ctx.addIssue({ code: "custom", path: ["questions"], message: "Question ids repeat" });
    }
    const cards = r.questions.filter((q) => q.kind !== "free").map((q) => q.topic);
    if (!unique(cards)) {
      ctx.addIssue({ code: "custom", path: ["questions"], message: "A card topic repeats" });
    }
    if (!r.answers) return;
    const answered = new Set<string>();
    for (const [i, a] of r.answers.entries()) {
      const q = r.questions.find((x) => x.id === a.questionId);
      if (!q) {
        ctx.addIssue({ code: "custom", path: ["answers", i], message: "No such question" });
      } else if (answered.has(a.questionId)) {
        ctx.addIssue({ code: "custom", path: ["answers", i], message: "Answered twice" });
      } else if (!answerFits(q, a)) {
        ctx.addIssue({
          code: "custom",
          path: ["answers", i],
          message: "The answer does not fit the card",
        });
      }
      answered.add(a.questionId);
    }
    for (const id of ids) {
      if (!answered.has(id)) {
        ctx.addIssue({ code: "custom", path: ["answers"], message: `"${id}" is not answered` });
      }
    }
  }, ONLY_IF_VALID);
export type QuestionRound = z.infer<typeof QuestionRound>;

// ── building enum cards ────────────────────────────────────────────────────────

const ENGINE_LABELS: Readonly<Record<EngineId, string>> = {
  phaser: "Phaser",
  pixi: "PixiJS",
  three: "Three.js",
  canvas: "Canvas",
};

const ENGINE_EXPLAIN: Readonly<Record<EngineId, string>> = {
  phaser:
    "2D. A complete game framework with sprites, levels, physics and input built in. A safe choice for platformers, top-down and arcade games.",
  pixi: "2D. A fast drawing engine for sprites and effects; the team writes more of the game rules itself. Good for card, puzzle and very visual games.",
  canvas:
    "2D. The browser's plain drawing surface with no framework: small and simple, best for tiny arcade or puzzle games.",
  three:
    "3D. Real-time 3D scenes with a camera, lights and models. Pick it for a 3D game; it takes longer to build.",
};

const ART_OPTIONS: Readonly<Record<ArtSource, Option>> = {
  code: {
    value: "code",
    label: "Drawn in code",
    explain: "Shapes, pixel art and effects the team draws in code.",
  },
  "ai-image": {
    value: "ai-image",
    label: "AI images",
    explain: "Pictures generated with your Codex account.",
  },
  uploads: { value: "uploads", label: "Your images", explain: "Pictures you add yourself." },
};

const SOUND_OPTIONS: Readonly<Record<SoundSource, Option>> = {
  procedural: {
    value: "procedural",
    label: "Made in code",
    explain: "Sound effects and music synthesised in code.",
  },
  "ai-audio": {
    value: "ai-audio",
    label: "AI audio",
    explain: "Sounds generated with your audio provider key.",
  },
  internet: {
    value: "internet",
    label: "Free sounds online",
    explain:
      "Free public-domain (CC0) sound effects and music the app downloads for this game, with each file's source and licence kept in the game's credits.",
  },
  uploads: { value: "uploads", label: "Your sounds", explain: "Sound files you add yourself." },
  none: { value: "none", label: "No sound", explain: "A silent game." },
};

/** A readable label for a slug the context does not name: "lantern-market" → "Lantern market". */
function slugLabel(slug: string): string {
  const words = slug.replace(/-+/g, " ").trim();
  return (words.charAt(0).toUpperCase() + words.slice(1)).slice(0, 80) || slug;
}

function card(
  topic: EnumTopic,
  text: string,
  options: Option[],
  more: Partial<Pick<StudioQuestion, "multi" | "allowYouDecide" | "recommended">> = {},
): StudioQuestion {
  const q: StudioQuestion = {
    id: `card-${topic}`,
    text,
    topic,
    kind: kindFor(topic),
    options,
    multi: more.multi ?? null,
    allowText: false,
    allowYouDecide: more.allowYouDecide ?? true,
  };
  if (more.recommended !== undefined) q.recommended = more.recommended;
  return q;
}

function multiUpTo(topic: EnumTopic, count: number): { min: number; max: number } {
  return { min: 1, max: Math.max(1, Math.min(CARD_CAPS[topic].pick, count)) };
}

/**
 * The engine-built card for an enum topic: deterministic for a given context, machine values only. "ai-image" is
 * offered only with a Codex sign-in; "ai-audio" only with an AI-audio key and "internet" only without one. The engine
 * card never offers "you decide". Validate `ctx` with `CardContext` first.
 */
export function buildEnumCard(topic: EnumTopic, ctx: CardContext): StudioQuestion {
  switch (topic) {
    case "engine": {
      const order = [
        ...ENGINE_IDS.filter((e) => ENGINE_PINS[e].dims === "2d"),
        ...ENGINE_IDS.filter((e) => ENGINE_PINS[e].dims === "3d"),
      ];
      return card(
        topic,
        "Which engine should the team build on? Phaser, PixiJS and Canvas make 2D games; Three.js makes 3D games.",
        order.map((e) => ({ value: e, label: ENGINE_LABELS[e], explain: ENGINE_EXPLAIN[e] })),
        { allowYouDecide: false },
      );
    }
    case "art-source": {
      const sources = ArtSource.options.filter((s) => s !== "ai-image" || ctx.codexSignedIn);
      return card(
        topic,
        "Where should the game's art come from?",
        sources.map((s) => ART_OPTIONS[s]),
        { multi: multiUpTo(topic, sources.length), recommended: "code" },
      );
    }
    case "sound-source": {
      const sources = SoundSource.options.filter((s) =>
        s === "ai-audio" ? ctx.aiAudioKeySet : s === "internet" ? !ctx.aiAudioKeySet : true,
      );
      return card(
        topic,
        "Where should the game's sound come from?",
        sources.map((s) => SOUND_OPTIONS[s]),
        { multi: multiUpTo(topic, sources.length), recommended: "procedural" },
      );
    }
    case "controls":
      return card(
        topic,
        "How will people play it?",
        [
          { value: "keyboard", label: "Keyboard" },
          { value: "mouse", label: "Mouse" },
          { value: "gamepad", label: "Gamepad" },
        ],
        { multi: multiUpTo(topic, 3), recommended: "keyboard" },
      );
    case "length":
      return card(
        topic,
        "How long should one play-through take?",
        [
          { value: "short", label: "Short", explain: "A few minutes." },
          { value: "medium", label: "Medium", explain: "Around ten to fifteen minutes." },
          { value: "long", label: "Long", explain: "Half an hour or more." },
        ],
        { recommended: "short" },
      );
    case "difficulty":
      return card(
        topic,
        "How hard should it be?",
        [
          { value: "easy", label: "Easy" },
          { value: "normal", label: "Normal" },
          { value: "hard", label: "Hard" },
        ],
        { recommended: "normal" },
      );
    case "player-role":
      return card(topic, "Who does the player play?", [
        ...ctx.characters.map((c) => ({ value: c.slug, label: c.name })),
        { value: NEW_PLAYER, label: "Someone new", explain: "A new character made for this game." },
      ]);
    case "featured": {
      const names = new Map(ctx.characters.map((c) => [c.slug, c.name]));
      return card(
        topic,
        "Which characters and places should the game feature?",
        ctx.featuredCandidates.map((s) => ({ value: s, label: names.get(s) ?? slugLabel(s) })),
        { multi: multiUpTo(topic, ctx.featuredCandidates.length) },
      );
    }
  }
}

// ── the brief ──────────────────────────────────────────────────────────────────

/** Whole values that only stand in for a decision, in `normalizePhrase` form. */
const PLACEHOLDERS: ReadonlySet<string> = new Set([
  "to do",
  "to be decided",
  "to be determined",
  "to be confirmed",
  "you decide",
  "director decides",
  "directors choice",
  "up to you",
  "up to the director",
  "your call",
  "undecided",
  "placeholder",
  "lorem ipsum",
  "n a",
  "none yet",
]);

/**
 * Placeholder words refused anywhere in a value, as whole words: tbd/tba/tbc (also "tbd's", "tbds") and todo. Whole
 * words only, so "todos" and "Todoist" pass. Note "a todo list game" is refused (the word "todo") while "a to-do list
 * game" passes ("to do" is refused only as the whole value): write it hyphenated.
 */
const PLACEHOLDER_WORDS = /(^| )(tb[dac]s?|todo)( |$)/;

/** Joins runs of two or more single letters into one word, so "t b d" (from "T.B.D." or "t b d") reads "tbd". */
function joinSpelledWords(words: string): string {
  return words.replace(/(?<=^| )\p{L}(?: \p{L})+(?= |$)/gu, (run) => run.replace(/ /g, ""));
}

/** Lowercase words only: apostrophes dropped, every other non-letter/digit run becomes one space. */
function normalizePhrase(text: string): string {
  return text
    .toLowerCase()
    .replace(/['’`]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * True for a value that only stands in for a decision: empty or punctuation only, a placeholder phrase ("You decide",
 * "Director's choice", "Up to you!" … case/space/punctuation-insensitive), or any whole word tbd/tba/tbc/todo, also
 * spelled out ("T.B.D.", "t b d", "T. B. A.").
 */
export function isPlaceholder(text: string): boolean {
  const t = normalizePhrase(text);
  return t === "" || PLACEHOLDERS.has(t) || PLACEHOLDER_WORDS.test(joinSpelledWords(t));
}

/**
 * Control characters, line breaks, the Unicode line/paragraph separators, bidi controls (U+202A–U+202E,
 * U+2066–U+2069) and zero-width characters (U+200B–U+200D, U+FEFF).
 */
function hasControl(s: string): boolean {
  for (const ch of s) {
    const c = ch.codePointAt(0) ?? 0;
    if (
      c < 0x20 ||
      (c >= 0x7f && c <= 0x9f) ||
      (c >= 0x200b && c <= 0x200d) ||
      c === 0x2028 ||
      c === 0x2029 ||
      (c >= 0x202a && c <= 0x202e) ||
      (c >= 0x2066 && c <= 0x2069) ||
      c === 0xfeff
    ) {
      return true;
    }
  }
  return false;
}

/** One line of concrete text: no control characters or line breaks, no placeholder. */
function briefText(max: number) {
  return z
    .string()
    .min(1)
    .max(max)
    .refine((s) => !hasControl(s), { message: "One line of text, no control characters" })
    .refine((s) => !isPlaceholder(s), { message: "A concrete value, not a placeholder" });
}

export const Decided = z.enum(["user", "director"]);
export type Decided = z.infer<typeof Decided>;

export function Field<T extends z.ZodType>(value: T) {
  return z.strictObject({ value, decided: Decided });
}
export type Field<T> = { value: T; decided: Decided };

export const ControlScheme = z.enum(["keyboard", "mouse", "gamepad"]);
export type ControlScheme = z.infer<typeof ControlScheme>;
export const GameLength = z.enum(["short", "medium", "long"]);
export type GameLength = z.infer<typeof GameLength>;
export const Difficulty = z.enum(["easy", "normal", "hard"]);
export type Difficulty = z.infer<typeof Difficulty>;

export const PlayerRole = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("character"),
    slug: EntitySlug.refine((s) => s !== NEW_PLAYER, {
      message: `"${NEW_PLAYER}" is reserved for someone new`,
    }),
  }),
  z.strictObject({ kind: z.literal("new"), description: briefText(200) }),
]);
export type PlayerRole = z.infer<typeof PlayerRole>;

/** Serialised (JSON, UTF-8) size limit of a brief. */
export const BRIEF_MAX_BYTES = 4096;

/** The UTF-8 length of `s` in bytes (one definition for every contract size rule). */
export function utf8Bytes(s: string): number {
  let n = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0) ?? 0;
    n += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
  }
  return n;
}

const BRIEF_SHAPE = {
  title: briefText(80),
  pitch: briefText(300),
  coreLoop: Field(briefText(400)),
  goal: Field(briefText(300)),
  win: Field(briefText(300)),
  lose: Field(briefText(300)),
  tone: Field(briefText(200)),
  /** Always decided by the user. */
  engine: Field(EngineId),
  art: Field(z.array(ArtSource).min(1).max(3)),
  sound: Field(z.array(SoundSource).min(1).max(3)),
  controls: Field(
    z.strictObject({ schemes: z.array(ControlScheme).min(1).max(3), summary: briefText(300) }),
  ),
  length: Field(GameLength),
  difficulty: Field(Difficulty),
  playerRole: Field(PlayerRole),
  featured: Field(z.array(EntitySlug).max(16)),
  userNotes: z.array(briefText(200)).max(12),
};

/** The brief's fields in their fixed order (diffs and rendering use it). */
export const BRIEF_FIELDS = Object.keys(BRIEF_SHAPE) as (keyof typeof BRIEF_SHAPE)[];
export const BriefField = z.enum(BRIEF_FIELDS as [keyof typeof BRIEF_SHAPE]);
export type BriefField = z.infer<typeof BriefField>;

export const Brief = z.strictObject(BRIEF_SHAPE).superRefine((b, ctx) => {
  if (b.engine.decided !== "user") {
    ctx.addIssue({
      code: "custom",
      path: ["engine", "decided"],
      message: "The user picks the engine",
    });
  }
  const lists = [
    ["art", b.art.value],
    ["sound", b.sound.value],
    ["controls", b.controls.value.schemes],
    ["featured", b.featured.value],
  ] as const;
  for (const [field, list] of lists) {
    if (!unique<string>(list)) {
      ctx.addIssue({ code: "custom", path: [field, "value"], message: "Values repeat" });
    }
  }
  if (b.sound.value.includes("none") && b.sound.value.length > 1) {
    ctx.addIssue({ code: "custom", path: ["sound", "value"], message: '"none" stands alone' });
  }
  if (utf8Bytes(JSON.stringify(b)) > BRIEF_MAX_BYTES) {
    ctx.addIssue({
      code: "custom",
      path: [],
      message: `A brief is at most ${BRIEF_MAX_BYTES} bytes`,
    });
  }
}, ONLY_IF_VALID);
export type Brief = z.infer<typeof Brief>;

/** Brief fields that carry a `decided` mark. */
type DecidedField = Exclude<BriefField, "title" | "pitch" | "userNotes">;

export const BriefRecord = z
  .strictObject({
    version: z.int().min(1).max(9999),
    brief: Brief,
    status: z.enum(["proposed", "approved", "superseded"]),
    by: z.enum(["director", "customer", "engine"]),
    at: z.iso.datetime(),
    /** "Approve with edits": the fields the customer changed; each one becomes `decided: "user"`. */
    editedFields: z.array(BriefField).min(1).max(BRIEF_FIELDS.length).optional(),
  })
  .superRefine((r, ctx) => {
    if (!r.editedFields) return;
    if (r.by !== "customer") {
      ctx.addIssue({
        code: "custom",
        path: ["editedFields"],
        message: "Only the customer's edits list edited fields",
      });
    }
    if (!unique(r.editedFields)) {
      ctx.addIssue({ code: "custom", path: ["editedFields"], message: "Fields repeat" });
    }
    for (const f of r.editedFields) {
      if (f === "title" || f === "pitch" || f === "userNotes") continue;
      if (r.brief[f].decided !== "user") {
        ctx.addIssue({
          code: "custom",
          path: ["brief", f, "decided"],
          message: "An edited field is decided by the user",
        });
      }
    }
  }, ONLY_IF_VALID);
export type BriefRecord = z.infer<typeof BriefRecord>;

// ── checking a brief against the answers ───────────────────────────────────────

export const Mismatch = z.strictObject({
  field: z.enum([...new Set<string>([...BRIEF_FIELDS, ...REQUIRED_TOPICS])] as [string]),
  reason: z.string().min(1).max(200),
});
export type Mismatch = { field: BriefField | RequiredTopic; reason: string };

/** Brief fields each free topic fills (game-kind fills the title and pitch, which carry no mark). */
const FREE_TOPIC_FIELDS: Readonly<Record<FreeTopic, readonly DecidedField[]>> = {
  "game-kind": [],
  "core-loop": ["coreLoop"],
  goal: ["goal"],
  "win-lose": ["win", "lose"],
  tone: ["tone"],
};

const ENUM_TOPIC_FIELD: Readonly<Record<EnumTopic, DecidedField>> = {
  engine: "engine",
  "art-source": "art",
  "sound-source": "sound",
  controls: "controls",
  length: "length",
  difficulty: "difficulty",
  "player-role": "playerRole",
  featured: "featured",
};

/** The values of an enum field, as a card would carry them. */
function enumValues(b: Brief, topic: EnumTopic): string[] {
  switch (topic) {
    case "engine":
      return [b.engine.value];
    case "art-source":
      return [...b.art.value];
    case "sound-source":
      return [...b.sound.value];
    case "controls":
      return [...b.controls.value.schemes];
    case "length":
      return [b.length.value];
    case "difficulty":
      return [b.difficulty.value];
    case "player-role": {
      const r = b.playerRole.value;
      return [r.kind === "new" ? NEW_PLAYER : r.slug];
    }
    case "featured":
      return [...b.featured.value];
  }
}

function clip(s: string, max = 200): string {
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`;
}

/** The latest answer per topic, from answered rounds in order of `n`. */
function latestAnswers(
  rounds: readonly QuestionRound[],
): Map<QuestionTopic, StudioAnswer["answer"]> {
  const out = new Map<QuestionTopic, StudioAnswer["answer"]>();
  const ordered = [...rounds].sort((a, b) => a.n - b.n);
  for (const r of ordered) {
    for (const q of r.questions ?? []) {
      const a = r.answers?.find((x) => x.questionId === q.id);
      if (a) out.set(q.topic, a.answer);
    }
  }
  return out;
}

/**
 * What is wrong with a proposed brief given the answered rounds (empty = it matches). Every required topic needs an
 * answer — in a remix (`parent`) a topic not re-asked is answered by the parent's brief, and its enum field must keep
 * the parent's value and mark. An enum field equals the picked values (as a set). A field is `decided: "director"`
 * exactly where that topic's latest answer was "you decide"; the engine is always the user's. Pure; never throws on
 * schema-valid input.
 */
export function briefMatchesAnswers(
  brief: Brief,
  rounds: readonly QuestionRound[],
  parent?: Brief,
): Mismatch[] {
  const out: Mismatch[] = [];
  const add = (field: Mismatch["field"], reason: string) =>
    out.push({ field, reason: clip(reason) });
  const answers = latestAnswers(rounds);

  for (const topic of FREE_TOPICS) {
    const a = answers.get(topic);
    if (!a) {
      if (!parent) {
        add(topic, `"${topic}" was not asked or not answered`);
        continue;
      }
      for (const f of FREE_TOPIC_FIELDS[topic]) {
        if (brief[f].decided !== parent[f].decided) {
          add(f, `${f} was not re-asked, so it keeps the parent's mark "${parent[f].decided}"`);
        }
      }
      continue;
    }
    const want: Decided = a.kind === "you-decide" ? "director" : "user";
    for (const f of FREE_TOPIC_FIELDS[topic]) {
      if (brief[f].decided !== want) {
        add(f, `${f} is marked "${brief[f].decided}" but the answer makes it "${want}"`);
      }
    }
  }

  for (const topic of ENUM_TOPICS) {
    const field = ENUM_TOPIC_FIELD[topic];
    const have = enumValues(brief, topic);
    const decided = brief[field].decided;
    const a = answers.get(topic);
    if (!a) {
      if (!parent) {
        add(topic, `"${topic}" was not asked or not answered`);
        continue;
      }
      const was = enumValues(parent, topic);
      if (!sameSet(have, was)) {
        add(
          field,
          `${field} was not re-asked, so it stays ${was.join(", ")} (is ${have.join(", ")})`,
        );
      }
      if (decided !== parent[field].decided) {
        add(
          field,
          `${field} was not re-asked, so it keeps the parent's mark "${parent[field].decided}"`,
        );
      }
      continue;
    }
    if (a.kind === "text") {
      add(field, `${field} was answered with text, not a choice`);
      continue;
    }
    if (a.kind === "you-decide") {
      if (topic === "engine")
        add(field, "The user picks the engine; it cannot be left to the Director");
      else if (decided !== "director") {
        add(field, `${field} was left to the Director, so it is marked "director"`);
      }
      continue;
    }
    if (!sameSet(have, a.values)) {
      add(field, `${field} is ${have.join(", ")} but the answer was ${a.values.join(", ")}`);
    }
    if (decided !== "user") add(field, `${field} was picked by the user, so it is marked "user"`);
  }

  if (brief.engine.decided !== "user" && !out.some((m) => m.field === "engine")) {
    add("engine", "The user picks the engine");
  }
  return out;
}

// ── diff and Markdown ──────────────────────────────────────────────────────────

/** A field's value as one line of plain text (stable; the diff and the UI show it). */
function fieldText(b: Brief, f: BriefField): string {
  switch (f) {
    case "title":
      return b.title;
    case "pitch":
      return b.pitch;
    case "userNotes":
      return b.userNotes.join(" · ");
    default:
      return withMark(b[f], valueText(b, f));
  }
}

const SCHEME_LABELS: Readonly<Record<ControlScheme, string>> = {
  keyboard: "Keyboard",
  mouse: "Mouse",
  gamepad: "Gamepad",
};
const LEVEL_LABELS: Readonly<Record<GameLength | Difficulty, string>> = {
  short: "Short",
  medium: "Medium",
  long: "Long",
  easy: "Easy",
  normal: "Normal",
  hard: "Hard",
};

/** A marked field's value in words (labels, not machine values). */
function valueText(b: Brief, f: DecidedField): string {
  switch (f) {
    case "engine": {
      const pin = ENGINE_PINS[b.engine.value];
      return `${ENGINE_LABELS[b.engine.value]} ${pin.version} (${pin.dims.toUpperCase()})`;
    }
    case "art":
      return b.art.value.map((v) => ART_OPTIONS[v].label).join(", ");
    case "sound":
      return b.sound.value.map((v) => SOUND_OPTIONS[v].label).join(", ");
    case "controls": {
      const c = b.controls.value;
      return `${c.schemes.map((v) => SCHEME_LABELS[v]).join(", ")}: ${c.summary}`;
    }
    case "length":
    case "difficulty":
      return LEVEL_LABELS[b[f].value];
    case "playerRole": {
      const r = b.playerRole.value;
      return r.kind === "new" ? `Someone new: ${r.description}` : `Character ${r.slug}`;
    }
    case "featured":
      return b.featured.value.length ? b.featured.value.join(", ") : "None";
    default:
      return b[f].value;
  }
}

function withMark(field: { decided: Decided }, text: string): string {
  return field.decided === "director" ? `${text} (Director's choice)` : text;
}

export const BriefDiff = z.strictObject({
  from: z.int().min(1).max(9999),
  to: z.int().min(1).max(9999),
  changes: z
    .array(
      z.strictObject({
        field: BriefField,
        before: z.string().max(BRIEF_MAX_BYTES),
        after: z.string().max(BRIEF_MAX_BYTES),
      }),
    )
    .max(20),
});
export type BriefDiff = z.infer<typeof BriefDiff>;

/** The fields that changed between two brief versions, in `BRIEF_FIELDS` order (a mark change counts). */
export function briefDiff(
  a: Pick<BriefRecord, "version" | "brief">,
  b: Pick<BriefRecord, "version" | "brief">,
): BriefDiff {
  const changes: BriefDiff["changes"] = [];
  for (const field of BRIEF_FIELDS) {
    const before = fieldText(a.brief, field);
    const after = fieldText(b.brief, field);
    if (before !== after) changes.push({ field, before, after });
  }
  return { from: a.version, to: b.version, changes: changes.slice(0, 20) };
}

/** Backslash-escapes every Markdown-sensitive character (CommonMark allows escaping any ASCII punctuation). */
function md(text: string): string {
  return text
    .replace(/[\r\n\t]+/g, " ")
    .trim()
    .replace(/[\\`*_{}[\]()#+\-.!|<>~&=:^$]/g, "\\$&");
}

const SECTIONS: readonly [string, DecidedField | "userNotes"][] = [
  ["Core loop", "coreLoop"],
  ["Goal", "goal"],
  ["Win", "win"],
  ["Lose", "lose"],
  ["Controls", "controls"],
  ["Engine", "engine"],
  ["Art", "art"],
  ["Sound", "sound"],
  ["Length", "length"],
  ["Difficulty", "difficulty"],
  ["Player", "playerRole"],
  ["Featured", "featured"],
  ["Tone", "tone"],
  ["Your notes", "userNotes"],
];

function sectionBody(b: Brief, f: DecidedField | "userNotes"): string {
  if (f === "userNotes") {
    return b.userNotes.length ? b.userNotes.map((n) => `- ${md(n)}`).join("\n") : "None\\.";
  }
  const mark = b[f].decided === "director" ? "_\\(Director's choice\\)_" : "";
  if (f === "featured" && b.featured.value.length) {
    const list = b.featured.value.map((s) => `- ${md(s)}`).join("\n");
    return mark ? `${list}\n\n${mark}` : list;
  }
  return mark ? `${md(valueText(b, f))} ${mark}` : md(valueText(b, f));
}

/** The brief as stable Markdown: title, pitch, then fixed sections. No HTML; user text is escaped. */
export function renderBriefMd(b: Brief): string {
  const parts = [`# ${md(b.title)}`, md(b.pitch)];
  for (const [heading, f] of SECTIONS) parts.push(`## ${heading}`, sectionBody(b, f));
  return `${parts.join("\n\n")}\n`;
}
