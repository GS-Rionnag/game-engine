import { z } from "zod";
import { Brief, ENUM_TOPICS, EnumTopic, ROUND_SIZE, StudioQuestion } from "./brief";
import { DatasetSlug } from "./dataset";
import { PathGlob } from "./paths";
import { ModuleId, STUDIO_ROLES } from "./project";

/**
 * Cross-field refines run only on data that is otherwise valid: zod 4 still runs an object's refines after a field's
 * own (non-aborting) check failed.
 */
const ONLY_IF_VALID = {
  when: (payload: { issues: readonly unknown[] }) => payload.issues.length === 0,
};

/** The bot's role: one of the studio roles (Phase N §2.1). */
export const BotType = z.enum(STUDIO_ROLES).describe("The bot's role.");
export type BotType = z.infer<typeof BotType>;

export const MakerBotType = BotType.exclude(["director"]).describe(
  "A bot type you may spawn (never the director).",
);
export type MakerBotType = z.infer<typeof MakerBotType>;

export const BotId = z
  .string()
  .regex(/^[a-z][a-z0-9-]{0,47}$/)
  .describe("Engine-assigned bot id, e.g. scribe-2.");
export type BotId = z.infer<typeof BotId>;

export const BotName = z
  .string()
  .trim()
  .min(1)
  .max(32)
  .describe("Short display name, at most 32 characters.");
export type BotName = z.infer<typeof BotName>;

export const OrderId = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,63}$/)
  .describe("Order id you choose: lowercase letters, digits and dashes.");
export type OrderId = z.infer<typeof OrderId>;

export const ThreadId = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,63}$/)
  .describe("Thread id.");
export type ThreadId = z.infer<typeof ThreadId>;

export const OrderState = z.enum([
  "queued",
  "admitted",
  "running",
  "input-required",
  "completed",
  "failed",
  "canceled",
  "rejected",
  "interrupted",
]);
export type OrderState = z.infer<typeof OrderState>;

export const TERMINAL_ORDER_STATES: readonly OrderState[] = [
  "completed",
  "failed",
  "canceled",
  "rejected",
  "interrupted",
];

export const WaitReason = z.enum(["dependency", "scope", "quota", "memory", "renderer", "crew"]);
export type WaitReason = z.infer<typeof WaitReason>;

export const MessageKind = z.enum([
  "task",
  "result",
  "bounce",
  "say",
  "heads-up",
  "ask",
  "consult",
]);
export type MessageKind = z.infer<typeof MessageKind>;

export const OrderSpec = z.strictObject({
  id: OrderId,
  to: BotId.describe("The bot that does the work."),
  task: z.string().min(1).max(1200).describe("What the bot should do, self-contained."),
  writes: z
    .array(PathGlob)
    .min(1)
    .max(20)
    .optional()
    .describe("Project paths or dir/** globs the work writes; the engine checks them."),
  module: ModuleId.optional().describe("The design module this order builds."),
  refs: z.array(DatasetSlug).max(24).optional().describe("Dataset slugs the bot should read."),
  dependsOn: z.array(OrderId).max(12).optional().describe("Orders that must complete first."),
  priority: z.number().int().min(0).max(9).optional().describe("0 lowest to 9 highest."),
  styleNote: z
    .string()
    .max(600)
    .optional()
    .describe("Style note for a lead's first order (the engine requires it there)."),
});
export type OrderSpec = z.infer<typeof OrderSpec>;

export const MuteSpec = z
  .strictObject({
    thread: ThreadId.optional(),
    bot: BotId.optional(),
    pair: z.tuple([BotId, BotId]).optional(),
  })
  .refine((m) => [m.thread, m.bot, m.pair].filter((x) => x !== undefined).length === 1, {
    message: "exactly one of thread, bot, pair",
  })
  .describe("Silence one thread, one bot, or the chatter between a pair. Exactly one target.");
export type MuteSpec = z.infer<typeof MuteSpec>;

const Lookup = z
  .strictObject({
    slug: DatasetSlug.optional(),
    query: z.string().max(120).optional(),
  })
  .refine((l) => (l.slug === undefined) !== (l.query === undefined), {
    message: "exactly one of slug, query",
  });

/**
 * A studio question round: free questions the Director writes, plus the enum topics whose cards the engine builds from
 * its `CardContext`. Together within ROUND_SIZE; a cards-only round is valid.
 */
