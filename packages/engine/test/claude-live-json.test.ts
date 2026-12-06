import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { createProgressFeed } from "../src/providers/claude/adapter";
import { createLiveJson, type FieldDelta } from "../src/providers/claude/live-json";

const b0 = (name: string) => fileURLToPath(new URL(`./fixtures/b0/${name}`, import.meta.url));

/** mulberry32: a tiny seeded PRNG so chunk sizes are reproducible. */
function rng(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function chunk(text: string, rand: () => number, min = 1, max = 40): string[] {
  const out: string[] = [];
  for (let i = 0; i < text.length; ) {
    const n = min + Math.floor(rand() * (max - min + 1));
    out.push(text.slice(i, i + n));
    i += n;
  }
  return out;
}

/** Concatenates deltas per field path. */
function collect(deltas: FieldDelta[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const d of deltas) out[d.fieldPath] = (out[d.fieldPath] ?? "") + d.textDelta;
  return out;
}

function feedAll(parts: string[]): Record<string, string> {
  const r = createLiveJson();
  return collect(parts.flatMap((p) => r.push(p)));
}

/** Every string leaf of a value, keyed by the path format the reader uses. */
function stringLeaves(
  v: unknown,
  path = "",
  out: Record<string, string> = {},
): Record<string, string> {
  if (typeof v === "string") {
    if (v !== "" && path !== "") out[path] = v;
  } else if (Array.isArray(v)) {
    for (const [i, x] of v.entries()) stringLeaves(x, `${path}[${i}]`, out);
  } else if (typeof v === "object" && v !== null) {
    for (const [k, x] of Object.entries(v)) stringLeaves(x, path === "" ? k : `${path}.${k}`, out);
  }
  return out;
}

type Line = {
  type: string;
  event?: {
    type: string;
    index?: number;
    delta?: { type: string; partial_json?: string };
  };
  structured_output?: unknown;
};

function fixtureLines(name: string): Line[] {
  return readFileSync(b0(name), "utf8")
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((l) => JSON.parse(l) as Line);
}

describe("createLiveJson", () => {
  it("emits string values only, with their paths", () => {
    const got = feedAll(['{"a": "hi", "n": 5, "t": true, "z": null, "k": {"x": ["p", "q"]}}']);
    expect(got).toEqual({ a: "hi", "k.x[0]": "p", "k.x[1]": "q" });
  });

  it("builds paths through nested arrays and objects", () => {
    const got = feedAll([
      '{"dialogue": {"nodes": [{"text": "zero"}, {"text": "one"}, {"id": 3, "text": "two", "choices": ["a", {"label": "b"}]}]}}',
    ]);
    expect(got).toEqual({
      "dialogue.nodes[0].text": "zero",
      "dialogue.nodes[1].text": "one",
      "dialogue.nodes[2].text": "two",
      "dialogue.nodes[2].choices[0]": "a",
      "dialogue.nodes[2].choices[1].label": "b",
    });
  });

  it("never emits keys, even when the key text is streaming", () => {
    const r = createLiveJson();
    expect(r.push('{"long_key_na')).toEqual([]);
    expect(r.push('me": "v')).toEqual([{ fieldPath: "long_key_name", textDelta: "v" }]);
    expect(r.push("al")).toEqual([{ fieldPath: "long_key_name", textDelta: "al" }]);
  });

  it("grows a string across pushes and keeps the path", () => {
    const r = createLiveJson();
    expect(r.push('{"a": [1, "he')).toEqual([{ fieldPath: "a[1]", textDelta: "he" }]);
    expect(r.push("llo")).toEqual([{ fieldPath: "a[1]", textDelta: "llo" }]);
    expect(r.push('", "wor')).toEqual([{ fieldPath: "a[2]", textDelta: "wor" }]);
  });

  it("decodes escapes, including escaped quotes and unicode", () => {
    const text = 'say "hi"\n\ttab \\ back / é \u{1F600}  ';
    const json = JSON.stringify({ s: text });
    expect(feedAll([json])).toEqual({ s: text });
    // JSON.stringify keeps non-ASCII raw; force \u escapes and a surrogate pair too.
    const escaped = '{"s": "caf\\u00e9 \\ud83d\\ude00 \\"q\\" \\/ \\b\\f\\n\\r\\t \\\\"}';
    expect(feedAll([escaped])).toEqual({ s: JSON.parse(escaped).s });
  });

  it("decodes escapes split at every possible position", () => {
    const escaped = '{"s": "a\\u00e9b\\ud83d\\ude00c\\"d\\\\e\\nf"}';
    const expected = JSON.parse(escaped).s;
    for (let cut = 1; cut < escaped.length; cut++) {
      expect(feedAll([escaped.slice(0, cut), escaped.slice(cut)])).toEqual({ s: expected });
    }
    // and one char at a time
    expect(feedAll(escaped.split(""))).toEqual({ s: expected });
  });

  it("never throws on malformed or partial input", () => {
    const junk = [
      "",
      "}}}}",
      "]]",
      '{"a" "b"}',
      '{"a": }',
      '{"a": "x\\q"}',
      '{"a": "\\uZZZZ"}',
      '{"a": tru, "b": "ok"}',
      "[[[[",
      '"top-level"',
      "\u0000\u0001 garbage",
      '{"a": "x',
    ];
    for (const j of junk) {
      expect(() => feedAll([j])).not.toThrow();
      expect(() => feedAll(j.split(""))).not.toThrow();
    }
  });

  it("keeps emitting after a stray character", () => {
    expect(feedAll(['{"a": "one", #!? "b": "two"}'])).toEqual({ a: "one", b: "two" });
  });

  it("reset() starts a fresh document", () => {
    const r = createLiveJson();
    r.push('{"a": "abc');
    r.reset();
    expect(r.push('{"b": "x"}')).toEqual([{ fieldPath: "b", textDelta: "x" }]);
  });

  it("is linear: a large document in 1-char pushes stays fast", () => {
    const big = JSON.stringify({
      items: Array.from({ length: 3000 }, (_, i) => `item ${i} ${"x".repeat(40)}`),
    });
    const r = createLiveJson();
    const t0 = performance.now();
    let n = 0;
    for (const c of big) n += r.push(c).length;
    expect(n).toBeGreaterThan(big.length / 2);
    expect(performance.now() - t0).toBeLessThan(2000);
  });

  it("replays the B0 stream fixture in seeded random chunk sizes to the final output's text", () => {
    const lines = fixtureLines("structured-output-stream.jsonl");
    const whole = lines
      .filter((l) => l.event?.delta?.type === "input_json_delta")
      .map((l) => l.event?.delta?.partial_json ?? "")
      .join("");
    const structured = lines.find((l) => l.type === "result")?.structured_output;
    const expected = stringLeaves(structured);
    expect(Object.keys(expected).length).toBeGreaterThan(1);
    for (const seed of [1, 2, 3, 42, 1234]) {
      expect(feedAll(chunk(whole, rng(seed)))).toEqual(expected);
    }
    // and exactly as the CLI chopped it
    const asStreamed = lines
      .filter((l) => l.event?.delta?.type === "input_json_delta")
      .map((l) => l.event?.delta?.partial_json ?? "");
    expect(feedAll(asStreamed)).toEqual(expected);
  });
});

/** Replays a fixture's stream_event lines through the adapter's progress feed. */
function replay(name: string, feed: ReturnType<typeof createProgressFeed>): void {
  for (const l of fixtureLines(name)) if (l.type === "stream_event") feed.line(JSON.stringify(l));
  feed.end();
}

describe("progress feed (stream lines to onProgress)", () => {
  const sink = () => {
    const calls: FieldDelta[] = [];
    return {
      calls,
      onProgress: (fieldPath: string, textDelta: string) => calls.push({ fieldPath, textDelta }),
    };
  };

  it("streams the B0 fixture's fields; concatenated deltas equal the final output", () => {
    const s = sink();
    replay("structured-output-stream.jsonl", createProgressFeed(s.onProgress, 0));
    const structured = fixtureLines("structured-output-stream.jsonl").find(
      (l) => l.type === "result",
    )?.structured_output;
    expect(collect(s.calls)).toEqual(stringLeaves(structured));
    expect(s.calls.some((c) => c.fieldPath === "")).toBe(false);
  });

  it('retry fixture: a new StructuredOutput attempt resets (fieldPath ""), provisional text is superseded', () => {
    const s = sink();
    replay("structured-output-retry.jsonl", createProgressFeed(s.onProgress, 0));
    const resetAt = s.calls.findIndex((c) => c.fieldPath === "");
    expect(s.calls[0]?.fieldPath).toBe("s"); // attempt 1 streamed text first
    expect(resetAt).toBeGreaterThan(0);
    expect(s.calls[resetAt]).toEqual({ fieldPath: "", textDelta: "" });
    const structured = fixtureLines("structured-output-retry.jsonl").find(
      (l) => l.type === "result",
    )?.structured_output;
    // what remains after the reset is exactly the second attempt, which is the validated output
    expect(collect(s.calls.slice(resetAt + 1))).toEqual(stringLeaves(structured));
    expect(collect(s.calls.slice(resetAt + 1)).s).not.toBe(collect(s.calls.slice(0, resetAt)).s);
    expect(s.calls.filter((c) => c.fieldPath === "")).toHaveLength(1);
  });

  it("a second attempt that does stream is read from a clean slate", () => {
    const s = sink();
    const feed = createProgressFeed(s.onProgress, 0);
    const ev = (event: unknown) => feed.line(JSON.stringify({ type: "stream_event", event }));
    const start = (id: string, index: number) => {
      ev({ type: "message_start", message: { id } });
      ev({
        type: "content_block_start",
        index,
        content_block: { type: "tool_use", id: `t${id}`, name: "StructuredOutput" },
      });
    };
    const delta = (index: number, partial_json: string) =>
      ev({ type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json } });
    start("m1", 0);
    delta(0, '{"s": "first atte');
    start("m2", 1);
    delta(1, '{"s": "second"}');
    feed.end();
    expect(s.calls).toEqual([
      { fieldPath: "s", textDelta: "first atte" },
      { fieldPath: "", textDelta: "" },
      { fieldPath: "s", textDelta: "second" },
    ]);
  });

  it("ignores input_json_delta of other tools and unrelated blocks", () => {
    const s = sink();
    const feed = createProgressFeed(s.onProgress, 0);
    const ev = (event: unknown) => feed.line(JSON.stringify({ type: "stream_event", event }));
    ev({ type: "message_start", message: { id: "m1" } });
    ev({
      type: "content_block_start",
      index: 0,
      content_block: { type: "tool_use", id: "t", name: "Write" },
    });
    ev({
      type: "content_block_delta",
      index: 0,
      delta: { type: "input_json_delta", partial_json: '{"content": "nope"}' },
    });
    ev({ type: "content_block_delta", index: 3, delta: { type: "text_delta", text: "hello" } });
    feed.line("not json at all");
    feed.line("");
    feed.end();
    expect(s.calls).toEqual([]);
  });

  it("exhausted fixture: does not crash; a number-only first attempt leaves nothing to reset", () => {
    const s = sink();
    expect(() =>
      replay("structured-output-exhausted.jsonl", createProgressFeed(s.onProgress, 0)),
    ).not.toThrow();
    expect(s.calls).toEqual([]);
  });

  it("does not throw when the consumer throws", () => {
    const feed = createProgressFeed(() => {
      throw new Error("consumer bug");
    }, 0);
    expect(() => replay("structured-output-stream.jsonl", feed)).not.toThrow();
  });
});

