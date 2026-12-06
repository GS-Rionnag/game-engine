# B0 spike, part 2 — parallel `claude -p` on one config dir

Measured 2026-12-06, CLI `2.1.330`, Windows 11, `CLAUDE_CONFIG_DIR=%USERPROFILE%\.claude_work` (the owner's real config dir; the
orchestrator and ~8 other agent sessions were live on it). Harness and backups live outside the repo (OS temp dir). Each run:
`-p --output-format stream-json --verbose --model haiku --max-turns 1 --tools "" --strict-mcp-config --setting-sources ""`,
trivial prompt on stdin, stable cwd, 120 s hard timeout, run through `claude.exe` directly. Batches 1–3 use the default
session persistence; batch 4 adds `--no-session-persistence`. Before each batch `.claude.json` + `.credentials.json` were
copied to a fresh folder and the sha256 verified. After each batch: `.claude.json` parsed, top-level keys compared,
`.credentials.json` hash compared, `claude auth status --json` checked. `.claude.json` was polled every 100 ms (mtime and size).
Live-process cap = B0 formula `floor((freeMB − 1536)/600)`, ≤ 50 (it came out 49–50).

| # | Runs | Spawn | Persist | Max live | Wall | `.claude.json` writes seen | Corruption / sign-out | Failures | New transcripts in `projects/<cwd>/` | Per-run time p50 / max |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | 10 | 300 ms stagger | on | 6 | 4.5 s | 0 | no | 0 | +10 | 1.7 / 1.7 s |
| 2 | 50 | 300 ms stagger | on | 7 | 17.1 s | 0 | no | 0 | +50 | 1.6 / 2.0 s |
| 3 | 50 | all at once | on | 49 (cap) | 7.6 s | 0 | no | 0 | +50 | 5.4 / 6.6 s |
| 4 | 50 | all at once | `--no-session-persistence` | 50 (cap) | 5.6 s | 0 | no | 0 | **+0** | 3.9 / 4.9 s |

Idle baseline (no runs of mine, 30 s): 1 write by the other sessions. Across all four batches (≈ 110 s of polling) there were no
writes at all, mine or theirs. `.claude.json` stayed byte-identical (size 183 988, same sha256 before every batch); credentials
hash unchanged; `loggedIn:true` after every batch. All 160 runs exited 0 with `result` `success`. Every `rate_limit_event`
said `allowed`; no `rejected`. Free RAM went 34.6 → 31.2 GB with ~49 live runs.

## Conclusion

- **No corruption, no sign-out, in any batch**, including 50 unstaggered spawns on one config dir (49–50 live at once).
- **Caveat that limits the claim:** in this CLI build a plain `-p` run never touched `.claude.json` (0 writes, no `projects` key
  in the file at all; per-project session state lives in `projects/<cwd-slug>/<session>.jsonl`). So the write path that could
  race (onboarding, flag-cache refresh, login/token refresh) was **not exercised**. "Safe" here means "these spawns don't write
  it", not "concurrent writers are proven safe". Other sessions wrote it about once per 30 s at most.
- **`--no-session-persistence` does not reduce `.claude.json` writes (there were none to reduce); it does stop the per-run
  transcript file:** +50 `.jsonl` files in batch 3, +0 in batch 4. It also ran faster under the same all-at-once load
  (p50 3.9 s vs 5.4 s, wall 5.6 s vs 7.6 s), probably just less disk I/O. Keep it in the default args (the engine already passes it).
- **Pacing per config dir:** corruption gives no reason to throttle below the memory cap. Keep `SPAWN_STAGGER_MS = 300` anyway for
  startup latency (unstaggered 50 took 5.4 s p50 per run vs 1.6 s staggered) and the same-prefix cache rule from part 1, not for
  config safety. Per-account concurrency: the memory cap (≤ 50) is enough; there is no config-dir limit to add.

## Fragile / not covered

- Only 1-turn, tools-off Haiku runs. Long Opus runs hold the process longer and may hit token refresh (a `.credentials.json` /
  `.claude.json` write) while others are live; that case is untested. Keep the engine's "check `auth status` after a crash" idea
  as a cheap guard, and keep the backup rule for any future bigger test.
- API quota: 160 tiny runs showed no `rejected`, but a long fan-out of real prompts is a different load.
- Without `--no-session-persistence` the config dir grows by one transcript per run (110 files here, left in
  `.claude_work/projects/…-scratchpad-cwd-stable`; harmless, deletable).
