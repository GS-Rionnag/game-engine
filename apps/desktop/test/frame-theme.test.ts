import { describe, expect, it } from "vitest";
import { acceptThemeTokens } from "../src/player-frame/theme";

describe("acceptThemeTokens", () => {
  it("keeps only --ce-* and --w-* names with safe values", () => {
    const out = acceptThemeTokens({
      "--ce-canvas": "#121726",
      "--w-thread-wash": "rgba(240, 82, 90, 0.2)",
      "--ce-shadow-1": "0 1px 2px rgba(0, 0, 0, 0.3)",
      "--evil": "#fff",
      background: "red",
      "--ce-x": "url(https://evil.example/x.png)",
      "--ce-y": "a;b",
      "--ce-z": "x".repeat(300),
      "--ce-w": "expression(1){",
    });
    expect(out).toEqual({
      "--ce-canvas": "#121726",
      "--w-thread-wash": "rgba(240, 82, 90, 0.2)",
      "--ce-shadow-1": "0 1px 2px rgba(0, 0, 0, 0.3)",
    });
  });
});
