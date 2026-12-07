/* A scripted studio build for stories, layout checks and the perf gate: replays engine events (the scripted
   `test/fixtures/studio-events.jsonl`, a synthetic world only) as a `BurrowEventSource`.

   - `studioScript(lines)` parses the fixture and, optionally, enriches it with what a real build also says but the
     fixture leaves out: the Dots' running commentary (`order.progress`), a bot asking another (`message.sent` ask and
     consult), and a play-test round by the critics. Seqs are renumbered so the stream stays strictly increasing.
   - `createReplay(events, opts)` plays them back: everything up to `startAtSeq` at once (the screen catches up), then
     the rest on the script's own clock divided by `speed`, stopping after `stopAtSeq`. Pure timers, no DOM. */
import type { EngineEvent } from "@ce/contracts";
import type { BurrowEventSource } from "./burrow-pump";

type Ev = EngineEvent;
/** An event before seq/buildId/at are stamped. */
type Draft = Ev extends infer E
  ? E extends Ev
    ? Omit<E, "seq" | "buildId" | "at">
    : never
  : never;

/** What each role says while it works (the bubble shows the newest words). */
const CHATTER: Record<string, readonly string[]> = {
  "o-lore": [
    "Reading Mira's file. ",
    "She grew up above the lantern market, ",
    "so the rooftops are her home turf.",
  ],
  "o-design": ["Seven lanterns, one rising fog. ", "The core loop fits in one screen of rules."],
  "o-core": [
    "Scene first, then the player. ",
    "Coyote time on the jump, 90 ms. ",
    "Wiring the lantern touch to the win check.",
  ],
  "o-text": [
    "Title card: “Lanternfall Run”. ",
    "Hint lines stay under 40 characters ",
    "so they fit the HUD.",
  ],
  "o-sprites": ["Mira in six frames, ", "violet scarf so she reads against the fog."],
  "o-sfx": ["A soft bell for each lantern, ", "a low hum that rises with the fog."],
  "o-hud": ["Lantern counter top left, ", "the clock as a fog line on the right edge."],
  "o-fix-1": ["Two type errors: ", "player.ts expects a number, hud.ts a string."],
  "o-tester": ["Route found: seven lanterns in 48 seconds. ", "Replaying it for the proof."],
  "o-inspect": ["Checking every string against the brief. ", "Two hints say “lamp”, not lantern."],
  "o-text-2": ["Lamp → lantern in two hints."],
};

const CRITICS = [
  { botId: "critic-1", name: "Dash", persona: "speedrunner", variant: 1 },
  { botId: "critic-2", name: "Moss", persona: "confused-newcomer", variant: 4 },
  { botId: "critic-3", name: "Quill", persona: "lore-pedant", variant: 6 },
] as const;

function finding(
  id: string,
  persona: string,
  severity: "major" | "minor" | "nit",
  category: "controls" | "readability" | "lore",
  claim: string,
  quip: string,
): Draft {
  return {
    type: "critic.finding",
    finding: {
      id,
      persona,
      status: "candidate",
      confirmations: 0,
      severity,
      category,
      claim,
      evidence: [{ kind: "frame", frame: 120 }],
      fixHint: "Tune it and re-run the route.",
      quip,
    },
  } as Draft;
}

/** The play-test round, played after the first proof. */
function playtest(): Draft[] {
  const out: Draft[] = [];
  for (const c of CRITICS)
    out.push({
      type: "bot.spawned",
      botId: c.botId,
      botType: "critic",
      name: c.name,
      variant: c.variant,
      persona: c.persona,
    } as Draft);
  out.push(
    finding(
      "f-1",
      "speedrunner",
      "minor",
      "controls",
      "The jump buffer drops inputs pressed during the landing frame.",
      "I pressed jump. The game pressed ignore.",
    ),
    finding(
      "f-2",
      "confused-newcomer",
      "major",
      "readability",
      "The fog line on the right edge is not explained anywhere.",
      "Is the purple wall… friendly?",
    ),
    finding(
      "f-3",
      "lore-pedant",
      "nit",
      "lore",
      "Two hints call the lanterns lamps.",
      "Lanternfall has lanterns. It is in the name.",
    ),
  );
  for (const [f, sev] of [
    ["f-1", "minor"],
    ["f-2", "major"],
    ["f-3", "nit"],
  ] as const)
    for (const c of CRITICS)
      out.push({ type: "critic.vote", findingId: f, persona: c.persona, severity: sev } as Draft);
  return out;
}

