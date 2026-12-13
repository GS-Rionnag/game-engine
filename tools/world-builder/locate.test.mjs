import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { locate } from "./locate.mjs";

const book =
  "CHAPTER I.\nTamsin had grown very tired of sitting by her hives\non the terrace, and of having no rain to wait for.\n" +
  "CHAPTER II.\n“I’m late!” said the clerk — and ran. ‘Oh dear!’";
const chapters = [
  { chapter: 1, title: "One", start: 0, end: 114 },
  { chapter: 2, title: "Two", start: 114, end: book.length },
];

describe("locate", () => {
  it("finds an exact quote and slice equals it", () => {
    const q = "very tired of sitting";
    const r = locate(book, chapters, 1, q);
    expect(r).not.toBeNull();
    expect(book.slice(r.start, r.end)).toBe(q);
  });
  it("matches across a line break", () => {
    const r = locate(book, chapters, 1, "sitting by her hives on the terrace");
    expect(r).not.toBeNull();
    expect(book.slice(r.start, r.end)).toBe("sitting by her hives\non the terrace");
  });
  it("matches straight apostrophes/quotes against curly text", () => {
    const r = locate(book, chapters, 2, '"I\'m late!" said the clerk');
    expect(r).not.toBeNull();
    expect(book.slice(r.start, r.end)).toBe("“I’m late!” said the clerk");
  });
  it("matches -- against an em dash", () => {
    const r = locate(book, chapters, 2, "clerk -- and ran");
    expect(book.slice(r.start, r.end)).toBe("clerk — and ran");
  });
  it("falls back to the whole book when the chapter is wrong", () => {
    const r = locate(book, chapters, 1, "Oh dear!");
    expect(book.slice(r.start, r.end)).toBe("Oh dear!");
  });
  it("returns null for a paraphrase", () => {
    expect(locate(book, chapters, 1, "Tamsin was getting quite weary of sitting")).toBeNull();
  });
});

describe("locate CLI", () => {
  it("drops fake quotes and entities left without sources", () => {
    const dir = mkdtempSync(join(tmpdir(), "locate-"));
    writeFileSync(join(dir, "book.txt"), book);
    writeFileSync(join(dir, "chapters.json"), JSON.stringify(chapters));
    const extract = {
      characters: [
        {
          id: "char.tamsin",
          sources: [
            { chapter: 1, quote: "very tired of sitting" },
            { chapter: 1, quote: "invented" },
          ],
          speech: { sampleLines: ['"I\'m late!"', "never said this"] },
        },
        { id: "char.ghost", sources: [{ chapter: 1, quote: "a totally fake quote" }] },
      ],
      places: [],
      objects: [],
      events: [],
      rules: [],
    };
    const file = join(dir, "ch01.json");
    writeFileSync(file, JSON.stringify(extract));
    const out = execFileSync(
      "node",
      [
        "tools/world-builder/locate.mjs",
        file,
        "--book",
        join(dir, "book.txt"),
        "--chapters",
        join(dir, "chapters.json"),
      ],
      { encoding: "utf8" },
    );
    const res = JSON.parse(readFileSync(join(dir, "ch01.located.json"), "utf8"));
    expect(res.characters.map((c) => c.id)).toEqual(["char.tamsin"]);
    const [s] = res.characters[0].sources;
    expect(res.characters[0].sources).toHaveLength(1);
    expect(book.slice(s.start, s.end)).toBe(s.quote);
    expect(res.characters[0].speech.sampleLines).toHaveLength(1);
    expect(out).toMatch(/char\.ghost/);
  });
});
