import { z } from "zod";

function convertTuples(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(convertTuples);
  if (node === null || typeof node !== "object") return node;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) out[key] = convertTuples(value);
  const prefix = out.prefixItems;
  if (Array.isArray(prefix)) {
    if (out.items !== undefined && out.items !== false) {
      throw new Error("Rest tuples (z.tuple([...], rest)) are not supported in CLI output schemas");
    }
    // Heterogeneous tuples collapse to items.anyOf; per-position types are
    // re-validated by zod after the call.
    const { prefixItems: _drop, ...rest } = out;
    const first = prefix[0];
    const uniform = prefix.every((p) => JSON.stringify(p) === JSON.stringify(first));
    return {
      ...rest,
      items: uniform && first !== undefined ? first : { anyOf: prefix },
      minItems: prefix.length,
      maxItems: prefix.length,
    };
  }
  return out;
}

/** zod schema -> JSON Schema accepted by `claude --json-schema` (object root, no tuples, no $schema). */
export function toCliJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const raw = z.toJSONSchema(schema) as Record<string, unknown>;
  const { $schema: _dropped, ...rest } = raw;
  const converted = convertTuples(rest) as Record<string, unknown>;
  if (converted.type !== "object") {
    throw new Error('Claude CLI output schema must have a root of type "object"');
  }
  return converted;
}
