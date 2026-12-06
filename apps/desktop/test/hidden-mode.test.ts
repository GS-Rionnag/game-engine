import { describe, expect, it } from "vitest";
import { hiddenWindowOptions, isHidden, parseWindowSize } from "../src/main/hidden-mode";

describe("hidden mode", () => {
  it("is on only for CE_HIDDEN=1", () => {
    expect(isHidden({ CE_HIDDEN: "1" })).toBe(true);
    expect(isHidden({})).toBe(false);
    expect(isHidden({ CE_HIDDEN: "0" })).toBe(false);
  });
  it("parses the size with a 1280x800 default", () => {
    expect(parseWindowSize("1024x768")).toEqual({ width: 1024, height: 768 });
    expect(parseWindowSize("nope")).toEqual({ width: 1280, height: 800 });
    expect(parseWindowSize(undefined)).toEqual({ width: 1280, height: 800 });
  });
  it("never shows, focuses or appears in the taskbar, and sits off-screen", () => {
    expect(hiddenWindowOptions({ CE_WINDOW_SIZE: "900x700" })).toMatchObject({
      width: 900,
      height: 700,
      x: -32000,
      y: -32000,
      show: false,
      focusable: false,
      skipTaskbar: true,
      paintWhenInitiallyHidden: true,
    });
  });
});
