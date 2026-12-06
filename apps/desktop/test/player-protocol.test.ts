import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FrameToParent, ParentToFrame, PlayerConnect } from "../src/shared/player-protocol";

const tinyBlueprint: unknown = JSON.parse(
  readFileSync(
    new URL("../../../packages/contracts/fixtures/tiny-blueprint.json", import.meta.url),
    "utf8",
  ),
);

describe("PlayerConnect", () => {
  it("accepts exactly { kind: 'connect' }", () => {
    expect(PlayerConnect.safeParse({ kind: "connect" }).success).toBe(true);
  });

  it.each([
    ["null", null],
    ["a string", "connect"],
    ["another kind", { kind: "load" }],
    ["extra keys", { kind: "connect", port: 1 }],
  ])("rejects %s", (_name, value) => {
    expect(PlayerConnect.safeParse(value).success).toBe(false);
  });
});

describe("ParentToFrame", () => {
  it("accepts a load with a valid blueprint", () => {
    const parsed = ParentToFrame.safeParse({ kind: "load", blueprint: tinyBlueprint });
    expect(parsed.success).toBe(true);
    if (parsed.success && parsed.data.kind === "load") {

    }
  });

  it("accepts a theme message with or without reducedMotion, rejects a non-boolean", () => {
    const base = { kind: "theme", tokens: {}, mode: "dark" };
    expect(ParentToFrame.safeParse(base).success).toBe(true);
    expect(ParentToFrame.safeParse({ ...base, reducedMotion: true }).success).toBe(true);
    expect(ParentToFrame.safeParse({ ...base, reducedMotion: "yes" }).success).toBe(false);
  });

  it.each([{ kind: "unload" }, { kind: "state" }])("accepts %o", (value) => {
    expect(ParentToFrame.safeParse(value).success).toBe(true);
  });

  it.each([
    ["null", null],
    ["no kind", { blueprint: tinyBlueprint }],
    ["an unknown kind", { kind: "eval", code: "1" }],
    ["a frame-to-parent kind", { kind: "ready" }],
    ["load without a blueprint", { kind: "load" }],
    ["load with an invalid blueprint", { kind: "load", blueprint: { gameType: "mystery" } }],
    ["unload with extra keys", { kind: "unload", now: true }],
    ["load with extra keys", { kind: "load", blueprint: tinyBlueprint, script: "x" }],
  ])("rejects %s", (_name, value) => {
    expect(ParentToFrame.safeParse(value).success).toBe(false);
  });
});

describe("FrameToParent", () => {
  it.each([
    { kind: "ready" },
    { kind: "loaded" },
    { kind: "error", message: "boom" },
    { kind: "state", value: { placeId: "place.a", player: { x: 1, y: 3 }, ready: true } },
  ])("accepts %o", (value) => {
    expect(FrameToParent.safeParse(value).success).toBe(true);
  });

  it.each([
    ["null", null],
    ["an unknown kind", { kind: "navigate", url: "https://example.com" }],
    ["an error without a message", { kind: "error" }],
    ["an oversized error message", { kind: "error", message: "x".repeat(2001) }],
    ["state without a value", { kind: "state" }],
    [
      "state with a malformed value",
      { kind: "state", value: { placeId: "p", player: { x: "1" } } },
    ],
    ["ready with extra keys", { kind: "ready", html: "<b>" }],
  ])("rejects %s", (_name, value) => {
    expect(FrameToParent.safeParse(value).success).toBe(false);
  });
});

describe("theme and clue-gained messages", () => {
  it("accepts theme parent->frame and rejects bad ones", () => {
    expect(
      ParentToFrame.safeParse({ kind: "theme", tokens: { "--bg": "#fff" }, mode: "dark" }).success,
    ).toBe(true);
    expect(ParentToFrame.safeParse({ kind: "theme", tokens: {}, mode: "sepia" }).success).toBe(
      false,
    );
    expect(
      ParentToFrame.safeParse({ kind: "theme", tokens: { a: 1 }, mode: "light" }).success,
    ).toBe(false);
    expect(ParentToFrame.safeParse({ kind: "theme", mode: "light" }).success).toBe(false);
  });
  it("accepts clue-gained frame->parent and rejects bad ones", () => {
    expect(FrameToParent.safeParse({ kind: "clue-gained", clueId: "c1", text: "t" }).success).toBe(
      true,
    );
    expect(FrameToParent.safeParse({ kind: "clue-gained", clueId: "c1" }).success).toBe(false);
    expect(
      FrameToParent.safeParse({ kind: "clue-gained", clueId: "c1", text: "t", x: 1 }).success,
    ).toBe(false);
  });
});

describe("quotes and open-settings messages", () => {
  const quotes = {

      quote: "I wish you wouldn't squeeze so.",
      chapter: 11,

    },

  };
  const load = (q: unknown) =>
    ParentToFrame.safeParse({ kind: "load", blueprint: tinyBlueprint, quotes: q });
  it("accepts a load carrying a quotes map (optional chapterTitle)", () => {
    expect(load(quotes).success).toBe(true);
  });
  it.each([
    ["a quote with no chapter", { "char.a": { quote: "x" } }],
    ["a non-integer chapter", { "char.a": { quote: "x", chapter: 1.5 } }],
    ["an extra key", { "char.a": { quote: "x", chapter: 1, html: "<b>" } }],
  ])("rejects quotes with %s", (_name, bad) => {
    expect(load(bad).success).toBe(false);
  });
  it("accepts a label-only dataset quote and rejects junk labels", () => {



  });
  it("accepts open-settings frame->parent and rejects extra keys", () => {
    expect(FrameToParent.safeParse({ kind: "open-settings" }).success).toBe(true);
    expect(FrameToParent.safeParse({ kind: "open-settings", x: 1 }).success).toBe(false);
  });
});
