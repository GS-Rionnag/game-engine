/** Q1 (C25): image content blocks in `tools/call` results — passed when well-formed, never on errors. */
import { describe, expect, it } from "vitest";
import {
  createMcpProtocol,
  MAX_IMAGE_BASE64_CHARS,
  type ToolCallOutcome,
} from "../../src/mcp/protocol";

function proto(outcome: unknown) {
  const p = createMcpProtocol({
    serverInfo: { name: "t", version: "1" },
    registry: {
      list: () => [{ name: "game_look", description: "d", inputSchema: { type: "object" } }],
      call: async () => outcome as ToolCallOutcome,
    },
  });
  return async () => {
    const r = await p.handleBody(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "game_look", arguments: {} },
      }),
      { protocolVersion: "2025-11-25", signal: new AbortController().signal },
    );
    return JSON.parse(r.body ?? "{}").result;
  };
}

const PNG = Buffer.from("not really a png but base64").toString("base64");

describe("image results", () => {
  it("adds image blocks after the text", async () => {
    const r = await proto({ text: "hi", images: [{ data: PNG, mimeType: "image/png" }] })();
    expect(r).toEqual({
      content: [
        { type: "text", text: "hi" },
        { type: "image", data: PNG, mimeType: "image/png" },
      ],
    });
  });

  it("drops images from an error result", async () => {
    const r = await proto({
      text: "no",
      isError: true,
      images: [{ data: PNG, mimeType: "image/png" }],
    })();
    expect(r).toEqual({ content: [{ type: "text", text: "no" }], isError: true });
  });

  it.each([
    ["a wrong type", [{ data: PNG, mimeType: "image/svg+xml" }]],
    ["bad base64", [{ data: "<svg>", mimeType: "image/png" }]],
    ["too many", [1, 2, 3].map(() => ({ data: PNG, mimeType: "image/png" }))],
    ["too large", [{ data: "A".repeat(MAX_IMAGE_BASE64_CHARS + 4), mimeType: "image/png" }]],
    ["not an array", { data: PNG, mimeType: "image/png" }],
  ])("fails the whole result on %s", async (_name, images) => {
    const r = await proto({ text: "hi", images })();
    expect(r).toEqual({ content: [{ type: "text", text: "The tool failed." }], isError: true });
  });
});