export interface ScriptOptions {
  /** Add commentary, an ask between two Dots and a critics' round. Default true. */
  enrich?: boolean;
}

/** The fixture's lines → events, enriched and renumbered (seq 0…n, ~1.7 s apart on the script clock). */
export function studioScript(text: string, opts: ScriptOptions = {}): Ev[] {
  const base = text
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((l) => JSON.parse(l) as Ev);
  const first = base[0];
  if (!first) return [];
  const buildId = first.buildId;
  const t0 = Date.parse(first.at);
  const drafts: Draft[] = [];
  const enrich = opts.enrich ?? true;
  const add = (d: Draft) => drafts.push(d);
  for (const e of base) {
    const { seq: _s, buildId: _b, at: _a, ...rest } = e;
    // The fixture's one commentary line is replaced by the fuller script below.
    if (enrich && e.type === "order.progress") continue;
    add(rest as Draft);
    if (!enrich) continue;
    if (e.type === "order.started") {
      for (const line of CHATTER[e.orderId] ?? [])
        add({ type: "order.progress", orderId: e.orderId, fieldPath: "summary", textDelta: line });
    }
    if (e.type === "order.started" && e.orderId === "o-hud" && e.attempt === 1) {
      add({
        type: "message.sent",
        from: "coder-2",
        to: "scribe-1",
        kind: "ask",
        text: "Which string key holds the lantern count label?",
      } as Draft);
      add({
        type: "message.sent",
        from: "scribe-1",
        to: "coder-2",
        kind: "consult",
        text: "hud.lanterns, in src/text/strings.ts.",
      } as Draft);
    }
    if (e.type === "fuzz.result" && drafts.every((d) => d.type !== "critic.finding"))
      for (const d of playtest()) add(d);
  }
  const step = 1700;
  return drafts.map(
    (d, i) =>
      ({
        ...d,
        buildId,
        seq: i,
        at: new Date(t0 + i * step).toISOString(),
      }) as Ev,
  );
}

export interface ReplayOptions {
  /** Script time ÷ speed = wall time. Default 1. */
  speed?: number;
  /** Deliver every event up to this seq at once (jump into the middle of the build). */
  startAtSeq?: number;
  /** Deliver nothing after this seq (freeze the build there). */
  stopAtSeq?: number;
}

/** A `BurrowEventSource` playing `events` on their own clock. Each subscription replays from the start. */
export function createReplay(events: readonly Ev[], opts: ReplayOptions = {}): BurrowEventSource {
  const speed = opts.speed ?? 1;
  const start = opts.startAtSeq ?? -1;
  const stop = opts.stopAtSeq ?? Number.POSITIVE_INFINITY;
  return (onEvent) => {
    const timers: ReturnType<typeof setTimeout>[] = [];
    const list = events.filter((e) => e.seq <= stop);
    const head = list.filter((e) => e.seq <= start);
    const tail = list.filter((e) => e.seq > start);
    for (const e of head) onEvent(e);
    const origin = tail[0] ? Date.parse(tail[0].at) : 0;
    for (const e of tail) {
      const wait = (Date.parse(e.at) - origin) / speed;
      timers.push(setTimeout(() => onEvent(e), wait));
    }
    return () => {
      for (const t of timers) clearTimeout(t);
    };
  };
}
