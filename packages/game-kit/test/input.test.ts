import type { ActionMap, InputEvent } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import {
  createActionMap,
  createInput,
  type DeviceSource,
  type HoldPlan,
  type InputQueue,
} from "../src/runtime/input";

const CONTROLS: ActionMap = {
  pointer: false,
  actions: [
    { id: "left", label: "Left", keys: ["ArrowLeft", "KeyA"] },
    { id: "right", label: "Right", keys: ["ArrowRight", "KeyD"] },
    { id: "jump", label: "Jump", keys: ["Space"], mouse: ["left"], gamepad: ["button0"] },
  ],
};

/** `held()` after applying each frame in [from, to). */
function heldSequence(input: InputQueue, from: number, to: number): string[] {
  const out: string[] = [];
  for (let f = from; f < to; f++) {
    input.apply(f);
    out.push(input.held().join("+") || "-");
  }
  return out;
}

describe("action map", () => {
  it("maps keys (case-folded), mouse buttons and gamepad inputs to actions", () => {
    const m = createActionMap(CONTROLS);
    expect(m.actions).toEqual(["left", "right", "jump"]);
    expect(m.fromKey("KeyA")).toBe("left");
    expect(m.fromKey("keya")).toBe("left");
    expect(m.fromKey("KeyZ")).toBeUndefined();
    expect(m.fromMouse("left")).toBe("jump");
    expect(m.fromGamepad("button0")).toBe("jump");
    expect(m.has("jump")).toBe(true);
    expect(m.has("fly")).toBe(false);
  });
});

