import { lstat, readFile } from "node:fs/promises";
import path from "node:path";
import { GameId, type ProjectRef, Sha256, WorldIdSlug } from "@ce/contracts";
import { gameFrameCsp } from "@ce/engine";

/**
 * The `ce-game:` scheme (Q1, R/Q plan C22): `ce-game://game/<worldId>/<gameId>/<distKey>/<file>` serves
 * `<gamesRoot>/<worldId>/<gameId>/dist/<distKey>/<file>`, read-only. Dists are content-addressed and renamed into place.
 *
 * - The ids are checked with the contract regexes on the raw path: no decoding, no joining of anything unchecked.
 * - `<file>` is `index.html` or a script the dist's page lists (`<script src="…">`); nothing else, no listing.
 * - Symlinks, non-regular files and oversized files are refused. Errors carry no detail.
 * - Every response carries the game-frame CSP (`gameFrameCsp`, the policy the kit smoke runs every engine under) with
 *   `frame-ancestors` set to the one embedder, plus `nosniff` and `no-store`.
 * - The pool (test dists) and the board (play dists) mount separate handlers on separate sessions: the pool's handler
 *   is bound to its window's single dist (`only`) and also serves that window's shell page on `ce-game://shell/`.
 *
 * R2 registers the scheme privilege (`{standard, secure}`) in `main/index.ts`; R5 mounts the board's handler.
 */

export const GAME_SCHEME = "ce-game";
const GAME_HOST = "game";
const SHELL_HOST = "shell";
export const GAME_ORIGIN = `${GAME_SCHEME}://${GAME_HOST}`;
export const SHELL_ORIGIN = `${GAME_SCHEME}://${SHELL_HOST}`;
export const SHELL_URL = `${SHELL_ORIGIN}/index.html`;

const PAGE_FILE = "index.html";
/** Script names the build writes (`game.js`, `ce-bridge.js`, kit files): no separators, no leading dot. */
const SCRIPT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\.js$/;
const MAX_FILE_BYTES = 64 * 1024 * 1024;
const MAX_PAGE_BYTES = 1024 * 1024;

export type GameDistRef = ProjectRef & { distKey: Sha256 };

export type GameAsset =
  | { ok: true; dist: GameDistRef; file: string; path: string; contentType: string }
  | { ok: false; status: 400 | 404 | 405 };

const TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
};

/** Pure: what a `ce-game:` URL names, or why it names nothing. */
export function resolveGameAsset(rawUrl: string, method: string, gamesRoot: string): GameAsset {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return { ok: false, status: 400 };
  }
  if (
    url.protocol !== `${GAME_SCHEME}:` ||
    url.hostname !== GAME_HOST ||
    url.port !== "" ||
    url.username !== "" ||
    url.password !== ""
  ) {
    return { ok: false, status: 404 };
  }
  const parts = url.pathname.split("/");
  if (parts.length !== 5 || parts[0] !== "") return { ok: false, status: 404 };
  const [, worldId = "", gameId = "", distKey = "", file = ""] = parts;
  if (
    !WorldIdSlug.safeParse(worldId).success ||
    !GameId.safeParse(gameId).success ||
    !Sha256.safeParse(distKey).success ||
    (file !== PAGE_FILE && !SCRIPT_NAME.test(file))
  ) {
    return { ok: false, status: 404 };
  }
  if (method !== "GET" && method !== "HEAD") return { ok: false, status: 405 };
  const contentType = TYPES[path.extname(file)];
  if (contentType === undefined) return { ok: false, status: 404 };
  return {
    ok: true,
    dist: { worldId, gameId, distKey },
    file,
    path: path.join(gamesRoot, worldId, gameId, "dist", distKey, file),
    contentType,
  };
}

/** The scripts a dist's page loads, in order (the build writes `<script src="NAME"></script>` and nothing else). */
export function pageScripts(html: string): string[] {
  const out: string[] = [];
  for (const m of html.matchAll(/<script src="([^"<>]{1,100})"><\/script>/g)) {
    const name = m[1] ?? "";
    if (SCRIPT_NAME.test(name)) out.push(name);
  }
  return out;
}

