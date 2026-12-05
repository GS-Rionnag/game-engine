import { describe, expect, it } from "vitest";
import { DEFAULT_PALETTE, paletteFromTokens, parseCssColor } from "../src/view/palette";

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
      "--ce-line": "#3a4460",
      "--ce-cue-go": "#00ff00",
      "--w-thread": "#f0525a",
      "--w-piece": "#eeeae0",
      "--w-piece-ink": "#2846a0",
      "--ce-text": "#eceae3",
    });
    expect(p.background).toBe(0x0f1320);
    expect(p.floor).toBe(0x171d2e);
    expect(p.exit).toBe(0x00ff00);
    expect(p.object).toBe(0xf0525a);
    expect(p.player).toBe(0xeeeae0);
    expect(p.label).toBe(0xeceae3);
  });
  it("falls back per colour for missing or unparseable tokens", () => {
    const p = paletteFromTokens({ "--ce-board": "#171d2e", "--ce-line": "nonsense" });
    expect(p.floor).toBe(0x171d2e);
    expect(p.wall).toBe(DEFAULT_PALETTE.wall);
    expect(p.exit).toBe(DEFAULT_PALETTE.exit);
  });
});
