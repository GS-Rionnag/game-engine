/**
 * The play protocol between the engine host and main (Q1, R/Q plan C21, C23). Pure: zod schemas and the frame
 * script, no Electron and no Node APIs, so both ends and the tests share it.
 *
 * - host → main `{kind: "play", req}`: open a window on a dist, call one op, capture a picture, close.
 * - main → host `{kind: "playResult", id, …}`: the answer to one request.
 *
 * Main parses every `play` message with these schemas (ids, the dist ref with the contract regexes, the op table with
 * the tester-api bounds); an invalid message is dropped and logged by kind only, never by content. A call becomes one
 * `executeJavaScript` in the game frame built by `frameScript` from a fixed table, arguments as JSON literals of
 * already-validated values. The frame answers a string (≤ 256 KiB); the host parses it with the contract schemas.
 */
import {
  ActionId,
  GameId,
  Route,
  Sha256,
  ShotRegion,
  TESTER_LIMITS,
  WorldIdSlug,
} from "@ce/contracts";
import { z } from "zod";

/** A frame's answer, as the frame stringified it, is at most this many UTF-16 units (C23). */
export const PLAY_RESULT_MAX_CHARS = 256 * 1024;
/** Per window call: 5 s per 600 frames (C21); no single call steps more than 600 frames. */
export const PLAY_CALL_TIMEOUT_MS = 5_000;
/** A base64 PNG (≤ 640 px wide) is well under this. */
export const PLAY_PNG_MAX_CHARS = 2 * 1024 * 1024;
/** Page errors carried back per answer, each capped. */
export const PLAY_ERRORS_MAX = 20;
export const PLAY_ERROR_CHARS = 300;

const Frame = z.int().min(0).max(TESTER_LIMITS.frameMax);
const Uint32 = z.int().min(0).max(0xffff_ffff);
const Name = z.string().min(1).max(40);

const CallId = z.int().min(1).max(Number.MAX_SAFE_INTEGER);
export const WindowId = z.string().regex(/^w-[0-9]{1,12}$/);
export type WindowId = z.infer<typeof WindowId>;

export const PlayPurpose = z.enum(["tester", "critic", "proof", "fuzz"]);
export type PlayPurpose = z.infer<typeof PlayPurpose>;

const DistRefSchema = z.strictObject({
  worldId: WorldIdSlug,
  gameId: GameId,
  distKey: Sha256,
});
export type DistRefWire = z.infer<typeof DistRefSchema>;

/** game.json's viewport bounds. */
export const Viewport = z.strictObject({
  width: z.int().min(320).max(3840),
  height: z.int().min(240).max(2160),
});
export type Viewport = z.infer<typeof Viewport>;

const NO_ARG_OPS = [
  "ready",
  "seed",
  "frame",
  "state",
  "hash",
  "hashes",
  "entities",
  "level",
  "route",
  "held",
  "proofEligible",
  "winCheck",
  "loseCheck",
  "render",
  "textBounds",
] as const;
type NoArgOp = (typeof NO_ARG_OPS)[number];

