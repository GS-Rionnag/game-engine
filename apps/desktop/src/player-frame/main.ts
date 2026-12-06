// Side-effect imports first, in this order (ES modules evaluate imports in order).
import "../shared/zod-jitless";
// Must come before anything that initialises a Pixi renderer: installs static shader/uniform sync
// functions so Pixi never needs `new Function` (the frame CSP has no 'unsafe-eval').
import "pixi.js/unsafe-eval";
import {
  mountPlayer,
  type PlayerHandle,
  setReducedMotionOverride,
  type ThemeMode,
} from "@ce/player";
import { z } from "zod";
import {
  FrameToParent,
  MAX_ERROR_MESSAGE,
  ParentToFrame,
  PlayerConnect,
} from "../shared/player-protocol";
import { toFactQuotes } from "./quotes";
import { acceptThemeTokens } from "./theme";

// No inline styles are allowed by the frame CSP (default-src 'none'); CSSOM writes are not
// governed by style-src, so lay the page out from script.
document.documentElement.style.cssText = "height:100%;background:#111118";
document.body.style.cssText = "margin:0;height:100%;overflow:hidden";
const root = document.createElement("div");
root.id = "game";
root.style.cssText =
  "position:fixed;inset:0;display:flex;align-items:center;justify-content:center";
document.body.appendChild(root);

let port: MessagePort | null = null;
let handle: PlayerHandle | null = null;
let queue: Promise<void> = Promise.resolve();
/** Latest theme from the parent; applied to the document now and to every game mounted later. */
let theme: { tokens: Record<string, string>; mode: ThemeMode } | null = null;

function applyDocumentTheme(next: NonNullable<typeof theme>): void {
  const style = document.documentElement.style;
  for (const [name, value] of Object.entries(next.tokens)) style.setProperty(name, value);
  style.colorScheme = next.mode;
  // Matches the Pixi background, so the frame never shows another colour while resizing.
  const well = next.tokens["--ce-board-well"];
  if (well) style.backgroundColor = well;
}

function send(message: FrameToParent): void {
  port?.postMessage(FrameToParent.parse(message));
}

function sendError(message: string): void {
  send({ kind: "error", message: message.slice(0, MAX_ERROR_MESSAGE) });
}

function unload(): void {
  const current = handle;
  handle = null;
  current?.destroy();
  root.replaceChildren();
}

async function handleMessage(message: ParentToFrame): Promise<void> {
  switch (message.kind) {
    case "load": {
      unload();
      try {
        handle = await mountPlayer(root, message.blueprint, {
          ...(theme ? { theme } : {}),
          ...(message.quotes ? { quotes: toFactQuotes(message.quotes) } : {}),
          onClueGained: ({ clueId, text }) => send({ kind: "clue-gained", clueId, text }),
        });
        send({ kind: "loaded" });
      } catch (error) {
        unload();
        sendError(`load failed: ${error instanceof Error ? error.message : String(error)}`);
      }
      return;
    }
    case "unload":
      unload();
      return;
    case "theme":
      theme = { tokens: acceptThemeTokens(message.tokens), mode: message.mode };
      // The app's motion setting wins over the frame's own OS media query (read live by the player).
      setReducedMotionOverride(message.reducedMotion);
      applyDocumentTheme(theme);
      handle?.setTheme(theme.tokens, theme.mode);
      return;
    case "state":
      if (handle) send({ kind: "state", value: handle.state() });
      else sendError("no game loaded");
      return;
  }
}

function onPortMessage(event: MessageEvent): void {
  const parsed = ParentToFrame.safeParse(event.data);
  if (!parsed.success) {
    sendError(`invalid message: ${z.prettifyError(parsed.error)}`);
    return;
  }
  // Serialise: a load awaits Pixi init, and a later message must see its result.
  queue = queue.then(() => handleMessage(parsed.data)).catch(() => undefined);
}

// Ctrl/Cmd+, opens Settings, which lives in the parent: forward it from wherever focus is in the game.
// The frame never scrolls, but a key the game ignores must not scroll the embedding page either.
const SCROLL_KEYS = new Set([
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  " ",
  "PageUp",
  "PageDown",
]);
window.addEventListener("keydown", (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key === ",") {
    event.preventDefault();
    if (!event.repeat) send({ kind: "open-settings" });
  } else if (SCROLL_KEYS.has(event.key) && !(event.target instanceof HTMLInputElement)) {
    event.preventDefault();
  }
});

// Accept exactly one connect, from the embedding window, carrying exactly one port.
window.addEventListener("message", (event) => {
  if (port !== null || event.source !== window.parent || window.parent === window) return;
  if (!PlayerConnect.safeParse(event.data).success) return;
  const [received] = event.ports;
  if (event.ports.length !== 1 || !received) return;
  port = received;
  port.onmessage = onPortMessage;
  send({ kind: "ready" });
});
