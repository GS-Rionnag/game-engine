# M10 spike (WO10.0): headless `claude auth login`

Date: 2026-12-06 · CLI: `claude.exe` 2.1.330 (native Bun binary) · Windows 11 · For: WO10.2 / WO10.4

**Verdict: the headless flow works. Plan B is not needed.** Without a TTY, `auth login` prints a sign-in URL on stdout,
reads a pasted code from stdin and completes through a localhost callback. Its browser opener honours `BROWSER`.

## How it was tested

- **Static (bundled JS in the binary):** read the `auth login` handler, `OAuthService.startOAuthFlow`, the URL opener
  and the paste-code parser.
- **Live (safe):** `auth status --json` and `auth logout` against a temp config dir. `--version` via the shim and via the exe.
- **Live login:** runs with `--claudeai`, `--console`, `--sso`, a bad paste, and stdin EOF. Setup for each:
  - temp `CLAUDE_CONFIG_DIR` in the OS temp dir;
  - `shell:false`, `windowsHide:true`, stdio piped;
  - `BROWSER` set to a compiled no-window recorder `.exe` that only appends its argv to a file.

  I ran these because the code shows the opener cannot fall back to the system browser (below). The recorder received
  every URL and no browser opened. Each run was killed with `taskkill /PID <pid> /T /F`. All temp dirs are deleted.
- **Not run:** the success path (it needs a human) and `--email`.

## WO10.0 answers

| Question | Answer |
|---|---|
| Opens the browser itself? | Yes, unless redirected. The opener uses `BROWSER` if set: `execFileNoThrow(BROWSER, [url])`, via execa with `shell:false`. If that fails it does **not** fall back. With no `BROWSER` it runs `rundll32 url,OpenURL <url>`. The only override above `BROWSER` is an attached client's capabilities (bg/IDE sessions only), which never exists in a standalone `auth login`. |
| URL on stdout/stderr? | **stdout**, about 0.3 s after spawn: `Opening browser to sign in…` / `If the browser didn't open, visit:` / `<manual URL>` / `Paste code here if prompted > ` (no trailing newline). Stderr stays empty until something fails. |
| Two different URLs | The **printed** (manual) URL is `https://claude.ai/oauth/authorize?<opaque>` (claudeai, sso; sso appends `&login_method=sso`) or `https://platform.claude.com/oauth/authorize?…` with redirect `platform.claude.com/oauth/code/callback` (console). It ends on a page that shows a code to paste. The **opened** (auto) URL is `https://claude.com/cai/oauth/authorize?…` (console: `platform.claude.com`) with `redirect_uri=http://localhost:<random port>/callback`. It completes by itself, with no paste. |
| Needs stdin / paste code? | Only for the manual URL. Each stdin line is parsed as `<code>#<state>`. A bad line prints a hint on **stderr** (e.g. `That doesn't look like the full code. Copy all of it, including the # in the middle.`) and the process keeps waiting. **Stdin EOF does not cancel** when there is no TTY (it stayed alive). |
| Exit codes | Success: stdout `Login successful.`, **exit 0** (static). Failure: stderr `Couldn't log in: <reason>`, **exit 1** (static). Interrupted (SIGINT / TTY close): **130** (static). **Cancel** with `taskkill /T /F`: **exit 1** (live), the same as failure, so track a `cancelled` flag yourself. **Timeout:** the CLI has none of its own; it was still waiting after 30 s (live). The app must enforce one. |
| `--sso` / `--console` | Same flow and output shape. `--sso` adds `login_method=sso`. `--console` uses platform.claude.com and a Console org, and fails with exit 1 for a subscription account. `--console` with `--claudeai` → exit 1. |
| What success writes (static) | `<configDir>/.credentials.json` (plaintext on Windows/Linux) and `hasCompletedOnboarding` in `<configDir>/.claude.json`. Every run, including cancelled ones, creates `.claude.json` and `backups/`. |
| Shim vs exe | `%APPDATA%\npm\claude.cmd` with `shell:false` → **EINVAL** (live). Via `cmd.exe /d /s /c "…" ` with `windowsHide:true` it works, and no window appeared. Always spawn the real `claude.exe` from `resolveClaudeExecutable()`, which already parses the shim. On this machine the shim points at a different npm prefix than its own folder. |
| `auth status --json` | Signed out (temp dir): `loggedIn:false, authMethod:"none"`, **exit 1**. Signed in: exit 0. `CLAUDE_CONFIG_DIR=""` → signed out with `configDirectory:""` (the gotcha is confirmed). `auth logout` on a signed-out dir: exit 0, `Successfully logged out…`. |