/** The op table (engine `CeOp`), with the tester-api bounds. */
export const CeOpSchema = z.union([
  z.strictObject({ op: z.enum(NO_ARG_OPS) }),
  z.strictObject({ op: z.literal("reset"), seed: Uint32 }),
  z.strictObject({ op: z.literal("step"), n: z.int().min(1).max(TESTER_LIMITS.stepMax) }),
  z.strictObject({ op: z.literal("press"), a: ActionId }),
  z.strictObject({ op: z.literal("release"), a: ActionId }),
  z.strictObject({ op: z.literal("tap"), a: ActionId }),
  z.strictObject({
    op: z.literal("hold"),
    a: z.array(ActionId).min(1).max(TESTER_LIMITS.holdActionsMax),
    frames: z.int().min(1).max(TESTER_LIMITS.holdFramesMax),
    rePress: z.boolean().optional(),
  }),
  z.strictObject({ op: z.literal("loadRoute"), route: Route, capture: z.boolean().optional() }),
  z.strictObject({ op: z.literal("events"), since: Frame }),
  z.strictObject({ op: z.literal("textLog"), since: Frame }),
  z.strictObject({
    op: z.literal("investigate"),
    kind: z.literal("teleport"),
    args: z.tuple([Name, z.number(), z.number()]),
  }),
  z.strictObject({
    op: z.literal("investigate"),
    kind: z.literal("give"),
    args: z.tuple([Name, z.int().min(-1_000_000).max(1_000_000)]),
  }),
  z.strictObject({
    op: z.literal("investigate"),
    kind: z.literal("setFlag"),
    args: z.tuple([Name, z.union([z.boolean(), z.number(), z.string().max(80)])]),
  }),
]);
export type CeOpWire = z.infer<typeof CeOpSchema>;

/** A capture region in CSS px of the viewport. */
const Region = ShotRegion.refine(
  (r) => r.w >= 1 && r.h >= 1 && r.x + r.w <= 3840 && r.y + r.h <= 2160,
  {
    message: "A region is non-empty and inside the largest viewport",
  },
);

export const PlayRequest = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("open"),
    id: CallId,
    dist: DistRefSchema,
    purpose: PlayPurpose,
    viewport: Viewport,
  }),
  z.strictObject({ type: z.literal("call"), id: CallId, window: WindowId, op: CeOpSchema }),
  z.strictObject({
    type: z.literal("capture"),
    id: CallId,
    window: WindowId,
    frame: Frame,
    region: Region.optional(),
  }),
  z.strictObject({ type: z.literal("close"), window: WindowId }),
]);
export type PlayRequest = z.infer<typeof PlayRequest>;

/** host → main. */
export const PlayMessage = z.strictObject({ kind: z.literal("play"), req: PlayRequest });
export type PlayMessage = z.infer<typeof PlayMessage>;

export const PlayErrorCode = z.enum([
  "crashed",
  "memory",
  "threw",
  "no-api",
  "too-large",
  "invalid",
  "busy",
  "closed",
]);
export type PlayErrorCode = z.infer<typeof PlayErrorCode>;

const Errors = z.array(z.string().max(PLAY_ERROR_CHARS)).max(PLAY_ERRORS_MAX);
const Base64 = z
  .string()
  .min(4)
  .max(PLAY_PNG_MAX_CHARS)
  .regex(/^[A-Za-z0-9+/]+={0,2}$/);

/** main → host. `errors` are the page errors seen since the last answer for that window. */
export const PlayResultMessage = z.union([
  z.strictObject({
    kind: z.literal("playResult"),
    id: CallId,
    ok: z.literal(true),
    window: WindowId,
  }),
  z.strictObject({
    kind: z.literal("playResult"),
    id: CallId,
    ok: z.literal(true),
    json: z.string().max(PLAY_RESULT_MAX_CHARS),
    errors: Errors.optional(),
  }),
  z.strictObject({
    kind: z.literal("playResult"),
    id: CallId,
    ok: z.literal(true),
    png: Base64,
    markerOk: z.boolean(),
    errors: Errors.optional(),
  }),
  z.strictObject({
    kind: z.literal("playResult"),
    id: CallId,
    ok: z.literal(false),
    code: PlayErrorCode,
    message: z.string().max(PLAY_ERROR_CHARS).optional(),
    errors: Errors.optional(),
  }),
]);
export type PlayResultMessage = z.infer<typeof PlayResultMessage>;

/** What a frame script answers once the host parses the string (the frame's envelope). */
export const FrameEnvelope = z.union([
  z.strictObject({ ok: z.literal(true), v: z.unknown() }),
  z.strictObject({
    ok: z.literal(false),
    error: z.enum(["threw", "no-api", "too-large", "invalid"]),
    message: z.string().max(PLAY_ERROR_CHARS).optional(),
  }),
]);

