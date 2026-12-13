import { describe, expect, it } from "vitest";
import { chapterLabel, segmentPassage, toRoman } from "./passage";

describe("toRoman", () => {
  it("formats chapter numbers", () => {
    expect(toRoman(1)).toBe("I");
    expect(toRoman(4)).toBe("IV");
    expect(toRoman(11)).toBe("XI");
    expect(toRoman(12)).toBe("XII");
    expect(toRoman(49)).toBe("XLIX");
    expect(toRoman(1994)).toBe("MCMXCIV");
  });
  it("falls back to arabic for values roman numerals cannot show", () => {
    expect(toRoman(0)).toBe("0");
    expect(toRoman(-3)).toBe("-3");
    expect(toRoman(2.5)).toBe("2.5");
  });
});

describe("chapterLabel", () => {
  it("uses the world's citation unit and numerals", () => {
    expect(chapterLabel(11)).toBe("Chapter XI");
    expect(chapterLabel(3, { unit: "Episode", numerals: "arabic" })).toBe("Episode 3");
  });
});

describe("segmentPassage", () => {
  const text = "The Mayor sat. The clerk stood.\n\nAnd that's the vault.";
  it("splits text into plain runs and cited spans, per paragraph", () => {
    const out = segmentPassage(text, [
      { id: "clerk", start: 15, end: 30 },
      { id: "mayor", start: 0, end: 13 },
      { id: "vault", start: 44, end: 53 },
    ]);
    expect(out).toEqual([
      [
        { kind: "span", spanId: "mayor", text: "The Mayor sat", last: true },
        { kind: "text", text: ". " },
        { kind: "span", spanId: "clerk", text: "The clerk stood", last: true },
        { kind: "text", text: "." },
      ],
      [
        { kind: "text", text: "And that's " },
        { kind: "span", spanId: "vault", text: "the vault", last: true },
        { kind: "text", text: "." },
      ],
    ]);
  });
  it("clamps out-of-range offsets and drops empty or overlapping spans", () => {
    const out = segmentPassage("abcdef", [
      { id: "a", start: -4, end: 2 },
      { id: "overlap", start: 1, end: 4 },
      { id: "empty", start: 3, end: 3 },
      { id: "tail", start: 4, end: 99 },
    ]);
    expect(out).toEqual([
      [
        { kind: "span", spanId: "a", text: "ab", last: true },
        { kind: "text", text: "cd" },
        { kind: "span", spanId: "tail", text: "ef", last: true },
      ],
    ]);
  });
  it("splits a span that crosses a paragraph break; only the last part carries the footnote", () => {
    const out = segmentPassage("one two\n\nthree four", [{ id: "x", start: 4, end: 14 }]);
    expect(out).toEqual([
      [
        { kind: "text", text: "one " },
        { kind: "span", spanId: "x", text: "two", last: false },
      ],
      [
        { kind: "span", spanId: "x", text: "three", last: true },
        { kind: "text", text: " four" },
      ],
    ]);
  });
  it("returns one paragraph for text with no spans", () => {
    expect(segmentPassage("plain", [])).toEqual([[{ kind: "text", text: "plain" }]]);
  });
});
