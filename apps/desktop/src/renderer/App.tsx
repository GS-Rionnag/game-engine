import type { EngineEvent, StatusResponse } from "@ce/contracts";
import { useEffect, useState } from "react";
import { DevPlayerTest } from "./DevPlayerTest";

function describeStatus(status: StatusResponse): string {
  const claude = status.providers.find((p) => p.id === "claude")?.status;
  if (!claude?.installed) return "Claude Code not found";
  return claude.version ? `Claude Code ${claude.version}` : "Claude Code";
}

function describeEvent(event: EngineEvent): string {
  const detail = event.type === "build.failed" ? ` (${event.reason})` : "";
  return `${event.seq} ${event.type}${detail}`;
}

/** Bare test page for the engine bridge; the real skeleton screen replaces it. */
export function App() {
  const [statusLine, setStatusLine] = useState("Checking Claude Code...");
  const [prompt, setPrompt] = useState("");
  const [buildId, setBuildId] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [lines, setLines] = useState<string[]>([]);

  useEffect(() => {
    let cancelled = false;
    window.ce
      .getStatus()
      .then((status) => {
        if (!cancelled) setStatusLine(describeStatus(status));
      })
      .catch(() => {
        if (!cancelled) setStatusLine("Claude Code status unavailable");
      });
    const unsubscribe = window.ce.onEvent((event) => {
      setLines((previous) => [...previous, describeEvent(event)]);
      if (event.type === "build.completed" || event.type === "build.failed") setRunning(false);
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  async function build() {
    setLines([]);
    setBuildId(null);
    setRunning(true);
    try {
      const response = await window.ce.startBuild(prompt);
      setBuildId(response.buildId);
    } catch (error) {
      setRunning(false);
      setLines([`start failed: ${error instanceof Error ? error.message : String(error)}`]);
    }
  }

  return (
    <main>
      <h1>Character Engine</h1>
      <p data-testid="status">{statusLine}</p>
      <textarea
        data-testid="prompt"
        rows={4}
        cols={60}
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
      />
      <div>
        <button type="button" data-testid="build" disabled={running || !prompt} onClick={build}>
          Build
        </button>
        <button
          type="button"
          data-testid="cancel"
          disabled={!running || !buildId}
          onClick={() => buildId && void window.ce.cancelBuild(buildId)}
        >
          Cancel
        </button>
      </div>
      <pre data-testid="events">{lines.join("\n")}</pre>
      {import.meta.env.DEV && <DevPlayerTest />}
    </main>
  );
}
