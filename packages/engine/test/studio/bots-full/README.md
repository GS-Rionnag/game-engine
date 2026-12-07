# Full-build bot scripts (fake CLI v2, Z / F40)

`FAKE_CLAUDE_BOT_DIR` for `apps/desktop/e2e/studio-build.spec.ts`: a whole studio build from the prompt to
`build.finish` in the hidden app. It reuses `../bots` (design.md, the lantern's glow) and adds what the finish gates
need:

- the coder's win check (`files/win.ts.txt`) needs the goal within 140 moved ticks: the tester's straight run
  (hold Right, about 125 ticks) wins, while random play (the fuzz) and no input (the proof's control run) do not;
- the tester plays through `game_act` (the engine freezes that route and proves it);
- the critic (the `quick` panel's newcomer) plays a little and finds nothing; the Inspector rules `pass`.

Every other role answers a noop. The Director's own runs crash on purpose (the spec's fault), so the engine's fallback
playbook drives the build.
