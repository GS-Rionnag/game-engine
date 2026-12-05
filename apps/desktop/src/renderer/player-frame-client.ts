import { FrameToParent, type ParentToFrame } from "../shared/player-protocol";

export type PlayerFrameConnection = {
  post(message: ParentToFrame): void;
  close(): void;
};

/**
 * Parent side of the player-frame handshake. Call after the iframe's `load` event. The frame's
 * origin is opaque, so the connect message must use targetOrigin "*"; it carries no data, only
 * the port. All later traffic uses the private MessageChannel (only the frame holds port2), and
 * every inbound message is validated; the parent never listens to window `message` events.
 */
export function connectPlayerFrame(
  iframe: HTMLIFrameElement,
  onMessage: (message: FrameToParent) => void,
): PlayerFrameConnection {
  const target = iframe.contentWindow;
  if (!target) throw new Error("player frame has no window");
  const channel = new MessageChannel();
  channel.port1.onmessage = (event) => {
    const parsed = FrameToParent.safeParse(event.data);
    if (parsed.success) onMessage(parsed.data);
    else console.warn("player frame sent an invalid message");
  };
  target.postMessage({ kind: "connect" }, "*", [channel.port2]);
  return {
    post: (message) => channel.port1.postMessage(message),
    close: () => channel.port1.close(),
  };
}
