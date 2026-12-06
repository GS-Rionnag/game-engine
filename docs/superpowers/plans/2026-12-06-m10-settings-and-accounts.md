# M10 Settings Screen + Claude Accounts Implementation Plan

> **For agentic workers:** Use small work orders per `docs/superpowers/orchestration.md`. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Replace the settings popover with a full in-app Settings screen. Add an **Accounts** section where the user
creates, signs in, edits and selects Claude accounts, modelled on T3 Code's provider instances. Builds run on the
default account or on one picked per build in Studio.

**Decisions (owner, 2026-12-06):**
1. Settings is a **full in-app screen** in the main window (not a second OS window). It replaces `SettingsPopover`;
   Ctrl/Cmd+, opens it and Esc returns to the previous screen.
2. Account = **subscription config dir + optional custom env vars** (like T3). Sensitive values are encrypted with
   the OS keychain. An API key (e.g. `ANTHROPIC_API_KEY`) reaches the CLI only when the user put it on that account.
3. **In-app Sign in button** runs `claude auth login` against the account's config dir (it opens the browser).
4. **Default account in Settings + per-build picker in Studio.**

## Research (done)

- **T3 Code** (`~/.t3/userdata/settings.json`) keeps a map of provider instances:
  `{ driver: "claudeAgent", displayName?, enabled, config: { binaryPath, homePath? }, environment: [{ name, value, sensitive }] }`.
  Sensitive values are written as `valueRedacted: true` and kept in a separate secrets store. "Claude Work" is the
  same `claude.exe` with `homePath = ~/.claude_work`, i.e. `CLAUDE_CONFIG_DIR`.
- **Claude CLI 2.1.330:**
  - `claude auth status --json` (per `CLAUDE_CONFIG_DIR`) returns `loggedIn`, `authMethod` ("claude.ai" | "none" | …),
    `apiProvider`, `configDirectory`, `loginExpiresAt`, and when signed in `email`, `orgName`, `subscriptionType`,
    `planTier`.
  - `claude auth login [--claudeai | --console | --sso] [--email <e>]` and `claude auth logout`.
  - Gotcha: `CLAUDE_CONFIG_DIR=""` (set but empty) reads as signed out. Never pass an empty value; omit the var.
- **Today:** `engine-host.ts` builds one `new ClaudeProvider()`. The resolver order is `CE_CLAUDE_PATH` → PATH →
  well-known locations. `childEnv()` allowlists `CLAUDE_CONFIG_DIR` and denies `ANTHROPIC_*`, `CLAUDE_CODE_USE_*`,
  `ELECTRON_*` and `NODE_OPTIONS`. Settings hold only `{theme, motion}`.

## Data model (contracts, additive)

```ts
// packages/contracts/src/accounts.ts
EnvVar        = { name: /^[A-Za-z_][A-Za-z0-9_]{0,127}$/, sensitive: boolean, value?: string /* omitted when sensitive */ }
ClaudeAccount = {
  id: slug,                    // "claude-default", "claude-work", …
  driver: "claude",            // room for "codex" later
  displayName: string(1..60),
  enabled: boolean,
  binaryPath?: string,         // absent → normal resolver
  configDir?: string,          // absent → inherit (CLAUDE_CONFIG_DIR from env, else ~/.claude); never ""
  managedConfigDir: boolean,   // true when the app created it under userData/accounts/<id>
  env: EnvVar[],
}
AccountStatus = { installed, version?, path?, loggedIn?, authMethod?, email?, orgName?, plan?, loginExpiresAt?, checkedAt, error? }
Settings += { accounts: ClaudeAccount[] (default []), defaultAccountId?: string }
StartBuildRequest += { accountId?: string }   // absent → default
```

New IPC (all zod-validated, sender-checked like the existing ones):
`ce:accounts:list` → `{accounts, defaultAccountId}` · `ce:accounts:upsert` (env values for sensitive vars are
write-only) · `ce:accounts:remove` · `ce:accounts:set-default` · `ce:accounts:status(id)` · `ce:accounts:sign-in(id, method)`
→ streams `sign-in-progress {url?, state}` · `ce:accounts:sign-in-cancel(id)` · `ce:accounts:sign-out(id)` ·
`ce:accounts:pick-dir` (native folder dialog; main returns the path).

## Env and security rules

- The base env is still today's `childEnv()` allowlist. Account env is merged **on top** of it, followed by
  `CLAUDE_CONFIG_DIR` from `configDir`.
