import { TextEntry } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import type { TextDraft } from "../src/runtime/game";
import { createTextLog, hookCanvasText } from "../src/runtime/text-log";

const draft = (text: string, source: TextDraft["source"] = "engine"): TextDraft => ({
  text,
  source,
});

describe("text log", () => {
  it("merges consecutive frames into one run; a gap starts a new run; sources stay apart", () => {
    const log = createTextLog();
    for (const f of [1, 2, 3, 5]) {
      log.observe(f, [draft("Score 1")]);
      if (f === 2 || f === 3) log.observe(f, [draft("Score 1", "canvas")]);
    }
    expect(log.since(0, 100)).toEqual([
      { f: 1, until: 3, text: "Score 1", source: "engine" },
      { f: 2, until: 3, text: "Score 1", source: "canvas" },
      { f: 5, until: 5, text: "Score 1", source: "engine" },
    ]);
    expect(log.since(4, 100).map((e) => e.f)).toEqual([5]);
    expect(log.since(0, 2)).toHaveLength(2);
  });

  it("observing the same frame twice is idempotent", () => {
    const log = createTextLog();
    log.observe(4, [draft("Hi")]);
    log.observe(4, [draft("Hi"), draft("Hi")]);
    expect(log.since(0, 10)).toEqual([{ f: 4, until: 4, text: "Hi", source: "engine" }]);
  });

  it("trims, drops empty text, caps at 500 chars without splitting a surrogate pair", () => {
    const log = createTextLog();
    const long = `${"a".repeat(499)}😀tail`;
    log.observe(0, [draft("  padded  "), draft("   "), draft(long)]);
    const [a, b] = log.since(0, 10);
    expect(a?.text).toBe("padded");
    expect(b?.text).toHaveLength(499);
    for (const e of log.since(0, 10)) expect(TextEntry.parse(e)).toEqual(e);
  });

  it("keeps boxes; bounds are the latest frame's; full logs drop and count", () => {
    const log = createTextLog(2);
    log.observe(0, [{ text: "A", source: "dom", box: { x: 1, y: 2, w: 3, h: 4 } }]);
    log.observe(1, [
      { text: "B", source: "dom", box: { x: 5, y: 6, w: 7, h: 8, clipped: true } },
      { text: "C", source: "dom", box: { x: Number.NaN, y: 0, w: 1, h: 1 } },
      draft("D"),
    ]);
    expect(log.since(0, 10).map((e) => e.text)).toEqual(["A", "B"]);
    expect(log.since(0, 10)[0]?.box).toEqual({ x: 1, y: 2, w: 3, h: 4, text: "A", clipped: false });
    expect(log.bounds(10)).toEqual([{ x: 5, y: 6, w: 7, h: 8, text: "B", clipped: true }]);
    expect(log.dropped()).toBe(2);
    log.clear();
    expect(log.since(0, 10)).toEqual([]);
    expect(log.bounds(10)).toEqual([]);
  });
});

describe("canvas text hook", () => {
  class Ctx {
    canvas = { width: 100, height: 50 };
    calls: string[] = [];
    fillText(t: string, _x: number, _y: number, _mw?: number) {
      this.calls.push(t);
    }
    strokeText(t: string, _x: number, _y: number) {
      this.calls.push(`s:${t}`);
    }
    measureText(t: string) {
      return { width: t.length * 10, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 };
    }
  }

  it("reports fill/stroke text with a box and still draws", () => {
    const seen: TextDraft[] = [];
    const undo = hookCanvasText([Ctx.prototype], (d) => seen.push(d));
    const c = new Ctx();
    c.fillText("Hello", 10, 20);
    c.fillText("Wide text here", 95, 20, 30);
    c.strokeText("Out", 0, 4);
    expect(c.calls).toEqual(["Hello", "Wide text here", "s:Out"]);
    expect(seen).toEqual([
      { text: "Hello", source: "canvas", box: { x: 10, y: 12, w: 50, h: 10, clipped: false } },
      {
        text: "Wide text here",
        source: "canvas",
        box: { x: 95, y: 12, w: 30, h: 10, clipped: true },
      },
      { text: "Out", source: "canvas", box: { x: 0, y: -4, w: 30, h: 10, clipped: true } },
    ]);
    undo();
    c.fillText("after", 0, 20);
    expect(seen).toHaveLength(3);
  });

  it("a throwing sink never breaks drawing", () => {
    const undo = hookCanvasText([Ctx.prototype], () => {
      throw new Error("boom");
    });
    const c = new Ctx();
    expect(() => c.fillText("x", 1, 1)).not.toThrow();
    expect(c.calls).toEqual(["x"]);
    undo();
  });

  it("locked wrappers cannot be replaced by game code", () => {
    class Locked extends Ctx {}
    const proto = Object.create(Ctx.prototype) as Ctx;
    Object.defineProperty(proto, "fillText", {
      value: Ctx.prototype.fillText,
      writable: true,
      configurable: true,
    });
    const seen: string[] = [];
    hookCanvasText([proto], (d) => seen.push(d.text), true);
    expect(() => Object.defineProperty(proto, "fillText", { value: () => {} })).toThrow(TypeError);
    const c = Object.create(proto) as Ctx;
    c.calls = [];
    c.canvas = { width: 1, height: 1 };
    c.fillText("kept", 0, 0);
    expect(seen).toEqual(["kept"]);
    expect(new Locked()).toBeInstanceOf(Ctx);
  });
});
