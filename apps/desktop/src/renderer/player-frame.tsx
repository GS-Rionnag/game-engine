import type { Blueprint } from "@ce/contracts";
import { useEffect, useMemo, useRef, useState } from "react";
import { type FactQuote, PLAYER_FRAME_URL } from "../shared/player-protocol";
import { citedSlugs, citesOnlySlugs, datasetQuotes, factQuotes } from "./lib/fact-quotes";
import { connectPlayerFrame, type PlayerFrameConnection } from "./player-frame-client";
import { useOptionalTheme } from "./theme/ThemeProvider";
import { useMotionReduced } from "./theme/use-motion-reduced";

export type PlayerState = "connecting" | "ready" | "loaded" | "error";

/** The book lines behind cited FactIds and the gists of cited dataset slugs; empty when unavailable. */
async function loadQuotes(bp: Blueprint): Promise<Record<string, FactQuote>> {
  const out: Record<string, FactQuote> = {};
  if (!citesOnlySlugs(bp)) {
    try {
      Object.assign(out, factQuotes(bp, await window.ce.getWorld(bp.meta.worldId)));
    } catch {
      // No book lines: cards show fact names.
    }
  }
  if (citedSlugs(bp).length > 0) {
    try {
      Object.assign(out, datasetQuotes(bp, (await window.ce.getDataset(bp.meta.worldId)).world));
    } catch {
      // No dataset: cards show names.
    }
  }
  return out;
}

/** Asks the app's Settings popover to open, the same way Ctrl+, pressed in the app would. */
function openSettings() {
  window.dispatchEvent(new KeyboardEvent("keydown", { key: ",", ctrlKey: true, bubbles: true }));
}

/**
 * Hosts the sandboxed ce-player frame: handshake, load the blueprint (with the book lines its
 * dialogue cites), unload on unmount. It fills its parent: the game scales inside the frame.
 */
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
  // Fetched once per blueprint, while the frame loads; `load` waits for it.
  const quotes = useMemo(() => loadQuotes(blueprint), [blueprint]);
  const quotesRef = useRef(quotes);
  quotesRef.current = quotes;
  const theme = useOptionalTheme();
  const themeRef = useRef(theme);
  themeRef.current = theme;
  // The app's effective motion setting (Settings > Motion; "System" follows the OS).
  const reducedMotion = useMotionReduced();
  const reducedMotionRef = useRef(reducedMotion);
  reducedMotionRef.current = reducedMotion;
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

  /** Posts the current theme tokens to the frame (no-op before it has connected). */
  function postTheme() {
    const t = themeRef.current;
    if (!t) return;
    connection.current?.post({
      kind: "theme",
      tokens: t.getTokens(),
      mode: t.resolved,
      reducedMotion: reducedMotionRef.current,
    });
  }

  // Every theme or motion change (including the OS flipping in "system" mode) reaches the running game.
  const resolved = theme?.resolved;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `resolved` and `reducedMotion` are the triggers; postTheme reads refs.
  useEffect(postTheme, [resolved, reducedMotion]);

  function report(next: PlayerState) {
    setState(next);
    onStateRef.current?.(next);
  }

  function onFrameLoad(event: React.SyntheticEvent<HTMLIFrameElement>) {
    connection.current?.close();
    setError(null);
    report("connecting");
    const current: PlayerFrameConnection = connectPlayerFrame(event.currentTarget, (message) => {
      switch (message.kind) {
        case "ready":
          report("ready");
          // Before `load`, so the first frame is already themed.
          postTheme();
          void quotesRef.current.then((found) => {
            if (connection.current !== current) return;
            current.post({ kind: "load", blueprint: blueprintRef.current, quotes: found });
          });
          return;
        case "loaded":
          report("loaded");
          return;
        case "error":
          setError(message.message);
          report("error");
          return;
        case "open-settings":
          openSettings();
          return;
        // The game shows its own "Added to notebook" toast; the shell adds none.
        case "clue-gained":
        case "state":
          return;
      }
    });
    connection.current = current;
  }

  return (
    <div data-testid="player-wrapper" data-state={state} className="flex h-full min-h-0 flex-col">
      <iframe
        title="Game preview"
        data-testid="player-frame"
        sandbox="allow-scripts"
        allow=""
        src={PLAYER_FRAME_URL}
        className="block min-h-0 w-full flex-1 rounded-lg border border-line-soft bg-board-well"
        onLoad={onFrameLoad}
      />
      {error && (
        <p role="alert" data-testid="player-error" className="mt-2 text-sm text-danger">
          Game preview failed: {error}
        </p>
      )}
    </div>
  );
}
