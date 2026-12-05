import { Blueprint } from "@ce/contracts";
import { useEffect, useRef, useState } from "react";
import tinyBlueprint from "../../../../packages/contracts/fixtures/tiny-blueprint.json";
import { PLAYER_FRAME_URL } from "../shared/player-protocol";
import { connectPlayerFrame, type PlayerFrameConnection } from "./player-frame-client";

/** Dev-only check of the sandboxed player frame; the real PlayerFrame component comes later. */
export function DevPlayerTest() {
  const [shown, setShown] = useState(false);
  const [status, setStatus] = useState("idle");
  const [state, setState] = useState("");
  const connection = useRef<PlayerFrameConnection | null>(null);

  useEffect(() => () => connection.current?.close(), []);

  function onFrameLoad(event: React.SyntheticEvent<HTMLIFrameElement>) {
    connection.current?.close();
    setStatus("connecting");
    connection.current = connectPlayerFrame(event.currentTarget, (message) => {
      switch (message.kind) {
        case "ready":
          setStatus("ready");
          connection.current?.post({ kind: "load", blueprint: Blueprint.parse(tinyBlueprint) });
          return;
        case "loaded":
          setStatus("loaded");
          return;
        case "error":
          setStatus(`error: ${message.message}`);
          return;
        case "state":
          setState(JSON.stringify(message.value));
          return;
      }
    });
  }

  return (
    <section>
      <button type="button" data-testid="load-test-game" onClick={() => setShown(true)}>
        Load test game
      </button>
      <button
        type="button"
        data-testid="query-player-state"
        disabled={status !== "loaded"}
        onClick={() => connection.current?.post({ kind: "state" })}
      >
        Query state
      </button>
      <span data-testid="player-status"> {status}</span>
      <pre data-testid="player-state">{state}</pre>
      {shown && (
        <iframe
          title="Player"
          data-testid="player-frame"
          sandbox="allow-scripts"
          allow=""
          src={PLAYER_FRAME_URL}
          width={640}
          height={480}
          style={{ border: 0, display: "block" }}
          onLoad={onFrameLoad}
        />
      )}
    </section>
  );
}
