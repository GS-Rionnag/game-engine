/**
 * Z-L1c: L1 run 3 quit mid-build (exit 0, no summary) when the tester's pool window closed — the studio CLI has no
 * main window, so `window-all-closed` fired. The policy never quits on it in the CLI, and a quit there always ends
 * with one summary line.
 */
import { describe, expect, it } from "vitest";
import {
  quitsWhenAllWindowsClosed,
  STUDIO_CLI_QUIT_GRACE_MS,
  studioCliQuitLine,
} from "../src/main/quit-policy";

describe("quit policy (Z-L1c)", () => {
  it("the studio CLI never quits when its last (pool) window closes; the normal app does, except on macOS", () => {
    for (const platform of ["win32", "linux", "darwin"]) {
      expect(quitsWhenAllWindowsClosed({ platform, studioCli: true }), platform).toBe(false);
    }
    expect(quitsWhenAllWindowsClosed({ platform: "win32", studioCli: false })).toBe(true);
    expect(quitsWhenAllWindowsClosed({ platform: "linux", studioCli: false })).toBe(true);
    expect(quitsWhenAllWindowsClosed({ platform: "darwin", studioCli: false })).toBe(false);
  });

  it("a quit's fallback summary is one studioMake line the L runs can read", () => {
    const line = studioCliQuitLine("the app quit before the build ended");
    expect(JSON.parse(line)).toEqual({
      studioMake: { ok: false, status: "quit", reason: "the app quit before the build ended" },
    });
    expect(line).not.toContain("\n");
    expect(STUDIO_CLI_QUIT_GRACE_MS).toBeGreaterThan(5_000);
  });
});
