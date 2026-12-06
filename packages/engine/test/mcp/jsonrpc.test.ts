import { describe, expect, it } from "vitest";
import {
  errorResponse,
  INTERNAL_ERROR,
  INVALID_PARAMS,
  INVALID_REQUEST,
  JSONRPC_LIMITS,
  METHOD_NOT_FOUND,
  PARSE_ERROR,
  parseBody,
  resultResponse,
} from "../../src/mcp/jsonrpc";

const parse = (raw: string, allowBatch = false) => parseBody(raw, { allowBatch });
const first = (raw: string) => {
  const r = parse(raw);
  if (!r.ok) throw new Error("expected a parsed body");
  return r.items[0];
};
const invalid = (code: number) => ({ ok: false, error: { error: { code } } });

describe("error builders", () => {
  it("uses the JSON-RPC 2.0 codes", () => {
    expect([
      PARSE_ERROR,
      INVALID_REQUEST,
      METHOD_NOT_FOUND,
      INVALID_PARAMS,
      INTERNAL_ERROR,
    ]).toEqual([-32700, -32600, -32601, -32602, -32603]);
  });

  it("builds an error response and keeps data only when given", () => {
    expect(errorResponse(7, METHOD_NOT_FOUND, "Method not found")).toEqual({
      jsonrpc: "2.0",
      id: 7,
      error: { code: -32601, message: "Method not found" },
    });
    expect(errorResponse(null, INVALID_PARAMS, "bad", { x: 1 }).error.data).toEqual({ x: 1 });
  });

  it("builds a result response", () => {
    expect(resultResponse("a", { ok: true })).toEqual({
      jsonrpc: "2.0",
      id: "a",
      result: { ok: true },
    });
  });
});

describe("parseBody: single messages", () => {
  it("parses a request", () => {
    expect(first('{"jsonrpc":"2.0","id":1,"method":"ping"}')).toEqual({
      ok: true,
      message: { kind: "request", id: 1, method: "ping", params: undefined },
    });
  });

  it("parses a request with a string id and params", () => {
    expect(first('{"jsonrpc":"2.0","id":"x","method":"tools/list","params":{"a":1}}')).toEqual({
      ok: true,
      message: { kind: "request", id: "x", method: "tools/list", params: { a: 1 } },
    });
  });

  it("parses a notification (no id)", () => {
    expect(first('{"jsonrpc":"2.0","method":"notifications/initialized"}')).toEqual({
      ok: true,
      message: { kind: "notification", method: "notifications/initialized", params: undefined },
    });
  });

  it("parses a result response and an error response", () => {
    expect(first('{"jsonrpc":"2.0","id":3,"result":{}}')).toEqual({
      ok: true,
      message: { kind: "response", id: 3 },
    });
    expect(first('{"jsonrpc":"2.0","id":3,"error":{"code":-1,"message":"no"}}')).toEqual({
      ok: true,
      message: { kind: "response", id: 3 },
    });
  });
});

