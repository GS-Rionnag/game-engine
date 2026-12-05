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
