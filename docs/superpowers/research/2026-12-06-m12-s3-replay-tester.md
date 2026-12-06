# M12 spike S3: deterministic replay and an LLM tester in real time

WO12.S3, 2026-12-06. Electron 45.6.1 (repo `node_modules/electron`), Windows 11, CLI `claude.exe` with `--model sonnet`
(resolved to `claude-sonnet-5-5`). Prototypes live outside the repo in `%TEMP%\ce-m12-spikes\s3` (`game/`, `main.cjs`,
`prove.mjs`, `mcp.mjs`, `run-b.mjs`, outputs in `out-a/`, `out-b/`). The game and every prompt are synthetic.

## Answer

**(a) Deterministic replay: GO.** A frame-indexed input route replays to an identical state in a fresh hidden window. The
state hash matched at every 60-frame checkpoint and at the end. It also matched for step batches of 1, 7, 60 and 240
frames per call, and for the live session that recorded the route. Three seeds were tested, each with 5 fresh-process
replays: 15/15 identical. A different seed changes the saw pattern from the first checkpoint, and seed 5 makes the same
route die twice.

**(b) LLM tester: GO, with a caveat.** Sonnet won the level 3 times out of 3. It used player inputs only, never died, and
took 8 to 23 turns, $0.05 to $0.09 and 15 to 24 s per run. Every recorded route replayed headless to the win, with the same
final hash at batch 60 and at batch 1.
- **Caveat:** this toy level is easy. A tester that pauses, plans with exact numbers, then acts did not have to be
  precise. We have not yet tested tight timing (moving platforms, narrow windows, enemies that track the player). Do that
  next, with a harder stress level, before we fix step defaults.
- Two failure modes showed up, and the play server must guard against both: tool calls sent in parallel, and silent MCP
  startup failure (see Surprises).

## Part A: toy platformer and tester API v0

The game is plain Canvas 2D at 960×540. The simulation runs at a fixed 60 Hz and rendering is separate from it. A seeded
mulberry32 generator sets the saw's speed (1.5 to 3.5 px/frame, in steps of 0.25) and its pause at each end (20 to 89
frames). The action map is left/right/jump, mapped to arrows, WASD and space.

The level has two grounds with an 80 px pit between them, and a one-way ledge with the key above it. A saw patrols the east
ground. The door opens only when the player holds the key, and touching the open door wins. Losing works like this:
falling in the pit or touching the saw costs one of 3 lives and respawns the player at the start without the key. At 0
lives the game is over and the sim freezes until `reset`.

Test builds (`?test=1`) start paused. Only `time.step(n)` advances the simulation. Hidden rAF only redraws, and never
advances the sim or reads the wall clock.

The tester API v0 (`window.__CE_TEST__`) has:
- `reset(seed)`, `seed()`, `state()`, `hash()`, `hashes()` (one every 60 frames), `entities()`, `level()`, `events(since)`,
  `textLog(since)` (every `fillText` string with its frame), `render()`, `win.check()`, `lose.check()`
- `time.pause/resume/scale/step(n)/stepNoDraw(n)/frame()`
- `input.press/release/hold(actions, frames)/held()/recording()/route()/loadRoute(route, seed?)`

The host is a hidden window (`show:false, focusable:false, skipTaskbar:true, paintWhenInitiallyHidden:true`,
`sandbox`, `contextIsolation`, audio muted, its own app name and `userData` in scratch). It calls the API with
`webContents.executeJavaScript`. A scripted closed-loop policy (it waits at the pit until the saw heads east, and waits on
the ledge until the saw heads west) records the route. Each replay is a new Electron process.

### Determinism results

| Seed | Route (frames / events) | Replays (fresh process) | Batch sizes | Live vs replay checkpoints | Final hash |
|---|---|---|---|---|---|
| 12345 | 789 / 285 | A, B (batch 60), b1, b7, b240: **all identical**, all `win.check()` true | 1, 7, 60, 240 | 13/13 equal | `f2e77342` |
| 42 | 327 / 285 | all 5 identical, all won | 1, 7, 60, 240 | 5/5 equal | `67c36487` |
| 9001 | 779 / 285 | all 5 identical, all won | 1, 7, 60, 240 | 12/12 equal | `21e92066` |
| route 12345 under seed 777 | same events | hashes differ from checkpoint 1 (f60); saw x every ~60 f: 814,815,710,605,500… vs 766.5,850,802.5,652.5,502.5… | 60 | n/a | `6999ffa8` (still won) |
| route 12345 under seed 5 | same events | **2 deaths, no win**: the hazard pattern changes the outcome | 60 | n/a | n/a |
| routes 12345 and 9001 under seeds 1–4 | same events | won (the saw happened to miss) | 60 | n/a | n/a |

