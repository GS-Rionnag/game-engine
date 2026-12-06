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
