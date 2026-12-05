# Building a large app with multiple AI coding agents — research notes (2026-12-05)

Input for the "how we build it" part of brainstorming. Not decisions yet. **[anecdotal]** = single-practitioner evidence.

## Key practices
1. **Spec first, in the repo.** Interview → written spec → fresh session builds from it; reviewer checks against the same file. Repo `docs/` is the system of record (design docs, plans, ADRs, DESIGN/FRONTEND/QUALITY files). Avoid over-specifying (Thoughtworks rates heavyweight spec-driven dev "Assess").
   - https://code.claude.com/docs/en/best-practices · https://openai.com/index/harness-engineering/ · https://martinfowler.com/articles/exploring-gen-ai/sdd-3-tools.html
2. **Parallelism needs boundaries.** One git worktree + one session per writing agent; app must boot in every worktree. Freeze contracts (typed IPC channels, agent-event schema, provider interface) before parallel slices. Practical limit ≈ 3–4 parallel agents per human **[anecdotal]**. Track tasks in git-backed files (progress file, feature list).
   - https://www.anthropic.com/engineering/building-c-compiler · https://simonwillison.net/2025/Oct/5/parallel-coding-agents/ · https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents
3. **Context hygiene.** AGENTS.md/CLAUDE.md as a short map (≈60–200 lines); path-scoped rules; keep sessions short, `/clear` between tasks; write progress to markdown between phases. Codex truncates combined AGENTS.md beyond 32 KiB.
   - https://www.humanlayer.dev/blog/writing-a-good-claude-md
4. **Quality gates as hooks/lints, not prose.** Stop-hook typecheck+tests, formatter hooks, architecture lints with fix instructions, require evidence (command output, screenshots). Watch for agents weakening tests. Skeptical browser-driven evaluator. Cross-model review (Codex ↔ Claude), capped at ~2 rounds **[anecdotal]**.
   - https://newsletter.kentbeck.com/p/augmented-coding-beyond-the-vibes · https://www.anthropic.com/engineering/harness-design-long-running-apps
5. **UI quality.** Design direction + tokens first (DESIGN.md), then components in Storybook, reference screenshots, human taste checkpoints, screenshot baselines.
   - https://claude.com/blog/improving-frontend-design-through-skills · https://storybook.js.org/docs/ai/mcp/overview
6. **Milestones.** Walking skeleton / tracer bullet end-to-end first, then one vertical slice at a time with agreed success criteria.
   - https://www.aihero.dev/tracer-bullets

## Common failure modes → mitigations
| Failure | Mitigation |
|---|---|
| Duplicate code instead of reuse | Shared-utility rules + periodic cleanup/dedup agent |
| Premature "done" | Pass/fail feature list, end-to-end checks, evidence required |
| Lost work between sessions | Progress files, descriptive commits, smoke test at session start |
| Repeated mistakes | Every mistake becomes an AGENTS.md line, lint, or hook |
| Generic UI | Design skill + explicit design criteria + human review |
| Over-built orchestration | Don't build fleet tooling for a handful of agents **[anecdotal]** |

## Candidate workflow (to confirm during brainstorming)
- **Phase 0 — specs (single chat):** PRD with acceptance criteria, architecture doc, ADRs, DESIGN.md, feature checklist.
- **Phase 1 — walking skeleton (single agent):** monorepo, Electron main/preload/renderer, one typed IPC call that spawns `claude` and streams an event into one animated UI element; checks + CI + hooks.
- **Phase 2 — freeze contracts** in a shared package; changes need human approval.
- **Phase 3 — design system** in Storybook; human taste review; screenshot baselines.
- **Phase 4 — parallel vertical slices:** orchestrator chat (planning, task board) + 2–3 worker chats in separate worktrees (Claude and Codex), TDD, evidence, PR + CI, cross-model review, merge one at a time.