All three routes have 285 events because the policy walks the same path for every seed; only its waits change.

| Timing | Value |
|---|---|
| Fresh hidden window: `loadFile` until the API is ready | 74–87 ms (whole process, spawn to exit for a replay: 460–780 ms) |
| Replay, batch 60 (14 `executeJavaScript` calls for 789 frames) | 8–10 ms, **~60k–93k frames/s** |
| Replay, batch 7 / batch 1 | ~17k–22k frames/s / ~3.1k–3.9k frames/s (round-trip bound) |
| `executeJavaScript` round trip | 0.14 ms |
| Raw `stepNoDraw(360000)` inside the page | ~19M frames/s (toy sim; a real game will be far slower) |
| Screenshot with a freshness check | after the state changes, the first `capturePage` is stale and the second is fresh (13/13 logged: 34–57 ms per look). With no change since the last capture it is fresh at once (15–17 ms) |
| Visibility | `show`/`focus` events 0 in every process; `isVisible()` and `isFocused()` false at exit; no foreground change |

The visibility proof here is the in-process listeners only. Unlike B0, I did not run an external `EnumWindows` watcher.

## Part B: a real LLM tester

The MCP server is hand-rolled JSON-RPC 2.0, newline-delimited over stdio. It forwards to the Electron host over loopback
HTTP (`127.0.0.1`, random port, 24-byte per-run token; a wrong token gets 403). Its tools:
- `game_status`
- `game_look` (PNG plus text)
- `game_act {actions[], frames 1..240}`: hold the actions, step, then stay paused
- `game_step {frames 1..600}`
- `game_reset`

The CLI ran exactly as in the WO: `CLAUDE_CONFIG_DIR=.claude_work`, `-p` with the prompt on stdin,
`--output-format stream-json --verbose --tools "" --strict-mcp-config --mcp-config … --setting-sources ""
--no-session-persistence --permission-mode dontAsk --allowedTools mcp__game__…`, `--model sonnet --max-turns 80`,
`MCP_TIMEOUT=10000`, and `shell:false, windowsHide:true`. Every run used seed 12345.

| Run | What look/status return | Outcome | Turns | Tool calls (look/act/step) | Wall | Cost | Tokens (in / cache-create / cache-read / out) | Route → headless replay |
|---|---|---|---|---|---|---|---|---|
| r1 | hand-written state text **plus layout and physics numbers**, plus a PNG | **WON**, 0 deaths, frame 379 | 8 | 7 (0/5/1) | 15 s | $0.046 | 12 / 7.7k / 29.5k / 1.2k | 13 events → won at batch 60 and 1, `6783de75` |
| r2 | raw `state()` + `entities()` JSON plus a PNG, **no physics** | **WON**, 0 deaths, frame 379 | 12 | 11 (0/8/2) | 19 s | $0.054 | 20 / 8.8k / 59.1k / 1.2k | 19 events → won at 60 and 1, `6783de75` |
| r3 | **screenshot plus a one-line HUD only** (no coordinates anywhere) | **WON**, 0 deaths, frame 349 | 23 | 22 (9/10/2) | 24 s | $0.087 | 26 / 14.4k / 103.7k / 1.9k | 25 events → won at 60 and 1, `8bc249c1` |
| (r2, first try) | the server crashed at start (my bug) | no play; the model printed fake `<invoke>` text | 1 | 0 | 3 s | $0.013 | n/a | n/a |

Total spend was **$0.20** of the $8 cap. No run came near `--max-turns` or the $3/$2.5 budgets. r1 and r2 reached the same
final hash because the saw does not depend on the player and both runs touched the door on the same frame.

How the model played:
- In r1 and r2 it **never called `game_look`**. It computed jumps from the numbers instead.
- In r2 it worked out the physics from the state that each `game_act` returned: "Jump is high. Continue right to land past
  the pit."
- In r3 it read the pit position from the first screenshot ("Pit is 380-460") and looked after almost every action. It
  corrected one short landing near the key with a 6-frame nudge.
- No misjudged jumps, overshoots or loops showed up. The level is not hard enough to produce them.

## Surprises

1. **Parallel tool calls.** Sonnet sent two `game_act` calls in one assistant message, in r1 and r3: first "right 103",
   then "right+jump 40". Order mattered and here it was kept. The play server must still **serialise calls in the order
   they arrive (a mutex per game)** and say in the tool description that each call runs after the previous one. Better
   still, give the model a sequence tool (below) so it never needs to send acts in parallel.
2. **A silent MCP failure turns into hallucinated play.** A start-up crash left `init.mcp_servers[0].status:"failed"`. The
   CLI still ran, and the model wrote `<invoke name="game_status">` as plain text and stopped after 1 turn. This confirms
   B0 surprise 4: the engine must abort a tester run unless every MCP server is `connected` in `init`. My runner now does
   this.