describe("frame-keyed input queue", () => {
  it("a hold spanning frames, then its release, gives the right held sequence and edges", () => {
    const input = createInput(CONTROLS);
    const h: HoldPlan = input.hold(["right"], 3, {}, 2);
    expect(h).toEqual({ from: 2, releaseAt: 5, frames: 3 });
    expect(input.scheduled()).toEqual([
      { f: 2, a: "right", d: true },
      { f: 5, a: "right", d: false },
    ]);
    const seq: string[] = [];
    for (let f = 0; f < 7; f++) {
      input.apply(f);
      seq.push(
        `${input.held().join("+") || "-"}${input.pressed("right") ? "↓" : ""}${input.released("right") ? "↑" : ""}`,
      );
    }
    expect(seq).toEqual(["-", "-", "right↓", "right", "right", "-↑", "-"]);
  });

  it("press and release in the same frame: held stays up, but both edges fire (a fast tap is not lost)", () => {
    const input = createInput(CONTROLS);
    input.press("jump", 1);
    input.release("jump", 1);
    input.apply(0);
    input.apply(1);
    expect(input.held()).toEqual([]);
    expect(input.isDown("jump")).toBe(false);
    expect(input.pressed("jump")).toBe(true);
    expect(input.released("jump")).toBe(true);
    input.apply(2);
    expect(input.pressed("jump")).toBe(false);
    expect(input.released("jump")).toBe(false);
    expect(input.recorded()).toEqual([
      { f: 1, a: "jump", d: true },
      { f: 1, a: "jump", d: false },
    ]);
  });

  it("back-to-back holds: the release and re-press share a frame, so held never drops", () => {
    const input = createInput(CONTROLS);
    input.hold(["jump"], 2, {}, 0);
    input.hold(["jump"], 2, {}, 2);
    expect(heldSequence(input, 0, 5)).toEqual(["jump", "jump", "jump", "jump", "-"]);
  });

  it("rePress forces one released frame first", () => {
    const input = createInput(CONTROLS);
    input.hold(["jump"], 2, {}, 0);
    const h = input.hold(["jump"], 2, { rePress: true }, 2);
    expect(h).toEqual({ from: 2, releaseAt: 5, frames: 3 });
    expect(heldSequence(input, 0, 6)).toEqual(["jump", "jump", "-", "jump", "jump", "-"]);
  });

  it("tap is down one frame and up the next", () => {
    const input = createInput(CONTROLS);
    input.tap("jump", 3);
    expect(heldSequence(input, 0, 6)).toEqual(["-", "-", "-", "jump", "-", "-"]);
  });

  it("held() is sorted and deduplicated; a redundant press is not recorded", () => {
    const input = createInput(CONTROLS);
    input.press("right", 0);
    input.press("left", 0);
    input.press("right", 1);
    input.apply(0);
    input.apply(1);
    expect(input.held()).toEqual(["left", "right"]);
    expect(input.pressed("right")).toBe(false);
    expect(input.recorded()).toHaveLength(2);
  });

  it("same-frame events keep insertion order; later frames sort after", () => {
    const input = createInput(CONTROLS);
    input.press("left", 4);
    input.press("jump", 2);
    input.release("jump", 2);
    input.press("right", 2);
    expect(input.scheduled().map((e) => `${e.f}${e.a}${e.d ? "+" : "-"}`)).toEqual([
      "2jump+",
      "2jump-",
      "2right+",
      "4left+",
    ]);
  });

  it("defaults to the next frame to apply; refuses the past, unknown actions and bad frames", () => {
    const input = createInput(CONTROLS);
    expect(input.cursor()).toBe(0);
    input.apply(0);
    input.apply(1);
    expect(input.cursor()).toBe(2);
    input.press("left");
    expect(input.scheduled()).toEqual([{ f: 2, a: "left", d: true }]);
    expect(() => input.press("left", 1)).toThrow(RangeError);
    expect(() => input.press("fly", 3)).toThrow(/unknown action/);
    expect(() => input.press("left", 2.5)).toThrow(RangeError);
    expect(() => input.apply(1)).toThrow(RangeError);
    expect(() => input.hold([], 3)).toThrow(RangeError);
    expect(() => input.hold(["left", "left"], 3)).toThrow(RangeError);
    expect(() => input.hold(["left"], 0)).toThrow(RangeError);
  });

  it("devices: keys, mouse and pad schedule at the cursor; two keys for one action act as one", () => {
    const input = createInput(CONTROLS);
    expect(input.device("key", "ArrowLeft", true)).toBe(true);
    const key: DeviceSource = "key";
    expect(input.device(key, "KeyQ", true)).toBe(false);
    input.apply(0);
    expect(input.device("key", "KeyA", true)).toBe(true); // second key for "left": no new event
    expect(input.device("key", "ArrowLeft", false)).toBe(true); // KeyA still down
    input.apply(1);
    expect(input.held()).toEqual(["left"]);
    input.device("key", "KeyA", false);
    input.device("mouse", "left", true);
    input.apply(2);
    expect(input.held()).toEqual(["jump"]);
    input.device("mouse", "left", false);
    input.apply(3);
    expect(input.held()).toEqual([]);
    expect(input.recorded()).toEqual([
      { f: 0, a: "left", d: true },
      { f: 2, a: "left", d: false },
      { f: 2, a: "jump", d: true },
      { f: 3, a: "jump", d: false },
    ]);
  });

  it("a fed route applies its events exactly at their frames and blocks live devices meanwhile", () => {
    const events: InputEvent[] = [
      { f: 1, a: "right", d: true },
      { f: 3, a: "jump", d: true },
      { f: 3, a: "jump", d: false },
      { f: 4, a: "right", d: false },
    ];
    const input = createInput(CONTROLS);
    input.feed(events);
    expect(input.device("key", "KeyA", true)).toBe(false);
    expect(heldSequence(input, 0, 5)).toEqual(["-", "right", "right", "right", "-"]);
    expect(input.recorded()).toEqual(events);
    expect(input.device("key", "KeyA", true)).toBe(true); // the feed is used up
  });

  it("toRoute keeps the recorded events before endFrame", () => {
    const input = createInput(CONTROLS);
    input.tap("jump", 1);
    heldSequence(input, 0, 4);
    const r = input.toRoute({
      seed: 7,
      endFrame: 2,
      won: true,
      checkpoints: [{ f: 0, h: "0123456789abcdef" }],
    });
    expect(r).toEqual({
      v: 1,
      seed: 7,
      endFrame: 2,
      won: true,
      events: [{ f: 1, a: "jump", d: true }],
      checkpoints: [{ f: 0, h: "0123456789abcdef" }],
    });
  });

  it("releaseAllNow drops pending input and releases held keys at the cursor frame, recorded", () => {
    const input = createInput(CONTROLS);
    input.press("left", 0);
    input.press("right", 0);
    input.release("left", 9);
    input.apply(0);
    input.apply(1);
    input.releaseAllNow();
    expect(input.held()).toEqual([]);
    expect(input.scheduled()).toEqual([]);
    input.press("jump");
    input.apply(2);
    expect(input.released("left")).toBe(true); // the release edge belongs to frame 2
    expect(input.pressed("jump")).toBe(true);
    expect(input.recorded().slice(2)).toEqual([
      { f: 2, a: "left", d: false },
      { f: 2, a: "right", d: false },
      { f: 2, a: "jump", d: true },
    ]);
  });

  it("reset clears everything", () => {
    const input = createInput(CONTROLS);
    input.press("left", 0);
    input.apply(0);
    input.press("right", 3);
    input.reset();
    expect(input.cursor()).toBe(0);
    expect(input.held()).toEqual([]);
    expect(input.scheduled()).toEqual([]);
    expect(input.recorded()).toEqual([]);
  });
});
