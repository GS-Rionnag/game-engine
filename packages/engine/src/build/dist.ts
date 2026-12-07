import { createHash } from "node:crypto";
import { type BuildMode, CREDITS_FILES, type GameJson, type Sha256 } from "@ce/contracts";
import { KIT_BRIDGE_FILE } from "@ce/game-kit";
import type { FileMap } from "./file-map";
import { distKey } from "./keys";
import type { KitSource } from "./kit";

/**
 * Dists and pages (Phase W+T §1.24, §1.35, WO12.T9). A dist is built from **in-memory** bytes only: `game.js` from the
 * bundle, `ce-bridge.js` and the kit files from the `KitSource` that hashed them at load (nothing is re-read from the
 * kit folder, so there is no check-then-read gap). Its key is the dist key (N §2.4) over exactly the scripts the page
 * loads. Writing it to disk (temp folder, rename into place) is the project store's job.
 *
 * Pages carry no inline script or style (the frame CSP forbids both, S1/S2 §5): classic scripts in order, at the end
 * of the body. Test and play pages get their CSP as a response header from the player protocol. The *export* page
 * adds a CSP `<meta>` (`frame-ancestors` cannot be set there) and passes the credits files through; the zip is
 * Phase F's (risk 10: the meta CSP on `file://` is untested).
 */

export const PAGE_FILE = "index.html";

/**
 * The game frame's policy (S1 §1, the one the kit smoke runs every engine under): no network, `wasm-unsafe-eval` for
 * Rapier/Draco, `blob:` workers, and `blob:`/`data:` for images, media, fonts and fetches. `scriptSource` is the game
 * origin; `frameAncestors` the only embedder (omitted on the export page: a `<meta>` CSP cannot set it). The player
 * scheme (desktop main) and the export page both use it.
 */
export function gameFrameCsp(scriptSource: string, frameAncestors?: string): string {
  return [
    "default-src 'none'",
    `script-src ${scriptSource} 'wasm-unsafe-eval'`,
    "worker-src blob:",
    "img-src blob: data:",
    "media-src blob: data:",
    "font-src blob: data:",
    "connect-src blob: data:",
    "base-uri 'none'",
    "form-action 'none'",
    ...(frameAncestors !== undefined ? [`frame-ancestors ${frameAncestors}`] : []),
  ].join("; ");
}

export const EXPORT_CSP = gameFrameCsp("'self'");

export interface DistOutput {
  key: Sha256;
  mode: BuildMode;
  scripts: string[];
  /** Relative path → bytes: the page, every script, and (export) the credits files. */
  files: Map<string, Uint8Array>;
  bytes: number;
}

export interface DistInput {
  mode: BuildMode;
  scripts: readonly string[];
  js: Uint8Array;
  kit: KitSource;
  game: GameJson;
  map: FileMap;
}

const escapeHtml = (s: string): string =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c,
  );

const sha256 = (b: Uint8Array): Sha256 => createHash("sha256").update(b).digest("hex");

/** The page: no inline script or style; scripts by relative path, in load order. */
export function renderPage(title: string, scripts: readonly string[], mode: BuildMode): string {
  const csp =
    mode === "export"
      ? `<meta http-equiv="Content-Security-Policy" content="${escapeHtml(EXPORT_CSP)}">\n`
      : "";
  const tags = scripts.map((s) => `<script src="${escapeHtml(s)}"></script>\n`).join("");
  return (
    "<!doctype html>\n" +
    '<html lang="en">\n<head>\n<meta charset="utf-8">\n' +
    csp +
    '<meta name="viewport" content="width=device-width, initial-scale=1">\n' +
    `<title>${escapeHtml(title)}</title>\n</head>\n<body>\n${tags}</body>\n</html>\n`
  );
}

export function makeDist(i: DistInput): DistOutput {
  if (i.mode !== "test" && i.scripts.includes(KIT_BRIDGE_FILE)) {
    throw new Error(`A ${i.mode} dist never carries ${KIT_BRIDGE_FILE}`);
  }
  const scripts: { name: string; bytes: Uint8Array }[] = i.scripts.map((name) => ({
    name,
    bytes:
      name === "game.js" ? i.js : name === KIT_BRIDGE_FILE ? i.kit.bridge : i.kit.kitFile(name),
  }));
  const key = distKey(
    scripts.map((s) => ({ name: s.name, sha256: sha256(s.bytes) })),
    i.game,
  );
  const files = new Map<string, Uint8Array>();
  files.set(PAGE_FILE, new TextEncoder().encode(renderPage(i.game.title, i.scripts, i.mode)));
  for (const s of scripts) files.set(s.name, s.bytes);
  if (i.mode === "export") {
    for (const c of CREDITS_FILES) {
      const b = i.map.get(c);
      if (b) files.set(c, b);
    }
  }
  let bytes = 0;
  for (const b of files.values()) bytes += b.length;
  return { key, mode: i.mode, scripts: [...i.scripts], files, bytes };
}
