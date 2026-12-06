import { describe, expect, it } from "vitest";
import { FrameToParent, ParentToFrame, PlayerConnect } from "../src/shared/player-protocol";

describe("PlayerConnect", () => {
  it("accepts exactly { kind: 'connect' }", () => {
    expect(PlayerConnect.safeParse({ kind: "connect" }).success).toBe(true);
  });

  it.each([
    ["null", null],
    ["a string", "connect"],
    ["another kind", { kind: "unload" }],
    ["extra keys", { kind: "connect", port: 1 }],
  ])("rejects %s", (_name, value) => {
    expect(PlayerConnect.safeParse(value).success).toBe(false);
  });
});

describe("ParentToFrame", () => {
  it("accepts a theme message with or without reducedMotion, rejects a non-boolean", () => {
    const base = { kind: "theme", tokens: { "--bg": "#fff" }, mode: "dark" };
    expect(ParentToFrame.safeParse(base).success).toBe(true);
    expect(ParentToFrame.safeParse({ ...base, reducedMotion: true }).success).toBe(true);
    expect(ParentToFrame.safeParse({ ...base, reducedMotion: "yes" }).success).toBe(false);
  });

  it("rejects a bad theme mode, non-string tokens and a missing tokens map", () => {
    expect(ParentToFrame.safeParse({ kind: "theme", tokens: {}, mode: "sepia" }).success).toBe(
      false,
    );
    expect(
      ParentToFrame.safeParse({ kind: "theme", tokens: { a: 1 }, mode: "light" }).success,
    ).toBe(false);
    expect(ParentToFrame.safeParse({ kind: "theme", mode: "light" }).success).toBe(false);
  });

  it("accepts unload", () => {
    expect(ParentToFrame.safeParse({ kind: "unload" }).success).toBe(true);
  });

  it.each([
    ["null", null],
    ["no kind", { tokens: {} }],
    ["an unknown kind", { kind: "eval", code: "1" }],
    ["a removed kind", { kind: "load" }],
    ["a frame-to-parent kind", { kind: "ready" }],
    ["unload with extra keys", { kind: "unload", now: true }],
  ])("rejects %s", (_name, value) => {
    expect(ParentToFrame.safeParse(value).success).toBe(false);
  });
});

describe("FrameToParent", () => {
  it.each([
    { kind: "ready" },
    { kind: "loaded" },
    { kind: "error", message: "boom" },
    { kind: "open-settings" },
  ])("accepts %o", (value) => {
    expect(FrameToParent.safeParse(value).success).toBe(true);
  });

  it.each([
    ["null", null],
    ["an unknown kind", { kind: "navigate", url: "https://example.com" }],
    ["a removed kind", { kind: "clue-gained", clueId: "c", text: "t" }],
    ["an error without a message", { kind: "error" }],
    ["an oversized error message", { kind: "error", message: "x".repeat(2001) }],
    ["ready with extra keys", { kind: "ready", html: "<b>" }],
    ["open-settings with extra keys", { kind: "open-settings", x: 1 }],
  ])("rejects %s", (_name, value) => {
    expect(FrameToParent.safeParse(value).success).toBe(false);
  });
});
