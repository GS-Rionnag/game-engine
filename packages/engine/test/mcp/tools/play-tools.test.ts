/**
 * Q1 (R/Q plan C25): the seven play tools through a real MCP session — the tester's and critic's tool lists, state
 * text answers, `game_look`'s image content block, coded refusals, and nothing when no play session is bound.
 */
import { describe, expect, it } from "vitest";
import { MAX_RESULT_TEXT_BYTES } from "../../../src/mcp/protocol";
import { createRunContexts, PLAY_TOOLS, ROLE_TOOLS } from "../../../src/mcp/registry";
import { createMcpSessions } from "../../../src/mcp/sessions";
import { createPlayTools } from "../../../src/mcp/tools/play-tools";
import { openPlaySession } from "../../../src/play/session";
import { pngSize } from "../../../src/play/shots";
import { memoryProject } from "../../fixtures/memory-fs-port";
import { DIST, GAME, memoryStore, toyPort } from "../../play/toy-port";

type Block = { type: string; text?: string; data?: string; mimeType?: string };

async function setup(o: { bind?: boolean; role?: "tester" | "critic" } = {}) {
  const role = o.role ?? "tester";
  const contexts = createRunContexts();
  const port = memoryProject().port({ role });
  const play = await openPlaySession(toyPort(), DIST, GAME, memoryStore(), { seed: 3 });
  if (o.bind !== false) contexts.bind(port, { play });
  const sessions = createMcpSessions({
    url: (sid) => `http://127.0.0.1:1/mcp/${sid}`,
    tools: createPlayTools(contexts),
  });
  const session = sessions.open({ runId: "run-1", role, port });
  let id = 0;
  async function rpc(method: string, params: unknown) {
    const http = sessions.lookup(session.sid);
    if (!http) throw new Error("closed");
    const reply = await http.protocol.handleBody(
      JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
      { protocolVersion: "2025-11-25", signal: new AbortController().signal },
    );
    return JSON.parse(reply.body ?? "{}").result;
  }
  return {
    play,
    session,
    list: async () => ((await rpc("tools/list", {})) as { tools: { name: string }[] }).tools,
    call: async (name: string, args: unknown = {}) =>
      (await rpc("tools/call", { name, arguments: args })) as {
        content: Block[];
        isError?: boolean;
      },
  };
}

describe("play tools", () => {
  it("are granted to testers and critics only, with the kit tools", async () => {
    for (const role of ["tester", "critic"] as const) {
      expect(ROLE_TOOLS[role]).toEqual([...PLAY_TOOLS, "kit_list", "kit_read"]);
      const s = await setup({ role });
      expect((await s.list()).map((t) => t.name)).toEqual([...PLAY_TOOLS]);
    }
    for (const [role, tools] of Object.entries(ROLE_TOOLS)) {
      if (role !== "tester" && role !== "critic") {
        expect(tools.some((t) => t.startsWith("game_"))).toBe(false);
      }
    }
  });

  it("act, sequence, wait, rewind, reset and investigate answer the state text", async () => {
    const s = await setup();
    const act = await s.call("game_act", { actions: ["right"], frames: 10 });
    expect(act.isError).toBeUndefined();
    expect(act.content).toHaveLength(1);
    expect(act.content[0]?.text).toContain("frame 10 (0.17 s)");
    const seq = await s.call("game_sequence", {
      steps: [
        { actions: ["right"], frames: 5 },
        { actions: [], frames: 5 },
      ],
      stopOn: ["win"],
    });
    expect(seq.content[0]?.text).toContain("Ran 2 of 2 steps (frame 10 → 20).");
    expect((await s.call("game_wait", { frames: 1 })).content[0]?.text).toContain("frame 21 ");
    expect((await s.call("game_rewind", { frame: 5 })).content[0]?.text).toContain(
      "Rewound to frame 5",
    );
    const inv = await s.call("game_investigate", { kind: "teleport", id: "player", x: 10, y: 0 });
    expect(inv.content[0]?.text).toContain("proofEligible no");
    expect((await s.call("game_reset")).content[0]?.text).toContain("proofEligible yes");
    for (const r of [act, seq, inv]) {
      expect(new TextEncoder().encode(r.content[0]?.text ?? "").length).toBeLessThan(
        MAX_RESULT_TEXT_BYTES,
      );
    }
  });

  it("game_look answers the state text and one PNG image block", async () => {
    const s = await setup();
    const r = await s.call("game_look", { region: { x: 0, y: 0, w: 100, h: 50 } });
    expect(r.isError).toBeUndefined();
    expect(r.content.map((b) => b.type)).toEqual(["text", "image"]);
    const img = r.content[1] as Block;
    expect(img.mimeType).toBe("image/png");
    expect(pngSize(new Uint8Array(Buffer.from(img.data ?? "", "base64")))).toEqual({
      width: 100,
      height: 50,
    });
  });

  it("refuses with codes: bad input, a frame ahead, unknown actions, no session", async () => {
    const s = await setup();
    const big = await s.call("game_act", { actions: ["right"], frames: 241 });
    expect(big.isError).toBe(true);
    expect(big.content[0]?.text).toMatch(/^invalid-input: frames/);
    expect((await s.call("game_rewind", { frame: 50 })).content[0]?.text).toMatch(/^bad-frame: /);
    expect((await s.call("game_act", { actions: ["fly"], frames: 1 })).content[0]?.text).toMatch(
      /^invalid-input: Not a game action/,
    );
    const none = await setup({ bind: false });
    const r = await none.call("game_look");
    expect(r).toEqual({
      content: [{ type: "text", text: "no-session: This run has no game to play" }],
      isError: true,
    });
    s.play.close();
    expect((await s.call("game_wait", { frames: 1 })).content[0]?.text).toMatch(/^crashed: /);
  });
});
