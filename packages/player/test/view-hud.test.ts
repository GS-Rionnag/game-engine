import { describe, expect, it } from "vitest";
import { hudChips } from "../src/view/hud";

describe("hudChips", () => {
  it("lists Notebook then Accuse with their keys", () => {
    const chips = hudChips({ clueCount: 0, mode: "world" });
    expect(chips.map((c) => [c.key, c.label, c.panel])).toEqual([
      ["C", "Notebook", "notebook"],
      ["A", "Accuse", "accuse"],
    ]);
  });
  it("shows the clue count on the notebook only once there is one", () => {
    expect(hudChips({ clueCount: 0, mode: "world" })[0]?.count).toBeUndefined();
    expect(hudChips({ clueCount: 3, mode: "world" })[0]?.count).toBe(3);
    expect(hudChips({ clueCount: 3, mode: "world" })[1]?.count).toBeUndefined();
  });
  it("marks the open panel active and dims the HUD while something else has focus", () => {
    const open = hudChips({ clueCount: 1, mode: "notebook" });
    expect(open.map((c) => c.active)).toEqual([true, false]);
    expect(open.every((c) => !c.dimmed)).toBe(true);
    for (const mode of ["dialogue", "ended"] as const) {
      expect(hudChips({ clueCount: 1, mode }).every((c) => c.dimmed)).toBe(true);
    }
    const idle = hudChips({ clueCount: 1, mode: "world" });
    expect(idle.every((c) => !c.dimmed && !c.active)).toBe(true);
  });
});
