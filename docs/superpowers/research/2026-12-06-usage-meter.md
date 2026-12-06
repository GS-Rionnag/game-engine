# Usage meter — how T3 Code reads Claude and Codex usage (research, 2026-12-06)

Owner request (2026-12-06): "add a cool little usage thing … figure out how t3 gets usage and make it neat"; follow-up:
"if you can't get usage with the oauth then maybe just use codex cli fully". Source read: the installed T3 Code
(`%LOCALAPPDATA%\Programs\t3code\resources\server.asar`, bundling Claude Agent SDK 0.3.321). Research by a read-only
Opus agent; nothing in the repo changed.

## Decision (orchestrator)
**CLI only.** Both providers expose usage through their own CLI, so the app never reads OAuth tokens or impersonates a
CLI over HTTP. The only thing lost is Claude's banked "reset credits" count (direct endpoint only); Codex's credits come
with the CLI response.

## Claude — `get_usage` control request (no model call, no tokens in our process)
- Spawn `claude -p --input-format stream-json --output-format stream-json` with the account's env (our `childEnv` +
  `CLAUDE_CONFIG_DIR`), send `{"type":"control_request","request":{"subtype":"get_usage","skip_behaviors":true}}`, read
  the `control_response`, close. T3 does this through the SDK's
  `usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({skipBehaviors:true})` — **experimental API**; parse leniently.
- Response: `{subscription_type, rate_limits_available, rate_limits: { five_hour: {utilization 0–100, resets_at ISO},
  seven_day: {…}, model_scoped: [{display_name: "Fable", utilization, resets_at}], spend, extra_usage }}`.
- Mapping: `five_hour` → Session (300 min); `seven_day` → Weekly (10 080 min); each `model_scoped` → "Weekly · {name}";
  `rate_limits_available:false` → unsupported (e.g. API-key account); throw/timeout → probe failed.
- Live during runs: stream `rate_limit_event.rate_limit_info = {rateLimitType: "five_hour"|"seven_day"|
  "seven_day_overage_included", utilization 0–1, resetsAt epoch-seconds}` — merged into the snapshot. (Correction to the
  B0 CLI spike doc, which recorded `unifiedWindows.*`; re-check the field names when building.)
- **Not yet verified on this machine:** the research shell got `rate_limits_available:false` on a signed-in Max account,
  most likely because the nested harness shell's env hid the login. Verify from a clean, allowlisted env (U0).

## Codex — `codex app-server` JSON-RPC
- Run `codex app-server` (stdio JSON-RPC) with the account's `CODEX_HOME`; request `account/rateLimits/read` →
  `{rateLimits: {limitId, planType, primary: {usedPercent, windowDurationMins, resetsAt epoch-s}, secondary,
  individualLimit, rateLimitReachedType}, rateLimitsByLimitId.codex, rateLimitResetCredits: {availableCount, credits[]}}`.
- Notification `account/rateLimits/updated` = partial update, merged.
- Mapping: primary → Session (Monthly on free/go plans), secondary → Weekly, chosen by window length. The small "2" in
  T3's panel = `rateLimitResetCredits.availableCount` (banked reset credits).
- Owner OK'd using the Codex CLI for this (2026-12-06). Our app has no Codex accounts yet (Phase P): use the default
  `CODEX_HOME` until then.

## Derived values (T3 client `runtime-*.js` ~L8840–9005) — matches the owner's screenshot exactly
- `left = round(100 − clamp(used))`; tone error ≤ 10 % left, warning ≤ 20 %.
- `elapsed = clamp01((dur − (resetsAt − now)) / dur)`; the bar's tick sits at `(1 − elapsed) × 100` — an **even-pace
  marker** ("Even pace: X % left by now"), not a projection.
- Arrows = **pace**, not trend: `d = used − elapsed × 100`; > 5 "ahead" (↗, burning faster than time), < −5 "under" (↘).
- Pooling across accounts: group by kind (Codex) / by `kind:id` (Claude); weights by plan (Claude Pro 1 / Max 5 /
  Ultra 20, session window only; any unknown plan → all weights 1); `pooledUsed` = weighted mean; recovery hint
  `restoresPercent = round(refill × w / Σw)` per member sorted by reset time; show the first future reset with a value
  > 0 as "+X % in D · time". Check: accounts at 12 % and 0 % left → pooled 6 % left, "+44 %"; weekly 54 % / 0 % → 27 %,
  "+50 %".
- An account whose weekly window is at 100 % shows its session as 100 % used, resetting at the weekly reset.