/** Parses a host message as a play request; anything else is undefined (the caller logs the kind only). */
export function parsePlayMessage(raw: unknown): PlayMessage | undefined {
  const r = PlayMessage.safeParse(raw);
  return r.success ? r.data : undefined;
}

export function parsePlayResult(raw: unknown): PlayResultMessage | undefined {
  const r = PlayResultMessage.safeParse(raw);
  return r.success ? r.data : undefined;
}

/** The `kind` of a message, for logs: a short known word or "unknown", never content. */
export function messageKind(raw: unknown): string {
  if (typeof raw !== "object" || raw === null) return "unknown";
  const k = (raw as { kind?: unknown }).kind;
  return k === "play" || k === "playResult" ? k : "unknown";
}

// ── the frame script ────────────────────────────────────────────────────────────────────────────────────────────────

const J = (v: unknown): string => JSON.stringify(v);

const NO_ARG_EXPR: Readonly<Record<NoArgOp, string>> = {
  ready: "T.ready()",
  seed: "T.seed()",
  frame: "T.time.frame()",
  state: "T.state()",
  hash: "T.hash()",
  hashes: "T.hashes()",
  entities: "T.entities()",
  level: "T.level()",
  route: "T.input.route()",
  held: "T.input.held()",
  proofEligible: "T.proofEligible()",
  winCheck: "T.win.check()",
  loseCheck: "T.lose.check()",
  render: "T.render()",
  textBounds: "T.textBounds()",
};

/** The call expression for a validated op: a fixed table, every argument a JSON literal. */
export function opExpression(op: CeOpWire): string {
  switch (op.op) {
    case "reset":
      return `T.reset(${J(op.seed)})`;
    case "step":
      return `T.time.step(${J(op.n)})`;
    case "press":
    case "release":
    case "tap":
      return `T.input.${op.op}(${J(op.a)})`;
    case "hold":
      return `T.input.hold(${J(op.a)}, ${J(op.frames)}, ${J({ rePress: op.rePress === true })})`;
    case "loadRoute":
      return `T.input.loadRoute(${J(op.route)}, ${J({ capture: op.capture === true })})`;
    case "events":
      return `T.events(${J(op.since)})`;
    case "textLog":
      return `T.textLog(${J(op.since)})`;
    case "investigate":
      return `T.investigate.${op.kind}(${op.args.map(J).join(", ")})`;
    default:
      return NO_ARG_EXPR[op.op];
  }
}

/**
 * The script run in the game frame's main world: calls the op on `__CE_TEST__` and answers one string, the envelope
 * `{ok, v}` or `{ok: false, error, message}`, at most 256 KiB. Game code ran first and may have patched anything; the
 * answer is untrusted either way (main checks type and size, the host parses it with the contract schemas).
 */
export function frameScript(op: CeOpWire): string {
  return `(() => {
  "use strict";
  const MAX = ${PLAY_RESULT_MAX_CHARS};
  const fail = (error, message) => {
    try {
      return JSON.stringify(message === undefined ? { ok: false, error } : { ok: false, error, message: String(message).slice(0, ${PLAY_ERROR_CHARS}) });
    } catch (_) {
      return '{"ok":false,"error":"invalid"}';
    }
  };
  let T;
  try { T = globalThis.__CE_TEST__; } catch (_) { return fail("no-api"); }
  if (typeof T !== "object" || T === null) return fail("no-api");
  let v;
  try {
    v = ${opExpression(op)};
  } catch (e) {
    let m = "";
    try { m = e && typeof e.message === "string" ? e.message : String(e); } catch (_) {}
    return fail("threw", m);
  }
  let s;
  try { s = JSON.stringify({ ok: true, v: v === undefined ? null : v }); } catch (_) { return fail("invalid"); }
  if (typeof s !== "string") return fail("invalid");
  return s.length > MAX ? fail("too-large") : s;
})()`;
}