const sameDist = (a: GameDistRef, b: GameDistRef): boolean =>
  a.worldId === b.worldId && a.gameId === b.gameId && a.distKey === b.distKey;

/** The game page's URL for a dist. */
export const gamePageUrl = (d: GameDistRef): string =>
  `${GAME_ORIGIN}/${d.worldId}/${d.gameId}/${d.distKey}/${PAGE_FILE}`;

/** The pool shell's policy: no script at all; it may frame only the game origin and be framed by nobody. */
export const SHELL_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; frame-src ce-game://game; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/** The pool window's shell page: one sandboxed iframe (`allow-scripts` only) on the game page, at the viewport size. */
function shellPage(d: GameDistRef, viewport: { width: number; height: number }): string {
  return (
    '<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:0;overflow:hidden;background:#000}' +
    "iframe{border:0;display:block}</style></head><body>" +
    `<iframe sandbox="allow-scripts" allow="" width="${viewport.width}" height="${viewport.height}" src="${gamePageUrl(d)}"></iframe>` +
    "</body></html>"
  );
}

export interface GameSchemeOptions {
  /** The only page allowed to embed a game page (an origin, e.g. the app's, or `SHELL_ORIGIN` for the pool). */
  frameAncestors: string;
  /** Serve this one dist only (the pool: one window, one dist). */
  only?: GameDistRef;
  /** Serve the pool shell for `only` at `SHELL_URL`. */
  shell?: { width: number; height: number };
}

async function isRegularFile(p: string, max: number): Promise<boolean> {
  try {
    const s = await lstat(p);
    return s.isFile() && !s.isSymbolicLink() && s.size <= max;
  } catch {
    return false;
  }
}

async function isRealDir(p: string): Promise<boolean> {
  try {
    const s = await lstat(p);
    return s.isDirectory() && !s.isSymbolicLink();
  } catch {
    return false;
  }
}

function empty(status: number, csp: string): Response {
  return new Response(null, {
    status,
    headers: { "Content-Security-Policy": csp, "X-Content-Type-Options": "nosniff" },
  });
}

/** The `ce-game:` handler for `protocol.handle` (main window session) or `ses.protocol.handle` (pool sessions). */
export function gameSchemeHandler(
  gamesRoot: string,
  opts: GameSchemeOptions,
): (request: Request) => Promise<Response> {
  const csp = gameFrameCsp(GAME_ORIGIN, opts.frameAncestors);
  return async (request) => {
    try {
      if (opts.shell !== undefined && opts.only !== undefined && request.url === SHELL_URL) {
        if (request.method !== "GET") return empty(405, SHELL_CSP);
        return new Response(shellPage(opts.only, opts.shell), {
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Content-Security-Policy": SHELL_CSP,
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "no-store",
          },
        });
      }
      const asset = resolveGameAsset(request.url, request.method, gamesRoot);
      if (!asset.ok) return empty(asset.status, csp);
      if (opts.only !== undefined && !sameDist(asset.dist, opts.only)) return empty(404, csp);
      const dir = path.dirname(asset.path);
      if (!(await isRealDir(dir))) return empty(404, csp);
      if (asset.file !== PAGE_FILE) {
        const page = path.join(dir, PAGE_FILE);
        if (!(await isRegularFile(page, MAX_PAGE_BYTES))) return empty(404, csp);
        const listed = pageScripts(await readFile(page, "utf8"));
        if (!listed.includes(asset.file)) return empty(404, csp);
      }
      if (!(await isRegularFile(asset.path, MAX_FILE_BYTES))) return empty(404, csp);
      const body = request.method === "HEAD" ? null : await readFile(asset.path);
      return new Response(body, {
        status: 200,
        headers: {
          "Content-Type": asset.contentType,
          "Content-Security-Policy": csp,
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "no-store",
        },
      });
    } catch {
      return empty(404, csp);
    }
  };
}
