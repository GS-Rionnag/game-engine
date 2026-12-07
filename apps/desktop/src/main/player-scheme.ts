import { gameFrameCsp } from "@ce/engine";
import { originOf } from "./url-policy";

/**
 * Pure request handling for the `ce-player:` scheme (no Electron imports, so it is unit-tested).
 * The scheme serves only the built player-frame files listed here, nothing else.
 */

export const PLAYER_SCHEME = "ce-player";
export const PLAYER_HOST = "player";

/** Fixed allowlist: file name in the player-frame build output -> content type. */
export const PLAYER_FILES: Readonly<Record<string, string>> = Object.freeze({
  "index.html": "text/html; charset=utf-8",
  "player.js": "text/javascript; charset=utf-8",
});

export type PlayerAsset =
  | { ok: true; file: string; contentType: string }
  | { ok: false; status: 400 | 404 | 405 };

export function resolvePlayerAsset(rawUrl: string, method: string): PlayerAsset {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return { ok: false, status: 400 };
  }
  if (
    url.protocol !== `${PLAYER_SCHEME}:` ||
    url.hostname !== PLAYER_HOST ||
    url.port !== "" ||
    url.username !== "" ||
    url.password !== ""
  ) {
    return { ok: false, status: 404 };
  }
  // Exact match against the allowlist: no decoding, no path joining, no directories.
  const name = url.pathname.startsWith("/") ? url.pathname.slice(1) : url.pathname;
  if (!Object.hasOwn(PLAYER_FILES, name)) return { ok: false, status: 404 };
  if (method !== "GET" && method !== "HEAD") return { ok: false, status: 405 };
  const contentType = PLAYER_FILES[name];
  if (contentType === undefined) return { ok: false, status: 404 };
  return { ok: true, file: name, contentType };
}

/**
 * The frame's own policy: the engine's S1 game-frame CSP (`gameFrameCsp`, the policy the kit smoke runs every engine
 * under), with this scheme as the script origin. `appOrigin` (the only allowed embedder) must be a bare origin.
 */
export function playerCsp(appOrigin: string): string {
  if (originOf(appOrigin) !== appOrigin) {
    throw new Error(`playerCsp: not a bare origin ${JSON.stringify(appOrigin)}`);
  }
  return gameFrameCsp(`${PLAYER_SCHEME}://${PLAYER_HOST}`, appOrigin);
}
