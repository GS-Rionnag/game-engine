# F40 bot scripts (fake CLI v2)

`FAKE_CLAUDE_BOT_DIR` for `../run-studio.int.test.ts`: the designer writes `design.md` and a design with one coder
module (`src/lantern/**`, which holds the win check); the coder writes that module through `fs_write`. Every other
role answers a noop. The Director's turns are the engine's fallback playbook (see the test).
