import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { windowBackground } from "../src/main/window-theme";

const css = readFileSync(new URL("../src/renderer/theme/tokens.css", import.meta.url), "utf8");
const canvas = (block: string): string | undefined =>
  new RegExp(String.raw`${block}\s*\{[^}]*--ce-canvas:\s*(#[0-9a-fA-F]{6})`).exec(css)?.[1];

describe("windowBackground", () => {
  it("is the canvas token of the resolved theme", () => {
    expect(windowBackground("light", true)).toBe(canvas(":root"));
    expect(windowBackground("dark", false)).toBe(canvas(String.raw`\[data-theme="dark"\]`));
  });
  it("follows the OS only in system mode", () => {
    expect(windowBackground("system", true)).toBe(windowBackground("dark", false));
    expect(windowBackground("system", false)).toBe(windowBackground("light", true));
  });
});
