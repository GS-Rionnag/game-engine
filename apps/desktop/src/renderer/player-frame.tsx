import type { Blueprint } from "@ce/contracts";
import { useEffect, useRef, useState } from "react";
import { PLAYER_FRAME_URL } from "../shared/player-protocol";
import { connectPlayerFrame, type PlayerFrameConnection } from "./player-frame-client";

export type PlayerState = "connecting" | "ready" | "loaded" | "error";

/** Hosts the sandboxed ce-player frame: handshake, load the blueprint, unload on unmount. */
export function PlayerFrame({
  blueprint,
  onState,
}: {
  blueprint: Blueprint;
  onState?: (state: PlayerState) => void;
}) {
  const connection = useRef<PlayerFrameConnection | null>(null);
  const blueprintRef = useRef(blueprint);
  blueprintRef.current = blueprint;
  const onStateRef = useRef(onState);
  onStateRef.current = onState;
  const [error, setError] = useState<string | null>(null);
  const [state, setState] = useState<PlayerState>("connecting");

  useEffect(
    () => () => {
      connection.current?.post({ kind: "unload" });
      connection.current?.close();
      connection.current = null;
    },
    [],
  );

  function report(next: PlayerState) {
    setState(next);
    onStateRef.current?.(next);
  }

  function onFrameLoad(event: React.SyntheticEvent<HTMLIFrameElement>) {
    connection.current?.close();
    setError(null);
    report("connecting");
    connection.current = connectPlayerFrame(event.currentTarget, (message) => {
      switch (message.kind) {
        case "ready":
          report("ready");
          connection.current?.post({ kind: "load", blueprint: blueprintRef.current });
          return;
        case "loaded":
          report("loaded");
          return;
        case "error":
          setError(message.message);
          report("error");
          return;
        case "state":
          return;
      }
    });
  }

  return (
    <div data-testid="player-wrapper" data-state={state}>
      <iframe
        title="Game preview"
        data-testid="player-frame"
        sandbox="allow-scripts"
        allow=""
        src={PLAYER_FRAME_URL}
        className="block aspect-[4/3] w-full rounded border border-neutral-300 bg-neutral-900"
        onLoad={onFrameLoad}
      />
      {error && (
        <p role="alert" data-testid="player-error" className="mt-2 text-sm text-red-700">
          Game preview failed: {error}
        </p>
      )}
    </div>
  );
}
