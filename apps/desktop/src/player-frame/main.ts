// Side-effect imports first, in this order (ES modules evaluate imports in order).
import "../shared/zod-jitless";
// Must come before anything that initialises a Pixi renderer: installs static shader/uniform sync
// functions so Pixi never needs `new Function` (the frame CSP has no 'unsafe-eval').
import "pixi.js/unsafe-eval";
import { mountPlayer, type PlayerHandle } from "@ce/player";
import { z } from "zod";
import {
  FrameToParent,
  MAX_ERROR_MESSAGE,
  ParentToFrame,
  PlayerConnect,
} from "../shared/player-protocol";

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
        handle = await mountPlayer(root, message.blueprint);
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