export const AskStudio = z
  .strictObject({
    questions: z
      .array(StudioQuestion)
      .max(5)
      .describe("Free questions (topic: a free topic or other)."),
    cards: z
      .array(EnumTopic)
      .max(ENUM_TOPICS.length)
      .describe("Enum topics the engine turns into cards."),
  })
  .refine((a) => a.questions.every((q) => q.kind === "free"), {
    ...ONLY_IF_VALID,
    path: ["questions"],
    message: "Write only free questions; list enum topics in cards",
  })
  .refine((a) => new Set(a.cards).size === a.cards.length, {
    ...ONLY_IF_VALID,
    path: ["cards"],
    message: "A card topic repeats",
  })
  .refine((a) => new Set(a.questions.map((q) => q.id)).size === a.questions.length, {
    ...ONLY_IF_VALID,
    path: ["questions"],
    message: "Question ids repeat",
  })
  .refine(
    (a) => {
      const n = a.questions.length + a.cards.length;
      return n >= ROUND_SIZE.min && n <= ROUND_SIZE.max;
    },
    {
      ...ONLY_IF_VALID,
      message: `A round has ${ROUND_SIZE.min} to ${ROUND_SIZE.max} questions and cards in all`,
    },
  )
  .describe("A studio question round.");
export type AskStudio = z.infer<typeof AskStudio>;

/** A question round: a studio round under the `studio` key (Phase N §2.3). */
const DirectorAsk = z.strictObject({ studio: AskStudio });

export const DirectorTurn = z
  .strictObject({
    assessment: z
      .strictObject({
        satisfied: z.boolean().describe("The game is good enough to finish."),
        progressing: z.boolean().describe("The crew is making progress."),
        looping: z.boolean().describe("The crew is repeating itself."),
        note: z.string().max(400).describe("One or two sentences of reasoning."),
      })
      .describe("Write this first: your honest read of the project right now."),
    say: z.string().max(600).optional().describe("A short message to the player."),
    ask: DirectorAsk.optional().describe("Questions for the player."),
    brief: Brief.optional().describe(
      "Propose the game's brief (or a revision) from the answers; the player approves it.",
    ),
    spawn: z
      .array(
        z.strictObject({
          type: MakerBotType,
          name: BotName,
          lead: z.boolean().optional().describe("Make this bot the lead of its type."),
        }),
      )
      .max(8)
      .optional()
      .describe("New bots to hire."),
    retire: z.array(BotId).max(8).optional().describe("Bots to retire."),
    orders: z.array(OrderSpec).max(12).optional().describe("Work orders to issue."),
    cancel: z.array(OrderId).max(12).optional().describe("Orders to cancel."),
    mute: z.array(MuteSpec).max(6).optional().describe("Chatter to silence."),
    lookup: z
      .array(Lookup)
      .max(3)
      .optional()
      .describe("Dataset lookups; each has exactly one of slug or query."),
    waive: z
      .array(
        z.strictObject({
          findingId: z.string().max(64),
          reason: z.string().min(1).max(300),
        }),
      )
      .max(5)
      .optional()
      .describe("Critic findings you choose to accept as-is, with a reason."),
    finish: z
      .strictObject({
        title: z.string().min(1).max(80),
        pitch: z.string().min(1).max(400),
      })
      .optional()
      .describe("Declare the game done."),
  })
  .describe("The Director's structured turn.");
export type DirectorTurn = z.infer<typeof DirectorTurn>;

export const CrewSize = z.enum(["small", "medium", "large"]);
export type CrewSize = z.infer<typeof CrewSize>;

export const CREW_CAPS = {
  small: { alive: 6, running: 2 },
  medium: { alive: 12, running: 4 },
  large: { alive: 20, running: 8 },
} as const;

export const CriticPanel = z.enum(["full", "quick", "off"]);
export type CriticPanel = z.infer<typeof CriticPanel>;

/** Max simultaneously running orders per bot type (Phase N §2.1). */
export const PER_TYPE_RUNNING_CAPS: Record<BotType, number> = {
  director: 1,
  inspector: 1,
  scribe: 2,
  critic: 3,
  archivist: 2,
  artist: 2,
  designer: 1,
  coder: 4,
  sound: 2,
  builder: 1,
  tester: 3,
};
