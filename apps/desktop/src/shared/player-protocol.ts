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

export const ParentToFrame = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("unload") }),
  z.strictObject({
    kind: z.literal("theme"),
    tokens: z.record(z.string(), z.string()),
    mode: z.enum(["light", "dark"]),
    /** Additive: the app's effective motion setting. Absent means "follow the frame's own OS media query". */
    reducedMotion: z.boolean().optional(),
  }),
]);
export type ParentToFrame = z.infer<typeof ParentToFrame>;

export const FrameToParent = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("ready") }),
  z.strictObject({ kind: z.literal("loaded") }),
  z.strictObject({ kind: z.literal("error"), message: z.string().max(2000) }),
  /** Ctrl/Cmd+, pressed inside the game: the parent opens its Settings popover. */
  z.strictObject({ kind: z.literal("open-settings") }),
]);
export type FrameToParent = z.infer<typeof FrameToParent>;
