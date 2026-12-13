import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ProviderError, type ProviderEvent } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import { parseClaudeStream, SCHEMA_FAILURE } from "../src/providers/claude/stream";

function fixture(name: string): AsyncIterable<string> {
  const text = readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)), "utf8");
  return (async function* () {
    for (const l of text.split(/\r?\n/)) yield l;
  })();
}

async function failure(name: string): Promise<ProviderError> {
  try {
    await parseClaudeStream(fixture(name));
  } catch (e) {
    if (e instanceof ProviderError) return e;
    throw e;
  }
  throw new Error("expected rejection");
}

describe("parseClaudeStream", () => {
  it("returns structured output, cost and duration, and emits events", async () => {
    const events: ProviderEvent[] = [];
    const r = await parseClaudeStream(fixture("success.jsonl"), (e) => events.push(e));
    expect(r.structured).toEqual({
      title: "The Case of the Bottled Storm",
      suspects: ["Wick Pollard", "Silas Thorne", "Widow Fenn"],
    });
    expect(r.costUsd).toBeCloseTo(0.0161774);
    expect(r.durationMs).toBe(1672);
    expect(events).toContainEqual({ type: "text-delta", text: "Investigating" });
    expect(events.filter((e) => e.type === "tool")).toEqual([{ type: "tool", name: "Read" }]);
    expect(events.filter((e) => e.type === "rate-limit")).toEqual([
      {
        type: "rate-limit",
        status: "allowed",
        window: "five_hour",
        utilization: 0.09,
        resetsAt: 1796507400,
      },
    ]);
  });

  it("reads cache read/creation tokens from a cache miss and then a cache hit", async () => {
    const lines = readFileSync(
      fileURLToPath(new URL("./fixtures/b0/result-cache-miss-then-hit.jsonl", import.meta.url)),
      "utf8",
    )
      .split(/\r?\n/)
      .filter((l) => l.trim() !== "");
    const one = (line: string | undefined) =>
      parseClaudeStream(
        (async function* () {
          yield line ?? "";
        })(),
      );
    const miss = await one(lines[0]);
    expect(miss.usage).toMatchObject({ cacheReadTokens: 1087, cacheCreationTokens: 3386 });
    const hit = await one(lines[1]);
    expect(hit.usage).toMatchObject({ cacheReadTokens: 4473, cacheCreationTokens: 0 });
    expect(hit.usage).toMatchObject({ inputTokens: 2, outputTokens: 51 });
  });

  it("leaves cache usage out when the result carries none", async () => {
    const r = await parseClaudeStream(fixture("success.jsonl"));
    expect(r.usage?.cacheReadTokens).toBeUndefined();
  });

  it("maps input_json_delta partial_json to live text-delta events", async () => {
    const events: ProviderEvent[] = [];
    await parseClaudeStream(fixture("success.jsonl"), (e) => events.push(e));
    const texts = events.flatMap((e) => (e.type === "text-delta" ? [e.text] : []));
    expect(texts).toEqual(["Investigating", '{"title"', ':"The Case"']);
  });

  it("rejects bad-output when there is no result line", async () => {
    expect((await failure("malformed.jsonl")).kind).toBe("bad-output");
  });

  it("rejects bad-output when structured_output is missing", async () => {
    const lines = (async function* () {
      yield '{"type":"result","subtype":"success","is_error":false,"duration_ms":1}';
    })();
    await expect(parseClaudeStream(lines)).rejects.toMatchObject({ kind: "bad-output" });
  });

  it("rejects exited on a generic error result", async () => {
    const e = await failure("error.jsonl");
    expect(e.kind).toBe("exited");
    expect(e.message).toContain("maximum number of turns");
  });

  it("rejects not-signed-in on an auth error", async () => {
    expect((await failure("not-signed-in.jsonl")).kind).toBe("not-signed-in");
  });

  it("rejects rate-limited when status is rejected, with resetsAt", async () => {
    const e = await failure("rate-limited.jsonl");
    expect(e.kind).toBe("rate-limited");
    expect(e.resetsAt).toBe(1796507400);
  });

  it("rejects rate-limited when the error text mentions a rate limit", async () => {
    const lines = (async function* () {
      yield '{"type":"result","is_error":true,"result":"API Error: 429 rate limit exceeded"}';
    })();
    await expect(parseClaudeStream(lines)).rejects.toMatchObject({ kind: "rate-limited" });
  });
});