- Account env vars are always rejected (validation error in UI): `NODE_OPTIONS`, `ELECTRON_*`, `LD_*`, `DYLD_*`,
  `PATH`, `PATHEXT`, `SYSTEMROOT`, `COMSPEC`, `CLAUDE_CONFIG_DIR` (use the config dir field). `ANTHROPIC_*`
  and `CLAUDE_CODE_USE_*` are allowed **only** from account env (the user's explicit choice). The process env still
  never leaks them.
- Secrets: Electron `safeStorage` (DPAPI / Keychain / libsecret) → `userData/secrets/<accountId>.<NAME>.bin`.
  If `safeStorage.isEncryptionAvailable()` is false, refuse to save sensitive values and tell the user. Never fall back
  to plaintext.
- The renderer never receives a secret value. Main resolves the full env and sends it to the engine host in the
  `start` / `status` / `sign-in` HostCommand. The host must never log or emit env. Add a test that a build log and
  every EngineEvent from a build with a sensitive var contain no trace of the value.
- `shell.openExternal` for the sign-in URL only when it is `https:` and the host is `claude.ai`, `claude.com`,
  `platform.claude.com` or `*.anthropic.com` (WO10.0: the CLI's sign-in URLs use claude.com / platform.claude.com).
- A managed config dir is deleted on remove only after a confirm step in the UI. An external dir (e.g. `~/.claude_work`)
  is **never** deleted.

## Work orders

### WO10.0 Spike: headless `claude auth login` (Opus / high), blocks WO10.4
- [x] With a temp `CLAUDE_CONFIG_DIR`, spawn `claude auth login --claudeai` with `shell:false`, `windowsHide:true`,
      no TTY. Record: does it open the browser itself? Does it print the URL on stdout/stderr? Does it need stdin
      (paste-code fallback)? What is the exit code on success, cancel and timeout? Does `--sso`/`--console` differ?
- [x] Same on a Windows npm shim path vs `claude.exe`.
- [x] Write findings into this plan. If it can't run headless, fall back to the plan B below.
- **Result (8b7c24f, `research/2026-12-06-m10-auth-login-spike.md`): headless works, Plan B not needed.** Spawn the real
  `claude.exe` from `resolveClaudeExecutable()` (the npm `.cmd` shim fails with EINVAL without a shell) with
  `auth login --claudeai|--console|--sso`, `shell:false`, `windowsHide:true`, all three pipes, stdin kept open; env =
  `childEnv` + account env minus `BROWSER` and `CLAUDE_CODE_OAUTH_*`, `CLAUDE_CONFIG_DIR` only when non-empty. It prints
  a manual URL on stdout (~0.3 s; take the first `^https://` line, never log it: its query carries sign-in secrets) and
  opens an auto URL itself (localhost callback, no paste). Exit 0 = signed in, 1 = failure; a killed tree also exits 1,
  so the app tracks "cancelled" itself; no built-in timeout (app timeout ~10 min). Confirm with `auth status --json`
  (exits 1 when signed out: parse stdout anyway).
- Plan B: show the command with `CLAUDE_CONFIG_DIR` pre-set to copy into a terminal, then poll `auth status` every 3 s
  until signed in (2-minute cap).

### WO10.1 Contracts (Sonnet / medium)
- [x] `accounts.ts` schemas above + tests (name regex, empty `configDir` rejected, sensitive var has no `value`). (ae22752)
- [x] `Settings`, `StartBuildRequest`, IPC channel names, `HostCommand.start.account` (resolved
      `{binaryPath?, env}`), `HostCommand.accountStatus`, and `HostCommand.signIn/signInCancel/signOut` with
      `HostMessage` replies. All additive; update fixtures. (ae22752, 97ec467)
- Carry-forward for WO10.3: parse stored accounts one by one (drop or quarantine an invalid one) so a single bad
  account can't reset the whole settings file; `SignInProgress.url` must be re-checked as https + allowlisted host.

### WO10.2 Engine: per-account provider (Sonnet / high)
- [ ] `ClaudeProvider({ executable?, env? })`: `env` is merged over `childEnv(process.env)` by a pure, tested
      `mergeAccountEnv(base, accountEnv)` that applies the deny rules.
- [ ] `authStatus()`: runs `auth status --json` with a 10 s timeout and parses it leniently (unknown fields ignored, a
      parse failure gives `error`).
- [ ] `signIn(method, onProgress, signal)` / `signOut()` per the spike result; kill the process tree on cancel.
- [ ] The fake CLI (`test/fixtures/fake-claude.mjs`) answers `auth status|login|logout`, with state as a marker file
      in `CLAUDE_CONFIG_DIR`.
- [ ] Tests: env merge (deny list, `ANTHROPIC_*` only from account env), status parsing (signed in/out/garbage),
      sign-in cancel.

### WO10.3 Main: account store, secrets, migration (Opus / high)
- [ ] `accounts-store.ts` inside the settings store (same atomic write + serialized queue).
- [ ] **Auto-detect existing Claude accounts** (owner, 2026-12-06: "read folders/sessions so it finds my Claude Work").
      Candidates:
      - `CLAUDE_CONFIG_DIR` from the app's env;
      - `~/.claude`;
      - every `~/.claude*` directory that looks like a Claude config dir (has `.credentials.json`, `.claude.json`,
        `settings.json` or `projects/`);
      - read-only, T3 Code's provider instances in `~/.t3/userdata/settings.json` (only `homePath`/`binaryPath`/
        `displayName`; never env values or secrets).

      Run `claude auth status --json` per candidate (in parallel, 10 s timeout) and dedupe by resolved path.
- [ ] First run: add every **signed-in** candidate as an external account (never deleted on remove). Names come from T3's
      `displayName`, else the folder (`.claude_work` → "Claude Work"). The default is the first signed-in candidate in
      the order above. With no candidates, seed `claude-default` with no `configDir`.
- [ ] Settings → Accounts gets **Rescan** to show newly found folders, each with an Add button.
      `CE_CLAUDE_PATH` still overrides `binaryPath` in dev/e2e.
- [ ] `secrets.ts` over `safeStorage` (inject an interface so tests use a fake cipher).
- [ ] `resolveAccountEnv(account)` → `{binaryPath?, env}` for the host; `upsert` keeps an existing secret when
      the payload omits its value.
- [ ] "New account" with a managed dir → create `userData/accounts/<id>/claude`. "Use existing folder" → dialog.
- [ ] Engine host: build the provider per command from `HostCommand.account` instead of the module-level singleton;
      the status command runs `detect()` + `authStatus()` for one account.
- [ ] Start build: `accountId ?? defaultAccountId`. A disabled or unknown account gives a typed `build.failed`
      (`reason: "account"`).
- [ ] IPC handlers + tests (validation, sender checks, secret never in any response).

### WO10.4 Settings screen (Opus / high; skills: frontend-design, emil-design-eng, animate)
- [ ] Route `settings` in the app shell; Ctrl/Cmd+, toggles it, Esc / Back returns to the previous screen with its state
      kept (a running build keeps running). Remove `SettingsPopover`; the gear opens the screen.
- [ ] Layout: left section list (General · Accounts · About), content on the right; stacks at narrow widths. Red
      Thread tokens, light + dark, reduced motion honoured.
- [ ] **General:** Theme (System/Light/Dark), Motion (System/Full/Reduced), moved from the popover.
- [ ] **Accounts:** one card per account with: name, a status cue light (signed in / signed out / CLI missing /
      checking), plan + email + org (email masked until hovered/focused), CLI version + path, config dir, and a
      "Default" badge.
      Actions: Sign in / Sign out, Set as default, Enable toggle, Edit, Duplicate, Remove (inline confirm; the copy
      says whether the folder will be deleted).
- [ ] Add/Edit form: display name, config dir (Managed by app | Choose folder…), CLI path (Auto | Choose file…),
      env var table (name, value, Secret toggle; secret values show as "••• saved", can be replaced or cleared, never
      read back). Inline validation from the contract schema.
- [ ] Sign-in flow: button → "Waiting for browser…" with the URL as a copyable link and Cancel → card flips to
      signed in. Errors are shown in plain words.
- [ ] Status refresh: on screen open, after any edit, and with a manual Refresh; never polled in the background.
- [ ] Stories for every card state × both themes + interaction tests for the form and confirm flows.

### WO10.5 Studio account picker (Sonnet / high)
- [ ] Small picker beside Build: shows the default account's name + cue light; the menu lists enabled accounts with
      status and a "Manage accounts…" link to Settings → Accounts.
- [ ] Build is disabled with a reason when the picked account is signed out or the CLI is missing ("Sign in to
      Claude Work" → jumps to its card).
- [ ] The choice is per build (not saved); the default is changed in Settings.
- [ ] Live Build header shows which account is running the build.

### WO10.6 E2E + review (Sonnet / medium → Fable / high milestone review)
- [ ] e2e (hidden): open Settings via Ctrl+,; add a managed account; sign in through the fake CLI; set it as default;
      build with it (assert the fake CLI saw that `CLAUDE_CONFIG_DIR`); build once with the picker on the other account;
      add a secret env var and assert the value reaches the fake CLI but appears in no IPC response, log or event.
- [ ] Security review of the new IPC + env merge (Opus) before the milestone review.
- [ ] `npm run check`, `npm run test-storybook`, `npm run e2e` green; screenshots in `docs/demo/<date>/`.

## Waves
{10.0 ∥ 10.1} → {10.2 ∥ 10.3} → {10.4 ∥ 10.5} → {10.6}

## Out of scope (later)
Codex driver (the model already carries `driver`), API-key-only accounts without a config dir, per-stage
account/model routing, usage/limit meters per account (the `rate-limit` ProviderEvent could feed it), importing
T3's instances automatically.
