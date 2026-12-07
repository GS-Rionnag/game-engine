/**
 * `scheme://host[:port]` of a URL, or null when it has no host or does not parse.
 *
 * Node's `URL#origin` is the opaque `"null"` for non-special schemes such as `ce-app:`, so it
 * cannot be compared against `ce-app://main`; build the tuple origin explicitly instead.
 */
export function originOf(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.host === "") return null;
  return `${url.protocol}//${url.host}`;
}

const SIGN_IN_HOSTS = new Set(["claude.ai", "claude.com", "platform.claude.com"]);

/**
 * Whether a sign-in URL from the engine host may reach the UI (which opens it in the browser):
 * https only; host exactly claude.ai, claude.com or platform.claude.com, or a subdomain of
 * anthropic.com; no username/password; no explicit port.
 */
export function isAllowedSignInUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  if (url.username !== "" || url.password !== "" || url.port !== "") return false;
  // The WHATWG parser lowercases the host; a literal trailing dot ("claude.ai.") stays and so fails
  // the exact match below.
  const host = url.hostname;
  return SIGN_IN_HOSTS.has(host) || host.endsWith(".anthropic.com");
}

/** One `will-frame-navigate`, as the policy needs it: the target and, for a subframe, its parent. */
export interface FrameNavigation {
  isMainFrame: boolean;
  url: string;
  /** The navigating subframe's parent; `isTop` when that parent is the window's own main frame. */
  parent: { url: string; isTop: boolean } | null;
}

export interface FramePolicy {
  isAppUrl(url: string): boolean;
  /** The player frame's one page. */
  playerUrl: string;
  /** `ce-game://game`: game pages (the board's play dists, the pool's test dists). */
  gameOrigin: string;
  /** The pool window's shell page, the only non-app page that may frame a game page. */
  shellUrl: string;
}

/**
 * Where a frame may go (main's `will-frame-navigate`). A main frame: only the app. A subframe: only directly inside
 * the window's main frame, and only the player page (inside the app) or a game page (inside the app, or inside a pool
 * window's shell). So the shell is never framed, and a game page never frames another (no nesting).
 */
export function frameNavigationAllowed(n: FrameNavigation, p: FramePolicy): boolean {
  if (n.isMainFrame) return p.isAppUrl(n.url);
  const parent = n.parent;
  if (parent === null || !parent.isTop) return false;
  if (n.url === p.playerUrl) return p.isAppUrl(parent.url);
  if (n.url.startsWith(`${p.gameOrigin}/`))
    return p.isAppUrl(parent.url) || parent.url === p.shellUrl;
  return false;
}