describe("progress feed batching (fake timers)", () => {
  const setup = (intervalMs = 50) => {
    const calls: Array<FieldDelta & { at: number }> = [];
    const t0 = Date.now();
    const feed = createProgressFeed(
      (fieldPath, textDelta) => calls.push({ fieldPath, textDelta, at: Date.now() - t0 }),
      intervalMs,
    );
    const ev = (event: unknown) => feed.line(JSON.stringify({ type: "stream_event", event }));
    ev({ type: "message_start", message: { id: "m" } });
    ev({
      type: "content_block_start",
      index: 0,
      content_block: { type: "tool_use", id: "t", name: "StructuredOutput" },
    });
    const push = (partial_json: string) =>
      ev({
        type: "content_block_delta",
        index: 0,
        delta: { type: "input_json_delta", partial_json },
      });
    return { calls, feed, push };
  };

  it("emits at most once per interval per field and loses no text", () => {
    vi.useFakeTimers();
    try {
      const { calls, feed, push } = setup();
      push('{"a": "x');
      for (let i = 0; i < 30; i++) {
        vi.advanceTimersByTime(5);
        push("y");
      }
      vi.advanceTimersByTime(60);
      feed.end();
      const a = calls.filter((c) => c.fieldPath === "a");
      expect(a.map((c) => c.textDelta).join("")).toBe(`x${"y".repeat(30)}`);
      for (let i = 1; i < a.length; i++) {
        expect((a[i]?.at ?? 0) - (a[i - 1]?.at ?? 0)).toBeGreaterThanOrEqual(50);
      }
      expect(a.length).toBeLessThanOrEqual(5); // 150 ms of input at 50 ms = at most ~4 emits
      expect(a.length).toBeGreaterThan(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("throttles each field independently", () => {
    vi.useFakeTimers();
    try {
      const { calls, push } = setup();
      push('{"a": "1", "b": "2"}');
      expect(calls.map((c) => c.fieldPath).sort()).toEqual(["a", "b"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("end() flushes pending text immediately and leaves no timer behind", () => {
    vi.useFakeTimers();
    try {
      const { calls, feed, push } = setup();
      push('{"a": "x');
      push("y");
      push("z");
      expect(calls.map((c) => c.textDelta)).toEqual(["x"]);
      feed.end();
      expect(calls.map((c) => c.textDelta)).toEqual(["x", "yz"]);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a reset drops text still waiting for the interval", () => {
    vi.useFakeTimers();
    try {
      const { calls, feed, push } = setup();
      push('{"a": "x');
      push("pending");
      feed.line(
        JSON.stringify({
          type: "stream_event",
          event: { type: "message_start", message: { id: "m2" } },
        }),
      );
      feed.line(
        JSON.stringify({
          type: "stream_event",
          event: {
            type: "content_block_start",
            index: 0,
            content_block: { type: "tool_use", id: "t2", name: "StructuredOutput" },
          },
        }),
      );
      vi.advanceTimersByTime(200);
      feed.end();
      expect(calls.map((c) => [c.fieldPath, c.textDelta])).toEqual([
        ["a", "x"],
        ["", ""],
      ]);
    } finally {
      vi.useRealTimers();
    }
  });
});
