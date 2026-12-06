// Side-effect imports first, in this order (ES modules evaluate imports in order).
import "../shared/zod-jitless";
import { z } from "zod";
import { FrameToParent, ParentToFrame, PlayerConnect } from "../shared/player-protocol";
import { acceptThemeTokens } from "./theme";

// The game frame's shell: handshake with the embedding app, theme tokens, and key forwarding.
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

function applyTheme(tokens: Record<string, string>, mode: "light" | "dark"): void {
  const style = document.documentElement.style;
  for (const [name, value] of Object.entries(tokens)) style.setProperty(name, value);
  style.colorScheme = mode;
  // Keeps the frame from flashing another colour while it resizes.
  const well = tokens["--ce-board-well"];
  if (well) style.backgroundColor = well;
}

function send(message: FrameToParent): void {
  port?.postMessage(FrameToParent.parse(message));
}

function onPortMessage(event: MessageEvent): void {
  const parsed = ParentToFrame.safeParse(event.data);
  if (!parsed.success) {
    send({
      kind: "error",
      message: `invalid message: ${z.prettifyError(parsed.error)}`.slice(0, 2000),
    });
    return;
  }
  const message = parsed.data;
  if (message.kind === "unload") root.replaceChildren();
  else applyTheme(acceptThemeTokens(message.tokens), message.mode);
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
