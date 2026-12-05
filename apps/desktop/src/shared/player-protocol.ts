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

export const ParentToFrame = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("load"), blueprint: Blueprint }),
  z.strictObject({ kind: z.literal("unload") }),
  z.strictObject({ kind: z.literal("state") }),
  z.strictObject({
    kind: z.literal("theme"),
    tokens: z.record(z.string(), z.string()),
    mode: z.enum(["light", "dark"]),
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
]);
export type FrameToParent = z.infer<typeof FrameToParent>;
