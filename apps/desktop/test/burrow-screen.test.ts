import { readFileSync } from "node:fs";
import { EngineEvent } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import { buildPhases } from "../src/renderer/burrow/controls/phase-model";
import {
  type BurrowState,
  burrowReducer,
  initialBurrowState,
} from "../src/renderer/burrow/model/burrow-state";
import {
  BUBBLE_CHARS,
  chatHold,
  crowdBots,
  phaseOrders,
  tail,
} from "../src/renderer/burrow/model/selectors";
import {
  createBurrowPump,
  FLIGHT_LANE,
  FLIGHT_MS,
} from "../src/renderer/screens/Burrow/burrow-pump";
import { studioScript } from "../src/renderer/screens/Burrow/replay";

const FIXTURE = readFileSync(new URL("./fixtures/studio-events.jsonl", import.meta.url), "utf8");

let seq = 0;
const AT = "2026-12-06T00:00:00.000Z";
function ev(partial: Record<string, unknown>, buildId = "b1"): EngineEvent {
  return { buildId, at: AT, seq: seq++, ...partial } as EngineEvent;
}
const run = (events: readonly EngineEvent[], from: BurrowState = initialBurrowState) =>
  events.reduce(burrowReducer, from);

const stateOf = (s: BurrowState, id: string) => crowdBots(s).find((b) => b.id === id)?.state;

describe("studio script for stories", () => {
  const script = studioScript(FIXTURE);
  it("parses, stays one build with strictly increasing seqs, and every event is valid", () => {
    expect(script.length).toBeGreaterThan(114);
    script.forEach((e, i) => {
      expect(e.seq).toBe(i);
      expect(e.buildId).toBe(script[0]?.buildId);
      const parsed = EngineEvent.safeParse(e);
      expect(parsed.success, `${i} ${e.type}`).toBe(true);
    });
  });
  it("adds commentary, an ask between two Dots and a critics' round; plain keeps the fixture", () => {
    expect(script.some((e) => e.type === "message.sent" && e.kind === "ask")).toBe(true);
    expect(script.filter((e) => e.type === "critic.finding")).toHaveLength(3);
    expect(studioScript(FIXTURE, { enrich: false })).toHaveLength(114);
  });
});

describe("Dot states: done and failed", () => {
  it("a bot retired after its last order completed is done; retired otherwise, it retires", () => {
    const s = run([
      ev({ type: "build.started", prompt: "p" }),
      ev({ type: "bot.spawned", botId: "c1", botType: "coder", name: "Cog", variant: 0 }),
      ev({ type: "bot.spawned", botId: "c2", botType: "coder", name: "Gear", variant: 1 }),
      ev({ type: "order.queued", orderId: "o1", botId: "c1" }),
      ev({ type: "order.started", orderId: "o1", attempt: 1 }),
      ev({ type: "order.completed", orderId: "o1", version: 1 }),
      ev({ type: "order.queued", orderId: "o2", botId: "c2" }),
      ev({ type: "bot.retired", botId: "c1" }),
      ev({ type: "bot.retired", botId: "c2" }),
    ]);
    expect(stateOf(s, "c1")).toBe("done");
    expect(stateOf(s, "c2")).toBe("retiring");
  });
  it("a bot whose newest order failed, with nothing lined up, is failed until it gets work", () => {
    const base = [
      ev({ type: "build.started", prompt: "p" }),
      ev({ type: "bot.spawned", botId: "c1", botType: "coder", name: "Cog", variant: 0 }),
      ev({ type: "order.queued", orderId: "o1", botId: "c1" }),
      ev({ type: "order.started", orderId: "o1", attempt: 1 }),
      ev({ type: "order.failed", orderId: "o1", reason: "crashed" }),
    ];
    const failed = run(base);
    expect(stateOf(failed, "c1")).toBe("failed");
    const again = run([ev({ type: "order.queued", orderId: "o2", botId: "c1" })], failed);
    expect(stateOf(again, "c1")).toBe("queued");
  });
});

