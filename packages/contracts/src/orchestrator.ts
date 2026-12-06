import { z } from "zod";
import { DatasetSlug } from "./dataset";

export const BotType = z
  .enum([
    "director",
    "archivist",
    "planner",
    "scribe",
    "artist",
    "tinker",
    "tuner",
    "inspector",
    "critic",
  ])
  .describe("The bot's role.");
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

export const Slot = z
  .string()
  .regex(/^((lore|case|board|blueprint|report|tuning)|((dialogue|art)\/[a-z0-9][a-z0-9-]{0,63}))$/)
  .describe(
    "Work slot an order writes: lore, case, board, blueprint, report, tuning, or dialogue/<id> or art/<id>.",
  );
export type Slot = z.infer<typeof Slot>;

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

export const WaitReason = z.enum(["dependency", "scope", "quota", "memory", "renderer"]);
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

// Local copy of the Question shape in stages.ts (not exported there; this work order may not edit it).
const DirectorQuestion = z
  .object({
    id: z.string().max(64).describe("Short stable id, e.g. tone."),
    text: z.string().max(300).describe("The question as shown to the player, one sentence."),
    options: z
      .array(z.string().max(120))
      .min(2)
      .max(4)
      .describe("2-4 short, mutually exclusive answers."),
    default: z
      .string()
      .max(120)
      .describe("The recommended answer; must be exactly one of options."),
  })
  .refine((q) => q.options.includes(q.default), { message: "default must be one of the options" });

export const OrderSpec = z.strictObject({
  id: OrderId,
  to: BotId.describe("The bot that does the work."),
  task: z.string().min(1).max(1200).describe("What the bot should do, self-contained."),
  slot: Slot.optional().describe("Hint of the slot the work writes; the engine checks it."),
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
    ask: z
      .strictObject({ questions: z.array(DirectorQuestion).min(1).max(5) })
      .optional()
      .describe("Questions for the player."),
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

/** Max simultaneously running orders per bot type (types not named in the spec default to 2). */
export const PER_TYPE_RUNNING_CAPS: Record<BotType, number> = {
  director: 1,
  inspector: 1,
  scribe: 3,
  critic: 3,
  archivist: 2,
  planner: 2,
  artist: 2,
  tinker: 2,
  tuner: 2,
};