describe("parseBody: rejections", () => {
  it("bad JSON is a parse error with a null id", () => {
    expect(parse("{not json")).toEqual({
      ok: false,
      error: errorResponse(null, PARSE_ERROR, "Parse error"),
    });
  });

  it("empty and whitespace bodies are parse errors", () => {
    expect(parse("")).toMatchObject(invalid(PARSE_ERROR));
    expect(parse("   ")).toMatchObject(invalid(PARSE_ERROR));
  });

  it("an oversize body is an invalid request, never parsed", () => {
    const raw = `{"jsonrpc":"2.0","id":1,"method":"ping","params":{"p":"${"a".repeat(JSONRPC_LIMITS.messageBytes)}"}}`;
    expect(parse(raw)).toMatchObject(invalid(INVALID_REQUEST));
  });

  it("counts bytes, not UTF-16 units", () => {
    const pad = "é".repeat(JSONRPC_LIMITS.messageBytes / 2);
    const raw = `{"jsonrpc":"2.0","id":1,"method":"ping","params":{"p":"${pad}"}}`;
    expect(raw.length).toBeLessThan(JSONRPC_LIMITS.messageBytes);
    expect(parse(raw)).toMatchObject(invalid(INVALID_REQUEST));
  });

  it("a wrong or missing jsonrpc version is an invalid request that echoes a valid id", () => {
    for (const raw of [
      '{"jsonrpc":"1.0","id":5,"method":"ping"}',
      '{"id":5,"method":"ping"}',
      '{"jsonrpc":2,"id":5,"method":"ping"}',
    ]) {
      expect(first(raw)).toEqual({
        ok: false,
        error: errorResponse(5, INVALID_REQUEST, "Invalid Request"),
      });
    }
  });

  it("a request with a null, boolean, container, fractional or oversize id is invalid", () => {
    const long = JSON.stringify("a".repeat(300));
    for (const id of ["null", "true", "[]", "{}", "1.5", long]) {
      expect(first(`{"jsonrpc":"2.0","id":${id},"method":"ping"}`)).toMatchObject(
        invalid(INVALID_REQUEST),
      );
    }
  });

  it("a response without an id is invalid", () => {
    expect(first('{"jsonrpc":"2.0","result":{}}')).toMatchObject({
      ok: false,
      error: { id: null },
    });
  });

  it("a response needs exactly one of result and error", () => {
    for (const raw of [
      '{"jsonrpc":"2.0","id":1,"result":{},"error":{"code":1,"message":"x"}}',
      '{"jsonrpc":"2.0","id":1}',
    ]) {
      expect(first(raw)).toMatchObject(invalid(INVALID_REQUEST));
    }
  });

  it("method must be a non-empty bounded string", () => {
    for (const m of ["1", '""', "null", JSON.stringify("m".repeat(200))]) {
      expect(first(`{"jsonrpc":"2.0","id":1,"method":${m}}`)).toMatchObject(
        invalid(INVALID_REQUEST),
      );
    }
  });

  it("params must be an object when present", () => {
    for (const p of ["1", '"s"', "null", "true", "[]", "[1]"]) {
      expect(first(`{"jsonrpc":"2.0","id":1,"method":"ping","params":${p}}`)).toMatchObject(
        invalid(INVALID_PARAMS),
      );
    }
  });

  it("a notification with bad params is still a notification, params dropped", () => {
    for (const p of ["5", "null", "[1]"]) {
      expect(first(`{"jsonrpc":"2.0","method":"notifications/initialized","params":${p}}`)).toEqual(
        {
          ok: true,
          message: { kind: "notification", method: "notifications/initialized", params: undefined },
        },
      );
    }
  });

  it("deeply nested params are refused", () => {
    const n = JSONRPC_LIMITS.depth + 5;
    const deep = `${"[".repeat(n)}${"]".repeat(n)}`;
    expect(first(`{"jsonrpc":"2.0","id":1,"method":"ping","params":{"d":${deep}}}`)).toMatchObject(
      invalid(INVALID_REQUEST),
    );
  });

  it("a top-level scalar is an invalid request", () => {
    expect(parse("42")).toMatchObject(invalid(INVALID_REQUEST));
    expect(parse("null")).toMatchObject(invalid(INVALID_REQUEST));
  });
});

describe("parseBody: batches", () => {
  const two =
    '[{"jsonrpc":"2.0","id":1,"method":"ping"},{"jsonrpc":"2.0","method":"notifications/initialized"}]';
  const pings = (n: number) =>
    JSON.stringify(
      Array.from({ length: n }, (_, i) => ({ jsonrpc: "2.0", id: i, method: "ping" })),
    );

  it("refuses a batch unless allowed", () => {
    expect(parse(two)).toMatchObject({
      ok: false,
      error: { id: null, error: { code: INVALID_REQUEST } },
    });
  });

  it("parses a batch when allowed, keeping order and per-item errors", () => {
    const r = parse('[{"jsonrpc":"2.0","id":1,"method":"ping"},{"nope":1}]', true);
    expect(r.ok && r.batch).toBe(true);
    expect(r.ok && r.items.map((i) => i.ok)).toEqual([true, false]);
  });

  it("refuses an empty batch and one over the limit", () => {
    expect(parse("[]", true)).toMatchObject(invalid(INVALID_REQUEST));
    expect(parse(pings(JSONRPC_LIMITS.batch + 1), true)).toMatchObject(invalid(INVALID_REQUEST));
  });

  it("accepts a batch at exactly the limit", () => {
    expect(parse(pings(JSONRPC_LIMITS.batch), true)).toMatchObject({ ok: true, batch: true });
  });
});
