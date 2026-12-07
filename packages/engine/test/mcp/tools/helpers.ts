import type { StudioRole } from "@ce/contracts";
import type { McpTool } from "../../../src/mcp/registry";
import { createMcpSessions, type McpSession, type McpSessions } from "../../../src/mcp/sessions";
import type { FsPort } from "../../../src/project/fs-port";

/** One session over `port` with `tools`, and a way to call a tool the way the CLI does (JSON-RPC `tools/call`). */
export function toolSession(
  tools: readonly McpTool[],
  port: FsPort,
  role: StudioRole = port.role,
): {
  sessions: McpSessions;
  session: McpSession;
  call(name: string, args?: unknown): Promise<{ text: string; isError: boolean }>;
} {
  const sessions = createMcpSessions({ url: (sid) => `http://127.0.0.1:1/mcp/${sid}`, tools });
  const session = sessions.open({ runId: "run-1", role, port });
  let id = 0;
  return {
    sessions,
    session,
    async call(name, args = {}) {
      const http = sessions.lookup(session.sid);
      if (!http) throw new Error("session closed");
      const reply = await http.protocol.handleBody(
        JSON.stringify({
          jsonrpc: "2.0",
          id: ++id,
          method: "tools/call",
          params: { name, arguments: args },
        }),
        { protocolVersion: "2025-11-25", signal: new AbortController().signal },
      );
      const body = JSON.parse(reply.body ?? "{}") as {
        result: { content: { text: string }[]; isError?: boolean };
      };
      return { text: body.result.content[0]?.text ?? "", isError: body.result.isError === true };
    },
  };
}
