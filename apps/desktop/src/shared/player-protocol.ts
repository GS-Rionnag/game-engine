import { Blueprint } from "@ce/contracts";
import { z } from "zod";

/**
 * Messages between the app renderer (parent) and the sandboxed `ce-player:` frame.
 *
 * Handshake: once the iframe has loaded, the parent posts `{ kind: "connect" }` to
 * `iframe.contentWindow` with one MessagePort transferred. The frame accepts that only when
 * `event.source === window.parent`, then talks exclusively over the port. Both sides validate every
 * message with these schemas; anything else is dropped (frame) or ignored (parent).
 */

/** The only document the player iframe may load. */
export const PLAYER_FRAME_URL = "ce-player://player/index.html";

export const PlayerConnect = z.strictObject({ kind: z.literal("connect") });

/** The book line behind a cited fact, for the dialogue's "built on this line" card. */
export const FactQuote = z
  .strictObject({
    quote: z.string().max(4000),
    /** Legacy book quotes carry a chapter; dataset gists carry a `label` ("Name · Type") instead. */
    chapter: z.number().int().min(0).optional(),
    chapterTitle: z.string().max(300).optional(),
    label: z.string().max(300).optional(),
  })
  .refine((q) => q.chapter !== undefined || q.label !== undefined, {
    message: "a quote needs a chapter or a label",
  });
export type FactQuote = z.infer<typeof FactQuote>;

export const ParentToFrame = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("load"),
    blueprint: Blueprint,
    /** Additive and optional: passage text per cited fact id. Without it cards show fact names. */
    quotes: z.record(z.string(), FactQuote).optional(),
  }),
  z.strictObject({ kind: z.literal("unload") }),
  z.strictObject({ kind: z.literal("state") }),
  z.strictObject({
    kind: z.literal("theme"),
    tokens: z.record(z.string(), z.string()),
    mode: z.enum(["light", "dark"]),
    /** Additive: the app's effective motion setting. Absent means "follow the frame's own OS media query". */
    reducedMotion: z.boolean().optional(),
  }),
]);
export type ParentToFrame = z.infer<typeof ParentToFrame>;

const PlayerStateValue = z.strictObject({
  placeId: z.string(),
  player: z.strictObject({ x: z.number().int(), y: z.number().int() }),
  ready: z.boolean(),
});

export const MAX_ERROR_MESSAGE = 2000;

export const FrameToParent = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("ready") }),
  z.strictObject({ kind: z.literal("loaded") }),
  z.strictObject({ kind: z.literal("error"), message: z.string().max(MAX_ERROR_MESSAGE) }),
  z.strictObject({ kind: z.literal("state"), value: PlayerStateValue }),
  z.strictObject({ kind: z.literal("clue-gained"), clueId: z.string(), text: z.string() }),
  /** Ctrl/Cmd+, pressed inside the game: the parent opens its Settings popover. */
  z.strictObject({ kind: z.literal("open-settings") }),
]);
export type FrameToParent = z.infer<typeof FrameToParent>;