3. **The first capture after a state change is stale**, and so is a render-id check. Each `capturePage` triggers a hidden rAF redraw,
   which bumped a render counter past the id I was waiting for, so the check never matched. The fix is to encode the
   **committed simulation frame** in a 4×4 marker pixel and capture again until it matches. That took exactly 2 tries in
   all 13 captures with a logged try count; the B-run looks fit the same pattern (42–57 ms after an act).
4. **Edge-triggered inputs and back-to-back holds.** `hold` releases at `f0+frames`. If the next call presses the same
   action on that frame, the release and the press land on the same frame, so the action never goes up and a second jump
   does not fire. That is correct for a held key, but it surprises the model. The tool description now states it. The API
   should make it explicit (below).
5. **The state right after an act still shows the actions held.** The release happens at the start of the next frame.
   This is harmless, but `state()` should say which actions are scheduled.

## Recommendations for the real play server

- **Tools** (all keep the game paused between calls):
  - `look {region?, scale?}` returns a PNG plus the state text described below.
  - `act {actions[], frames}`, with a cap of 240 frames.
  - `act_sequence {steps:[{actions[], frames}], stop_on:["death","event:*"]}` runs an ordered plan in one call and stops
    early at the first listed event. This replaces parallel acts and cuts turns.
  - `wait {frames | until:"event"|"entity condition", max}`.
  - `reset {checkpoint?}`, `status`.
  - `route` and `verify` (engine side only, not given to the model).
  - `teleport/give/setFlag` only in an "investigate" mode that **marks the session as not a proof**. The route recorder
    drops the session's proof eligibility when they are used.
- **Defaults:** act frames 1–240, step 1–600. Tell the model to use 1–10 frames near hazards and 20–60 on open ground. Its
  own choices were 6–103 frames per act.
- **What `look` returns:** the screenshot plus compact, generic text that any template can produce from `state()` and
  `entities()`:
  - the frame, the HUD values, win/lose
  - the player's box, velocity and grounded flag
  - each entity's id, type, box and velocity
  - the events since the last call: jump, land, pickup, death, win
  - the `textLog` strings since the last call

  Raw JSON (r2) was good enough without hand-written prose. Keep the image, because the model only uses it when the text is
  thin (r3), and that is the common case for an unfamiliar generated game.
- **`act` and `wait` return:** the events in that window plus the state text, and **no image**. That kept turns cheap: a
  turn costs about 4–5k cached tokens, and a look adds roughly 1k image tokens.
- **Budgets:** start at `--max-turns 60` and `--max-budget-usd 1` per tester run for small games. The measured runs used
  ≤23 turns and ≤$0.09. Re-measure on a hard level before tightening. Keep `MCP_TIMEOUT=10000` and fail the run if the
  server is not connected.
- **Prompt hints that worked:**
  - "the game is frozen between your calls; time only moves when you act/step"
  - "60 frames = 1 s"
  - "probe the physics on safe ground first" (r2 did this implicitly)
  - "stop with WON when the state says won"
  - the controls and the goal, taken from the brief

  Physics numbers are optional. The Director's design doc can include them when known.
- **The proof:**
  1. The engine calls `input.route()`, which returns the events up to the win frame plus `endFrame`.
  2. It replays the route in a **fresh** pooled window with the same seed.
  3. It requires `win.check()`, and also that the replay hash matches the live checkpoints up to `endFrame`.

  That last check costs nothing and catches nondeterminism in the game code.

## Recommendations for tester API v1 (in every template)

- **Must have:**
  - the paused start in test builds
  - `time.step(n)` as the **only** way the sim advances
  - an input queue keyed by frame, applied at the start of the frame. Inputs never touch the sim directly, so batch size
    cannot matter.
  - a recorder of applied events `{f, action, down}`
  - `route()` and `loadRoute(route, seed?)`
  - `hash()` over a canonical snapshot that includes the RNG state, plus checkpoints every 60 frames
  - `win.check()`, `lose.check()`
  - `events(since)`, `textLog(since)`
  - a committed-frame marker pixel, or another readback, so the host can reject stale captures
- **`input.hold` semantics:** document "release at `f0+frames`". Add `input.tap(action)` (down one frame, up the next)
  and let `hold` take `{rePress:true}`, which forces one released frame for edge-triggered actions.
- **`state()` must also expose** the scheduled releases and the seed, and **`entities()`** must give boxes in one
  coordinate space (world pixels, with the y direction stated).