## Refresh policy (T3) → ours
T3: probe cached 5 min; forced refresh on a `usage_limit` failure; failed check retried after 30 s; a failed probe keeps
the last good numbers. Ours: fetch when the widget opens if the cache is > 60 s old; merge run events live; force refresh
on usage-limit failures; poll every 5 min **only while the app window is focused** (never in the background); one probe
in flight per account; keep last good numbers with an "as of" time; failed/unavailable accounts are left out of pooled
numbers (not counted as 0 %) and shown as a muted row with a reason + action ("Sign in", "Not a subscription account",
"Couldn't read · retry").

## Security
The CLI path touches no secrets in our process; probes run in the engine host with the same allowlisted env as builds;
only numbers reach the renderer. Never log probe stdout beyond the parsed numbers.

## Work orders (Phase 0c, plan `plans/2026-12-06-m12-studio.md`)
U0 verify both probes from a clean env (+ fake-CLI fixtures) → U1 `usage.ts` contracts → {U2 Claude probe, U3 Codex
probe} → U4 host command + main usage service + IPC/preload → U5 pure pooling/pace model → U6 the widget (header pill +
popover, per-account rows; Settings → Accounts shows each card's windows).

## U0 verification (2026-12-06, read-only spike; Claude Code 2.1.330, codex-cli 0.174.0) — both probes work
- **Claude:** `claude -p --input-format stream-json --output-format stream-json --verbose --setting-sources ""
  --no-session-persistence --tools "" --strict-mcp-config` (never `--bare`), env = our `childEnv` + `CLAUDE_CONFIG_DIR`.
  Send `{"type":"control_request","request_id":"<id>","request":{"subtype":"get_usage","skip_behaviors":true}}` (an
  `initialize` request first is optional). Exactly one stdout line comes back:
  `{"type":"control_response","response":{"subtype":"success","request_id":"<id>","response":{…}}}`; no init, no
  `message_start`, cost 0. 0.5–1.3 s; stdin EOF → exit 0 in ≤ 0.7 s. Body: `subscription_type`, `rate_limits_available`,
  `rate_limits.{five_hour, seven_day}: {utilization 0–100, utilization_precise, resets_at ISO, …dollars: null}`,
  `model_scoped: [{display_name, utilization, resets_at}]`, plus `limits[]` (`kind` session|weekly_all|weekly_scoped,
  `percent`, `severity`, `is_active`, `scope.model.display_name`), `spend`, `extra_usage`, `seven_day_breakdown` and
  ~25 null codename keys — **parse leniently**. Signed out: still `subtype:"success"` with `rate_limits_available:false`,
  `rate_limits:null`.
- **Env diagnosis:** `rate_limits_available:false` on a signed-in account happens only when `ANTHROPIC_API_KEY` or
  `CLAUDE_CODE_OAUTH_TOKEN` overrides the stored login. `childEnv` strips both; an account may set them deliberately via
  `mergeAccountEnv`, and then "unsupported" is the correct result.
- **Codex:** `node <npm>/@openai/codex/bin/codex.js app-server` (wraps the native exe), clean env + default `CODEX_HOME`.
  LF-framed JSON lines, no `"jsonrpc"` field: `{"id":1,"method":"initialize","params":{"clientInfo":{name,title,version},
  "capabilities":{"experimentalApi":true}}}` → `{"method":"initialized"}` → `{"id":2,"method":"account/rateLimits/read",
  "params":null}`. Unsolicited notifications arrive before and after the response (`remoteControl/status/changed`,
  `account/updated {authMode, planType}`) — skip any line with `method`. Result: `{ordinaryUsageAllowed, rateLimits:
  {limitId:"codex", primary:{usedPercent, windowDurationMins:300, resetsAt epoch-s}, secondary:{…10080…}, credits,
  individualLimit, spendControlReached, planType:"plus", rateLimitReachedType}, rateLimitsByLimitId.codex,
  rateLimitResetCredits:{availableCount, credits[]}, accountId, rateLimitUpsell}`. Signed out: JSON-RPC error
  `{code:-32600, message:"codex account authentication required to read rate limits"}`. ~0.7 s; EOF → exit 0 fast.
- **Side effects:** Claude rewrites `.claude.json` (+ a backup) and touches `cache/model-catalog`, `sessions/` in the
  config dir. Codex rewrites `models_cache.json` (T3 sets `CODEX_INTERNAL_ORIGINATOR_OVERRIDE` to avoid it — copy that),
  touches sqlite WAL files and `.sandbox/` logs. Never point a probe at an empty `CODEX_HOME` (it seeds ~15 files).
- **Fake-CLI fixtures must mimic:** LF framing; Claude echoes `request_id`, emits no other line for `get_usage`, accepts
  an optional `initialize`, signed-out = success + `rate_limits_available:false`; Codex echoes numeric ids, interleaves
  notifications, auth failure = JSON-RPC error −32600; both exit 0 promptly on stdin EOF.
