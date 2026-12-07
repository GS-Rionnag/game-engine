# Scripted studio bots (fake CLI v2)

`packages/engine/test/fixtures/fake-claude.mjs` plays these when stdin starts with `[[bot:<type>]]`.
`runtime.mjs` documents the script format, the faults and the environment (`FAKE_CLAUDE_BOT_DIR`, `_STATE`, `_LOG`,
`_FAULTS`, `FAKE_CLAUDE_SEED`); `mcp-client.mjs` is the MCP client (the real CLI's handshake, W0 row 1).

One script per role (director, archivist, designer, coder, artist, sound, scribe, inspector, builder, tester, critic). Together
they turn the Canvas starter into *Lantern Run*: the designer writes `design.md` and the design meta (one coder module,
`game-core`, owning `src/game/**`), the coder rewrites `src/game/{level,sim,rules}.ts` through `fs_write`, and the
scribe, sound and artist bots each write a file in their own roots. The starter route, "hold Right", wins in about 125
frames. The `files/**/*.txt` are the real source text (`.txt` keeps them out of the formatters and the type-checker).

**As an app demo** (`FAKE_CLAUDE_BOT_DIR` unset, `FAKE_CLAUDE_BOT_STATE` set so runs are numbered): the Director's first
run is one static turn, and every later run crashes, so the engine's fallback playbook asks the rounds, proposes the
brief and orders the crew (the scripted Director never asks by itself). The design meta names no lose check: the first
gate build after approval is the seeded starter's, which has no `lost` export yet, so the board shows the starter
before the coder's Lantern Run code lands (WO12.R5-bug1).
