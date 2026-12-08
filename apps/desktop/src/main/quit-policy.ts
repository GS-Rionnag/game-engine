/**
 * When the app may quit on its own (Z-L1c). L1 run 3 quit mid-build with exit 0: in the dev studio CLI there is no
 * main window, so the only windows are the play pool's hidden ones, and when the tester's pool window closed,
 * `window-all-closed` quit the app under the running build. Pure: main wires it.
 */

/**
 * Whether `window-all-closed` quits the app. Never in the studio CLI (no main window by design: the host's exit ends
 * the app), never on macOS (the platform keeps apps open). In the normal app the hidden main window always exists,
 * so the event only fires once the main window closed too: a pool window closing alone never gets here.
 */
export function quitsWhenAllWindowsClosed(o: { platform: string; studioCli: boolean }): boolean {
  return !o.studioCli && o.platform !== "darwin";
}

/** How long main waits, on a quit in the studio CLI, for the host to stop the build and print its summary. */
export const STUDIO_CLI_QUIT_GRACE_MS = 15_000;

/**
 * The summary line main prints itself when the studio CLI's host did not print one before the app went away: the
 * run always ends with exactly one `{"studioMake": …}` line, which the L runs read.
 */
export function studioCliQuitLine(reason: string): string {
  return JSON.stringify({ studioMake: { ok: false, status: "quit", reason } });
}
