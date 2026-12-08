/**
 * The play tools (Q1, R/Q plan C25, S3b): a tester or critic plays the game through the run's bound `PlaySession`.
 * The game is frozen between calls; 60 frames = 1 s. Every result is the state text (≤ 8 KiB); `game_look` adds one
 * PNG image block (≤ 640 px wide). There is no `game_report`: the run's structured output is the report, and the
 * engine records the route of the first proof-eligible win itself.
 */
import { ActionId, ShotRegion, TESTER_LIMITS } from "@ce/contracts";
import { z } from "zod";
import { type PlaySession, PlaySessionError } from "../../play";
import type { InvIn } from "../../play/session";
import {
  defineTool,
  type McpTool,
  type RunContexts,
  TOOL_TIMEOUTS,
  type ToolCtx,
  type ToolOutput,
} from "../registry";

const NO_SESSION: ToolOutput = { error: "no-session", message: "This run has no game to play" };

const Actions = z
  .array(ActionId)
  .max(TESTER_LIMITS.holdActionsMax)
  .describe('game.json action ids held together, e.g. ["right", "jump"]; [] lets time pass');
const HoldFrames = z.int().min(1).max(TESTER_LIMITS.holdFramesMax);
const Step = z.strictObject({
  actions: Actions,
  frames: HoldFrames.describe("Frames to hold them (60 = 1 s)"),
  rePress: z.boolean().optional().describe("Release for one frame first (edge-triggered actions)"),
});
const Name = z.string().min(1).max(40);

/** The session's refusal as a tool refusal; anything else is an internal failure (never echoed). */
function refusal(e: unknown): ToolOutput {
  if (e instanceof PlaySessionError) {
    const code = e.code === "closed" ? "crashed" : e.code;
    return { error: code, message: e.message };
  }
  throw e;
}