describe("phase rail lines and the chat hold from studio events", () => {
  const events = studioScript(FIXTURE, { enrich: false });
  const at = (n: number) => run(events.slice(0, n + 1));
  it("Questions runs while a round is open; Brief runs while a proposal waits, done once approved", () => {
    const asked = at(2); // questions.asked (round 1)
    expect(buildPhases(phaseOrders(asked)).phases[0]).toMatchObject({ running: 1 });
    expect(chatHold(asked)).toBe("question");
    const proposed = at(6); // brief.proposed v1
    const rail = buildPhases(phaseOrders(proposed)).phases;
    expect(rail[0]).toMatchObject({ done: 2, running: 0 });
    expect(rail[1]).toMatchObject({ running: 1, counts: "waiting for your OK" });
    expect(chatHold(proposed)).toBe("brief");
    const approved = at(8);
    expect(buildPhases(phaseOrders(approved)).phases[1]).toMatchObject({ done: 1, running: 0 });
    expect(chatHold(approved)).toBe(null);
    expect(chatHold(at(events.length - 1))).toBe(null);
  });
});

describe("the Burrow pump", () => {
  const spawn = (id: string, type = "coder") =>
    ev({ type: "bot.spawned", botId: id, botType: type, name: id, variant: 0 });
  it("folds after the jitter, hatches each new bot, and flies the Director's order once", () => {
    const pump = createBurrowPump(() => false);
    for (const e of [
      ev({ type: "build.started", prompt: "p" }),
      spawn("a"),
      ev({ type: "order.queued", orderId: "o1", botId: "a" }),
      ev({ type: "order.queued", orderId: "o1", botId: "a", waitReason: "dependency" }),
    ])
      pump.push(e, 0);
    pump.frame(100);
    expect(pump.view().state.buildId).toBe(null);
    pump.frame(400);
    expect(pump.view().state.botIds).toEqual(["a"]);
    expect(pump.view().hatched.has("a")).toBe(true);
    pump.frame(420);
    expect(pump.view().flights.map((f) => [f.from, f.to])).toEqual([["director", "a"]]);
    pump.frame(420 + FLIGHT_MS + 1);
    expect(pump.view().flights).toEqual([]);
  });
  it("keeps at most three flights in the air and resets the lane on a new build", () => {
    const pump = createBurrowPump(() => false);
    pump.push(ev({ type: "build.started", prompt: "p" }), 0);
    for (const id of ["a", "b", "c", "d", "e"]) pump.push(spawn(id), 0);
    for (const [i, id] of ["a", "b", "c", "d", "e"].entries())
      pump.push(ev({ type: "order.queued", orderId: `o${i}`, botId: id }), 0);
    for (let t = 300; t < 1200; t += 16) pump.frame(t);
    expect(pump.view().flights).toHaveLength(FLIGHT_LANE);
    const epoch = pump.view().epoch;
    pump.push(ev({ type: "build.started", prompt: "q" }, "b2"), 1200);
    pump.frame(1600);
    expect(pump.view().state.buildId).toBe("b2");
    expect(pump.view().flights).toEqual([]);
    expect(pump.view().epoch).toBeGreaterThan(epoch);
  });
  it("an ask between two bots flies; a note to the customer does not", () => {
    const pump = createBurrowPump(() => true);
    for (const e of [
      ev({ type: "build.started", prompt: "p" }),
      spawn("a"),
      spawn("b", "scribe"),
      ev({ type: "message.sent", from: "a", to: "b", kind: "ask", text: "Which key?" }),
      ev({ type: "message.sent", from: "a", to: "customer", kind: "ask", text: "Which colour?" }),
    ])
      pump.push(e, 0);
    pump.frame(1);
    pump.frame(2);
    expect(pump.view().flights.map((f) => [f.from, f.to])).toEqual([["a", "b"]]);
  });
});

describe("work bubble text", () => {
  it("keeps the newest words, cut at a word with an ellipsis, short enough for three lines", () => {
    const long =
      "Scene first, then the player. Coyote time on the jump, 90 ms. Wiring the lantern touch to the win check.";
    const t = tail(long);
    expect(t.length).toBeLessThanOrEqual(BUBBLE_CHARS);
    expect(t.startsWith("…")).toBe(true);
    expect(long.endsWith(t.slice(1))).toBe(true);
    expect(long.includes(` ${t.slice(1)}`)).toBe(true); // a whole first word, not a cut one
    expect(tail("Short and sweet.")).toBe("Short and sweet.");
    expect(tail("x".repeat(100)).length).toBe(BUBBLE_CHARS);
  });
});
