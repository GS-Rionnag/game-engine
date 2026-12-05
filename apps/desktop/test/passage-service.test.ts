import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createPassageService, passageWindow } from "../src/main/passage-service";

describe("passageWindow", () => {
  const book = "0123456789".repeat(10); // 100 chars
  it("adds context on both sides and reports quote offsets", () => {
    const w = passageWindow(book, { start: 40, end: 50 }, { start: 0, end: 100 }, 5);
    expect(w).toEqual({
      text: book.slice(35, 55),
      start: 35,
      end: 55,
      quoteStart: 5,
      quoteEnd: 15,
    });
  });
  it("clamps to the chapter, not the book", () => {
    const w = passageWindow(book, { start: 22, end: 30 }, { start: 20, end: 33 }, 50);
    expect(w).toMatchObject({ start: 20, end: 33, quoteStart: 2, quoteEnd: 10 });
    expect(w.text).toBe(book.slice(20, 33));
  });
  it("rejects a quote outside the chapter or inverted", () => {
    expect(() => passageWindow(book, { start: 10, end: 30 }, { start: 20, end: 33 }, 5)).toThrow();
    expect(() => passageWindow(book, { start: 30, end: 25 }, { start: 20, end: 33 }, 5)).toThrow();
    expect(() =>
      passageWindow(book, { start: 20, end: 200 }, { start: 20, end: 300 }, 5),
    ).toThrow();
  });
});

describe("passage service", () => {
  async function fixture() {
    const dir = await mkdtemp(path.join(os.tmpdir(), "ce-passage-"));
    const sources = path.join(dir, "w1", "sources");
    await mkdir(sources, { recursive: true });
    await writeFile(path.join(sources, "book.txt"), "abcdefghijklmnopqrstuvwxyz");
    await writeFile(
      path.join(sources, "chapters.json"),
      JSON.stringify([{ chapter: 1, title: "One", start: 2, end: 20 }]),
    );
    return dir;
  }
  it("reads the book and clamps to the chapter", async () => {
    const get = createPassageService(await fixture());
    const r = await get({ worldId: "w1", chapter: 1, start: 4, end: 8, context: 10 });
    expect(r).toEqual({ text: "cdefghijklmnopqr", start: 2, end: 18, quoteStart: 2, quoteEnd: 6 });
  });
  it("uses a default context and rejects unknown chapters and bad payloads", async () => {
    const get = createPassageService(await fixture());
    await expect(get({ worldId: "w1", chapter: 9, start: 4, end: 8 })).rejects.toThrow();
    await expect(get({ worldId: "../w1", chapter: 1, start: 4, end: 8 })).rejects.toThrow();
    await expect(
      get({ worldId: "w1", chapter: 1, start: 4, end: 8, context: 9999 }),
    ).rejects.toThrow();
  });
});