export function createPlayTools(contexts: RunContexts): McpTool[] {
  /** Runs `fn` on the run's session; a refusal becomes a coded tool error. */
  async function withSession(
    ctx: ToolCtx,
    fn: (s: PlaySession) => Promise<ToolOutput>,
  ): Promise<ToolOutput> {
    const play = contexts.of(ctx.port)?.play;
    if (play === undefined) return NO_SESSION;
    try {
      return await fn(play);
    } catch (e) {
      return refusal(e);
    }
  }

  const act = defineTool({
    name: "game_act",
    description:
      "Hold some actions for 1-240 frames, then see the state. The game is frozen between calls; 60 frames = 1 s. " +
      "Use 1-6 frames near hazards. actions [] just lets time pass.",
    input: Step,
    timeoutMs: TOOL_TIMEOUTS.play,
    run: (i, ctx) =>
      withSession(ctx, async (s) => ({
        text: await s.act({ actions: i.actions, frames: i.frames, rePress: i.rePress === true }),
      })),
  });

  const sequence = defineTool({
    name: "game_sequence",
    description:
      "Run up to 30 steps (each: actions held for 1-240 frames), 600 frames in all, stopping early on death, win or " +
      "lose (or only those in stopOn). One state at the end.",
    input: z.strictObject({
      steps: z.array(Step).min(1).max(30),
      stopOn: z
        .array(z.enum(["death", "win", "lose"]))
        .max(3)
        .optional()
        .describe("Events that stop the sequence (default all three)"),
    }),
    timeoutMs: TOOL_TIMEOUTS.play,
    run: (i, ctx) =>
      withSession(ctx, async (s) => ({
        text: await s.sequence({
          steps: i.steps.map((st) => ({ ...st, rePress: st.rePress === true })),
          ...(i.stopOn !== undefined ? { stopOn: i.stopOn } : {}),
        }),
      })),
  });

  const wait = defineTool({
    name: "game_wait",
    description: "Let 1-600 frames pass with nothing held, then see the state.",
    input: z.strictObject({ frames: z.int().min(1).max(TESTER_LIMITS.stepMax) }),
    timeoutMs: TOOL_TIMEOUTS.play,
    run: (i, ctx) => withSession(ctx, async (s) => ({ text: await s.wait(i.frames) })),
  });

  const rewind = defineTool({
    name: "game_rewind",
    description:
      "Go back to an earlier frame: the game replays your own inputs from frame 0 up to it. Note the frame before a " +
      "risky move, then rewind there if it fails.",
    input: z.strictObject({ frame: z.int().min(0).max(TESTER_LIMITS.frameMax) }),
    timeoutMs: TOOL_TIMEOUTS.play,
    run: (i, ctx) => withSession(ctx, async (s) => ({ text: await s.rewind(i.frame) })),
  });

  const reset = defineTool({
    name: "game_reset",
    description:
      "Start over at frame 0 with the same seed. Also ends the taint of game_investigate, so wins count again.",
    input: z.strictObject({}),
    timeoutMs: TOOL_TIMEOUTS.play,
    run: (_i, ctx) => withSession(ctx, async (s) => ({ text: await s.reset() })),
  });

  const look = defineTool({
    name: "game_look",
    description:
      "A picture of the current frame (or a region of the viewport, in pixels) plus the state. Pictures are slow: " +
      "use them for what the state text cannot tell you.",
    input: z.strictObject({ region: ShotRegion.optional() }),
    timeoutMs: TOOL_TIMEOUTS.play,
    run: (i, ctx) =>
      withSession(ctx, async (s) => {
        const out = await s.look(i.region);
        return {
          text: out.text,
          images: [{ data: Buffer.from(out.png).toString("base64"), mimeType: "image/png" }],
        };
      }),
  });

  const investigate = defineTool({
    name: "game_investigate",
    description:
      "Debug moves to explore: teleport an entity, give an item, set a flag. After one, no win counts until " +
      "game_reset.",
    // One flat object, not a union (Z-L1c): an MCP tool's input schema must be `type: "object"` at the top. The real
    // CLI drops EVERY tool of a server whose list holds a top-level `oneOf`, so a tester saw no game tools at all.
    input: z
      .strictObject({
        kind: z.enum(["teleport", "give", "setFlag"]),
        id: Name.optional().describe("teleport: the entity id"),
        x: z.number().optional().describe("teleport: the new x"),
        y: z.number().optional().describe("teleport: the new y"),
        item: Name.optional().describe("give: the item"),
        n: z
          .int()
          .min(-1_000_000)
          .max(1_000_000)
          .optional()
          .describe("give: how many (negative takes)"),
        name: Name.optional().describe("setFlag: the flag"),
        value: z
          .union([z.boolean(), z.number(), z.string().max(80)])
          .optional()
          .describe("setFlag: the value"),
      })
      .superRefine((v, ctx) => {
        const needs: Record<typeof v.kind, readonly (keyof typeof v)[]> = {
          teleport: ["id", "x", "y"],
          give: ["item", "n"],
          setFlag: ["name", "value"],
        };
        for (const f of needs[v.kind]) {
          if (v[f] === undefined)
            ctx.addIssue({ code: "custom", path: [f], message: `${v.kind} needs ${f}` });
        }
        const allowed = new Set<string>(["kind", ...needs[v.kind]]);
        for (const f of Object.keys(v)) {
          if (!allowed.has(f) && v[f as keyof typeof v] !== undefined) {
            ctx.addIssue({ code: "custom", path: [f], message: `${v.kind} takes no ${f}` });
          }
        }
      })
      .transform((v): InvIn => {
        if (v.kind === "teleport")
          return { kind: "teleport", id: v.id ?? "", x: v.x ?? 0, y: v.y ?? 0 };
        if (v.kind === "give") return { kind: "give", item: v.item ?? "", n: v.n ?? 0 };
        return { kind: "setFlag", name: v.name ?? "", value: v.value ?? false };
      }),
    timeoutMs: TOOL_TIMEOUTS.play,
    run: (i, ctx) => withSession(ctx, async (s) => ({ text: await s.investigate(i) })),
  });

  return [act, sequence, wait, rewind, reset, look, investigate];
}
