import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ProviderError, type ProviderEvent } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import { parseClaudeStream } from "../src/providers/claude/stream";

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