describe("parseClaudeStream structured errors", () => {
  it("parses a real CLI capture", async () => {
    const events: ProviderEvent[] = [];
    const r = await parseClaudeStream(fixture("real-success.jsonl"), (e) => events.push(e));
    expect(r.structured).toEqual({ names: ["Gammer Rook", "Silas Thorne"] });
    expect(events.some((e) => e.type === "text-delta")).toBe(true);
    const rl = events.filter((e) => e.type === "rate-limit");
    expect(rl).toHaveLength(1);
    expect(rl[0]).toMatchObject({ utilization: 0.15 });
  });

  it("classifies api_error_status 401 as not-signed-in", async () => {
    expect((await failure("not-signed-in-real.jsonl")).kind).toBe("not-signed-in");
  });

  it("classifies an api 404 model error as exited with its message", async () => {
    const e = await failure("api-404.jsonl");
    expect(e.kind).toBe("exited");
    expect(e.message).toContain("selected model");
  });

  it("does not treat a bare 401 or 429 in arbitrary text as auth or rate limit", async () => {
    const lines = (async function* () {
      yield '{"type":"result","is_error":true,"result":"Processed 4290 rows, error at line 401"}';
    })();
    await expect(parseClaudeStream(lines)).rejects.toMatchObject({ kind: "exited" });
  });

  it("classifies api_error_status 429 as rate-limited", async () => {
    const lines = (async function* () {
      yield '{"type":"result","is_error":true,"api_error_status":429,"result":"slow down"}';
    })();
    await expect(parseClaudeStream(lines)).rejects.toMatchObject({ kind: "rate-limited" });
  });

  it("uses errors[] then subtype when result is absent", async () => {
    const a = (async function* () {
      yield '{"type":"result","subtype":"error_during_execution","is_error":true,"errors":["boom","bang"]}';
    })();
    await expect(parseClaudeStream(a)).rejects.toMatchObject({ message: "boom; bang" });
    const b = (async function* () {
      yield '{"type":"result","subtype":"error_during_execution","is_error":true}';
    })();
    await expect(parseClaudeStream(b)).rejects.toMatchObject({ message: "error_during_execution" });
  });
});

describe("result endings (R1 A7, S1 rows 5a–5c)", () => {
  const parse = (o: object) =>
    parseClaudeStream(
      (async function* () {
        yield JSON.stringify({ type: "result", ...o });
      })(),
    ).catch((e: unknown) => e as ProviderError);

  it("only `success` with no structured_output is a schema failure; stops are `exited`; every failure keeps its cost", async () => {
    const gaveUp = await parse({
      subtype: "success",
      is_error: false,
      terminal_reason: "completed",
      result: "The StructuredOutput call was rejected again.",
      total_cost_usd: 0.12,
    });
    expect(gaveUp).toMatchObject({
      kind: "bad-output",
      message: SCHEMA_FAILURE.noStructuredOutput,
      costUsd: 0.12,
    });
    const exhausted = await parse({
      subtype: "error_max_structured_output_retries",
      is_error: true,
      total_cost_usd: 0.2,
    });
    expect(exhausted).toMatchObject({
      kind: "bad-output",
      message: SCHEMA_FAILURE.retriesExhausted,
      costUsd: 0.2,
    });
    const turns = await parse({
      subtype: "error_max_turns",
      is_error: true,
      terminal_reason: "max_turns",
      errors: ["Reached maximum number of turns (5)"],
      total_cost_usd: 0.3,
    });
    expect(turns).toMatchObject({ kind: "exited", costUsd: 0.3 });
    // a budget (or turn) stop the CLI did not flag is_error is still a stop, never a bad report
    const budget = await parse({
      subtype: "error_max_budget_usd",
      is_error: false,
      total_cost_usd: 1.01,
    });
    expect(budget).toMatchObject({
      kind: "exited",
      message: "error_max_budget_usd",
      costUsd: 1.01,
    });
  });
});