- **The sandbox lint and the `tester-api` skill must forbid** these in simulation code: `Math.random`, `Date.now`,
  `performance.now` and rAF timestamps. Rendering may use its own cosmetic RNG.
- **Quantise or use integer maths in hazard and physics logic where you can.** In this toy every value is an exact binary
  fraction, so the hashes should also hold across machines. That was not tested here.

## Key code

```js
// seeded RNG: its state goes into the snapshot and the hash
function mulberry32(seed) { let s = seed >>> 0; return { next() { s = (s + 0x6d2b79f5) >>> 0; let t = s;
  t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }, get state() { return s; } }; }

// fixed-step tick: inputs come only from the frame-keyed queue, then the recorder logs what was applied
function applyInputs() { while (pending.length && pending[0].f <= S.frame) { const e = pending.shift();
  S.actions[e.a] = e.d; recording.push({ f: S.frame, a: e.a, d: e.d }); } }
function tick() { applyInputs(); if (!S.won && !S.lost) update(); S.frame++;
  if (S.frame % 60 === 0) hashes.push({ f: S.frame, h: hash() }); }

// live play: accumulator on rAF; in test builds `paused` stays true and only time.step(n) calls tick()
function loop(now) { const dt = Math.min(250, now - last); last = now;
  if (!paused) { acc += dt * scale; let n = 0; while (acc >= 1000 / 60 && n < 5) { tick(); acc -= 1000 / 60; n++; } }
  draw(); requestAnimationFrame(loop); }
// keyboard goes through the same queue, so human play is recordable too
addEventListener("keydown", (e) => { const a = KEYMAP[e.code]; if (a && !e.repeat) pending.push({ f: S.frame, a, d: true }); });

hold(actions, frames) { const f0 = S.frame; for (const a of actions) { schedule(a, true, f0); schedule(a, false, f0 + frames); }
  step(frames); draw(); return { from: f0, to: S.frame, events: gameEvents.filter((e) => e.f >= f0) }; }
route() { return { v: 0, seed, endFrame: S.won ? S.wonFrame : S.frame, won: S.won,
  events: recording.filter((e) => !S.won || e.f < S.wonFrame) }; }
```

```js
// host: reject stale captures by reading the committed-frame marker (BGRA pixel 0,0)
await ex("__CE_TEST__.render()"); const f = await ex("__CE_TEST__.time.frame()");
for (let i = 0; i < 12; i++) { const img = await wc.capturePage(undefined, { stayHidden: true }); const b = img.toBitmap();
  if ((b[2] | (b[1] << 8)) === (f & 0xffff) && b[0] === 90) return img; wc.invalidate(); await sleep(20); }
```

## Risks and open questions

1. **Phaser.** The pattern maps onto Phaser as follows; the docs confirm each call, but it is untested:
   - `game.loop.sleep()` stops its rAF/TimeStep.
   - `game.step(time, delta)` runs one full update and render, so the template calls it with a fixed `delta = 1000/60`
     and a synthetic `time`.
   - Arcade physics has `fixedStep`. Matter physics, tweens and timers must all take the fixed delta.
   - The template must seed Phaser's own RNG and forbid `Math.random`. Input must go through the action queue, not
     Phaser's keyboard plugin state.
   - The template spike should check this with the same hash test.
2. **Three.js.** There is no engine loop; the template owns it (`setAnimationLoop` only for live play). Physics libraries
   (if any) need a fixed step and a deterministic build.
3. **PixiJS.** `Ticker` must be stopped and not auto-started in test builds, and the sim must step from our tick.
4. **Cross-machine floats.** Same-machine determinism is proven. `Math.sin/cos/pow` can differ by 1 ULP across
   CPUs/engines; replays happen on the same machine and Electron build, so this matters only for shared routes. Ask
   Coders to avoid transcendental functions in sim state, or snap the values.
5. **Asset loading and async.** Any await inside the sim (an audio decode, lazy textures) breaks frame-exactness. The
   template must load everything before frame 0, and `time.step` must be synchronous.
6. **Difficulty.** This level did not stress the tester. Before we set budgets, open questions:
   - How many turns and how much money does a level with frame-tight timing take?
   - Does Sonnet still avoid loops when it fails 5 times in a row?
   - When should a tester escalate to "probably unwinnable" (which is useful evidence for the Director)?

   Proposal: an S3b with a moving-platform and chaser level, plus a deliberately unwinnable variant.
7. **Haiku and Codex testers** were not tried. The cost is already low with Sonnet.
8. **Parallel tool calls** may arrive concurrently in other CLI versions. Serialise on the server whatever the client does.
9. **Very long sessions.** Context grew to ~104k cache-read tokens in 23 turns with 9 images. A 100+ turn session would
   need image pruning: return an image only on `look`, and maybe downscale to 640 px.
