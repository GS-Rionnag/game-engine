import { describe, expect, it } from "vitest";
import {
  buildStrip,
  type CrowdMember,
  type CrowdStatus,
  needsYouCount,
  needsYouTitle,
} from "../src/renderer/burrow/director/crowd-strip-model";

const many = (status: CrowdStatus, n: number, waitReason?: CrowdMember["waitReason"]) =>
  Array.from({ length: n }, (): CrowdMember => ({ status, ...(waitReason ? { waitReason } : {}) }));

describe("buildStrip", () => {
  it("reads like the spec: needs-you first, then working, queued, napping", () => {
    const strip = buildStrip([
      ...many("sleeping", 3),
      ...many("working", 4),
      ...many("queued", 3, "quota"),
      ...many("idle", 2),
      ...many("needs-you", 1),
    ]);
    expect(strip.map((s) => s.text).join(" · ")).toBe(
      "waiting on you 1 · working 4 · queued 3 (quota) · napping 5",
    );
    expect(strip.map((s) => s.state)).toEqual(["needs-you", "working", "queued", "napping"]);
  });

  it("leaves out groups nobody is in, and is empty for an empty crew", () => {
    expect(buildStrip([...many("working", 2)]).map((s) => s.state)).toEqual(["working"]);
    expect(buildStrip([])).toEqual([]);
  });

  it("counts idle and sleeping bots together as napping", () => {
    const [nap] = buildStrip([...many("idle", 2), ...many("sleeping", 1)]);
    expect(nap).toMatchObject({ state: "napping", count: 3, text: "napping 3" });
  });

  it("names the most common wait reason of the queued bots in plain words", () => {
    const strip = buildStrip([...many("queued", 2, "crew"), ...many("queued", 1, "quota")]);
    expect(strip[0]?.text).toBe("queued 3 (crew full)");
    expect(strip[0]?.reason).toBe("crew full");
  });

  it("breaks a tie by priority, quota first, so the answer never depends on bot order", () => {
    const a = buildStrip([...many("queued", 2, "dependency"), ...many("queued", 2, "quota")]);
    const b = buildStrip([...many("queued", 2, "quota"), ...many("queued", 2, "dependency")]);
    expect(a[0]?.reason).toBe("quota");
    expect(b[0]?.reason).toBe("quota");
  });

  it("uses a plain phrase for every wait reason", () => {
    const phrase = (r: NonNullable<CrowdMember["waitReason"]>) =>
      buildStrip(many("queued", 1, r))[0]?.reason;
    expect(phrase("quota")).toBe("quota");
    expect(phrase("memory")).toBe("low memory");
    expect(phrase("crew")).toBe("crew full");
    expect(phrase("renderer")).toBe("renderer busy");
    expect(phrase("scope")).toBe("area in use");
    expect(phrase("dependency")).toBe("waiting on others");
  });

  it("shows no parentheses for queued bots without a reason, and ignores reasons on other bots", () => {
    const strip = buildStrip([
      ...many("queued", 2),
      { status: "working", waitReason: "quota" },
      { status: "needs-you", waitReason: "memory" },
    ]);
    expect(strip.map((s) => s.text)).toEqual(["waiting on you 1", "working 1", "queued 2"]);
  });

  it("gives a screen-reader description with the count first", () => {
    const strip = buildStrip([...many("needs-you", 1), ...many("queued", 3, "quota")]);
    expect(strip.map((s) => s.description)).toEqual(["1 waiting on you", "3 queued (quota)"]);
  });
});

describe("needsYouCount and the window title", () => {
  it("counts only the bots waiting on the user", () => {
    expect(needsYouCount([...many("needs-you", 2), ...many("working", 5)])).toBe(2);
    expect(needsYouCount([])).toBe(0);
  });

  it("mirrors the count in front of the base title, and leaves the title alone at zero", () => {
    expect(needsYouTitle(1, "Character Engine")).toBe("1 waiting on you · Character Engine");
    expect(needsYouTitle(2, "")).toBe("2 waiting on you");
    expect(needsYouTitle(0, "Character Engine")).toBe("Character Engine");
  });
});