## Recommendation

Use the **headless flow**. Let the CLI open the user's default browser with the auto URL (no `BROWSER` var). The user
clicked "Sign in", so opening the browser is the intended effect. The localhost callback then finishes with no paste.
The UI shows the printed manual URL ("Browser didn't open? Copy link / Open") plus a paste-code field as a fallback.
Plan B stays as a last resort only.

## Spawn recipe for WO10.2 `signIn(method, onProgress, signal)`

1. **Command:** `exe = resolveClaudeExecutable()`. Never spawn a `.cmd`.
   Args: `[...exe.argsPrefix, "auth", "login", "--claudeai" | "--console" | "--sso"]`, plus `--email <e>` if given.
2. **Env:** `mergeAccountEnv(childEnv(process.env), account.env)`, then `CLAUDE_CONFIG_DIR = configDir` only when it is
   non-empty; omit it otherwise.
   - For sign-in, also drop `BROWSER`, `CLAUDE_CODE_OAUTH_REFRESH_TOKEN`, `CLAUDE_CODE_OAUTH_SCOPES` and
     `CLAUDE_CODE_OAUTH_TOKEN` from account env. A refresh token makes `auth login` skip the browser flow and
     consume the token. `childEnv` already keeps these out of the process env.
3. **Spawn:** `spawn(exe.command, args, { shell:false, windowsHide:true, stdio:["pipe","pipe","pipe"], detached: !isWin, cwd: configDir ?? userData })`.
   Keep stdin **open** (don't `end()` it).
4. **Capture the URL:**
   - Read stdout as UTF-8 and strip OSC 8 (`/\x1b\]8;[^\x07\x1b]*(?:\x07|\x1b\\)/g`) and CSI escapes. None were seen
     without a TTY, but the printer passes `assumeSupport`.
   - Take the first line matching `^https://\S+$`. Then emit `{state:"waiting", url}`.
   - Allowlist the host for `shell.openExternal`: `claude.ai`, **`claude.com`**, `platform.claude.com` and
     `*.anthropic.com`. The plan's list lacks claude.com and platform.claude.com.
   - **Never log or emit the URL with its query.** It carries the PKCE challenge and state.
5. **Paste:** validate `^[^\s#]+#[^\s#]+$` locally, then `stdin.write(code + "\n")`. Show stderr lines as `pasteProblem`.
6. **Finish:**
   - Exit 0 → run `auth status --json` and emit `{state:"done", status}`.
   - Exit ≠ 0 and not cancelled → `{state:"error", message: last stderr line}`.
   - `authStatus()` must parse stdout even on **exit 1** (signed out). `execFile` rejects on a nonzero exit, so read
     `err.stdout`.
7. **Cancel / timeout:**
   - On `signal` abort, or after an app timeout (suggest 10 min), set `cancelled=true` and call the adapter's
     `killTree`: Windows `taskkill /PID <pid> /T /F` → exit 1; POSIX: SIGKILL to the group.
   - Report `{state:"cancelled"}`. The localhost port is freed with the process.
8. **Tests / e2e:** never run real login. A fake CLI prints the four stdout lines and exits on a pasted `x#y`. Any
   live check must set `BROWSER` to a no-op recorder exe, as this spike did.
