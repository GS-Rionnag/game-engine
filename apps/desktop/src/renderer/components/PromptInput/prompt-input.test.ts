import { describe, expect, it } from "vitest";
import { countMessage, promptStatus } from "./prompt-input";

describe("promptStatus", () => {
  it("is ok and not submittable when empty or only whitespace", () => {
    expect(promptStatus("", 100)).toEqual({
      count: 0,
      remaining: 100,
      level: "ok",
      canSubmit: false,
    });
    expect(promptStatus("  \n ", 100).canSubmit).toBe(false);
  });

  it("allows submit for real text under the limit", () => {
    expect(promptStatus("A detective game", 100)).toMatchObject({ level: "ok", canSubmit: true });
  });

  it("warns from 90% and still allows submit at exactly the limit", () => {
    expect(promptStatus("x".repeat(89), 100).level).toBe("ok");
    expect(promptStatus("x".repeat(90), 100).level).toBe("near");
    expect(promptStatus("x".repeat(100), 100)).toMatchObject({ level: "near", canSubmit: true });
  });

  it("blocks submit over the limit and reports how far over", () => {
    const s = promptStatus("x".repeat(112), 100);
    expect(s).toMatchObject({ level: "over", remaining: -12, canSubmit: false });
  });
});

describe("countMessage", () => {
  it("says nothing while the count is fine", () => {
    expect(countMessage(promptStatus("hello", 100))).toBe("");
  });

  it("tells the user how many characters are left, singular and plural", () => {
    expect(countMessage(promptStatus("x".repeat(95), 100))).toBe("5 characters left.");
    expect(countMessage(promptStatus("x".repeat(99), 100))).toBe("1 character left.");
  });

  it("tells the user how to fix an over-long prompt", () => {
    expect(countMessage(promptStatus("x".repeat(101), 100))).toBe(
      "Shorten this by 1 character to continue.",
    );
    expect(countMessage(promptStatus("x".repeat(112), 100))).toBe(
      "Shorten this by 12 characters to continue.",
    );
  });
});
