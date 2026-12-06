import { describe, expect, it } from "vitest";
import { z } from "zod";
import { toCliJsonSchema } from "../src/providers/claude/schema";

describe("toCliJsonSchema", () => {
  it("drops $schema and keeps an object root", () => {
    const out = toCliJsonSchema(z.object({ a: z.string() }));
    expect(out).not.toHaveProperty("$schema");
    expect(out.type).toBe("object");
  });

  it("converts tuples (prefixItems) to items + min/maxItems, recursively", () => {
    const out = toCliJsonSchema(
      z.object({ pos: z.tuple([z.number(), z.number()]), n: z.array(z.tuple([z.string()])) }),
    );
    expect(JSON.stringify(out)).not.toContain("prefixItems");
    const props = out.properties as Record<string, Record<string, unknown>>;
    expect(props.pos).toMatchObject({ type: "array", minItems: 2, maxItems: 2 });
    expect(props.pos?.items).toBeDefined();
  });

  it("converts a nested object with tuples and a literal tag with no prefixItems or $schema", () => {
    const nested = z.object({
      kind: z.literal("mystery"),
      rooms: z.array(z.object({ id: z.string(), pos: z.tuple([z.number(), z.number()]) })),
    });
    const out = toCliJsonSchema(nested);
    const s = JSON.stringify(out);
    expect(s).not.toContain("prefixItems");
    expect(s).not.toContain("$schema");
    expect(out.type).toBe("object");
  });

  it("throws when the root is not an object", () => {
    const union = z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("a") }),
      z.object({ kind: z.literal("b") }),
    ]);
    expect(() => toCliJsonSchema(union)).toThrow(/object/);
    expect(() => toCliJsonSchema(z.string())).toThrow(/object/);
  });

  it("throws a clear error on rest tuples", () => {
    expect(() => toCliJsonSchema(z.object({ t: z.tuple([z.string()], z.number()) }))).toThrow(
      /rest/i,
    );
  });
});
