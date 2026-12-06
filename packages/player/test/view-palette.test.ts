import { describe, expect, it } from "vitest";
import {
  DEFAULT_PALETTE,
  DEFAULT_TOKENS,
  isDarkPalette,
  paletteFromTokens,
  parseCssColor,
} from "../src/view/palette";

describe("parseCssColor", () => {
  it("parses hex and rgb()/rgba() forms", () => {
    expect(parseCssColor("#e9ece8")).toBe(0xe9ece8);
    expect(parseCssColor("#FA0")).toBe(0xffaa00);
    expect(parseCssColor("rgb(18, 23, 38)")).toBe(0x121726);
    expect(parseCssColor("rgba(240, 82, 90, 0.2)")).toBe(0xf0525a);
  });
  it("returns undefined for anything else", () => {
    for (const bad of ["", "transparent", "var(--x)", "#12", "#gggggg", "rgb(300,0,0)", "red"]) {
      expect(parseCssColor(bad)).toBeUndefined();
    }
  });
});

describe("paletteFromTokens", () => {
  it("maps tokens onto the scene palette", () => {
    const p = paletteFromTokens({
      "--ce-board-well": "#0f1320",
      "--ce-board": "#171d2e",
      "--w-board-line": "#6a84d6",
      "--w-thread": "#f0525a",
      "--w-piece": "#eeeae0",
      "--w-piece-ink": "#2846a0",
      "--ce-accent-fill": "#3554b8",
      "--ce-accent": "#8ea6f5",
      "--ce-on-accent": "#ffffff",
      "--ce-text-muted": "#a3a9ba",
    });
    expect(p.background).toBe(0x0f1320);
    expect(p.floor).toBe(0x171d2e);
    expect(p.line).toBe(0x6a84d6);
    expect(p.thread).toBe(0xf0525a);
    expect(p.piece).toBe(0xeeeae0);
    expect(p.pieceInk).toBe(0x2846a0);
    expect(p.playerFill).toBe(0x3554b8);
    expect(p.playerRing).toBe(0x8ea6f5);
    expect(p.playerInk).toBe(0xffffff);
    expect(p.label).toBe(0xa3a9ba);
  });
  it("falls back per colour for missing or unparseable tokens", () => {
    const p = paletteFromTokens({ "--ce-board": "#171d2e", "--w-board-line": "nonsense" });
    expect(p.floor).toBe(0x171d2e);
    expect(p.line).toBe(DEFAULT_PALETTE.line);
    expect(p.thread).toBe(DEFAULT_PALETTE.thread);
  });
  it("defaults to the light porcelain tokens", () => {
    expect(DEFAULT_PALETTE).toEqual(paletteFromTokens(DEFAULT_TOKENS));
    expect(DEFAULT_PALETTE.floor).toBe(0xf4f5f1);
  });
});

describe("isDarkPalette", () => {
  it("is true for a dark ground only", () => {
    expect(isDarkPalette(paletteFromTokens({ "--ce-board-well": "#0f1320" }))).toBe(true);
    expect(isDarkPalette(DEFAULT_PALETTE)).toBe(false);
  });
});
