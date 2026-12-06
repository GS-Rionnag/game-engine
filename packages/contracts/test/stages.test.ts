import { describe, expect, it } from "vitest";
import { z } from "zod";
import { Question } from "../src/stages";

describe("Question", () => {
  it("is a CLI-safe object-root JSON schema", () => {
    const json = z.toJSONSchema(Question);
    expect(json.type).toBe("object");
    const text = JSON.stringify(json);
    expect(text).not.toContain("prefixItems");
    expect(text).not.toContain("propertyNames");
  });

  it("needs 2-4 options", () => {
    const q = (options: string[]) => ({ id: "q", text: "t", options, default: "a" });
    expect(Question.safeParse(q(["a", "b"])).success).toBe(true);
    expect(Question.safeParse(q(["a"])).success).toBe(false);
    expect(Question.safeParse(q(["a", "b", "c", "d", "e"])).success).toBe(false);
  });
});
