# Work order: implement one agent stage (Lorekeeper / Designer / Writer)

Your prompt names the stage. Do only that stage. Don't commit.

## Read first
- `AGENTS.md`
- `docs/superpowers/plans/2026-12-05-m3-mystery-end-to-end.md` — Architecture, Global Constraints, Review Focus, and **your stage's task** (5 Lorekeeper, 6 Designer, 7 Writer).
- Design spec §2.1 canon contract: `docs/superpowers/specs/2026-12-05-character-engine-v1-design.md`.
- Your output schema: `packages/contracts/src/stages.ts`.
- Pattern to copy: `packages/engine/src/stages/director.ts` + `director.md` and how `registry.ts` declares a stage (don't edit `registry.ts`).
- `@ce/world`: `indexWorld`, `worldSummary`; the real world is `worlds/quillbarrow/` (load with `loadWorldPack`).

## Skills
`test-driven-development`, `verification-before-completion`. Context7 for any library API you're unsure of.

## Deliverables (only these files)
- `packages/engine/src/stages/<stage>.md` — instructions for the model, < 80 lines: role, the canon contract in brief, exactly what to produce, quality bar, common mistakes to avoid. Written for Claude: direct, concrete, with one tiny example.
- `packages/engine/src/stages/<stage>.ts` — `export const <stage>Spec: StageSpec<Output>` (instructions via `?raw` import like director; model and timeoutMs per plan Global Constraints) and `export async function run<Stage>(provider: AgentProvider, input: <Input>, ctx: StageContext): Promise<Output>` where `StageContext` is whatever `director.ts` uses (onEvent/signal/buildId — mirror it). Build the prompt from the inputs (keep it compact: pass only the world records the stage needs, not the whole pack). **Post-validate** the output against the world (ids exist; stage-specific rules below); on violations, retry once with the violation list appended; then throw `ProviderError("bad-output", <list>)`.
- `packages/engine/test/stages/<stage>.test.ts` — fake-provider tests: prompt contains what it must; valid output passes; an invalid id triggers exactly one retry; still invalid → bad-output.

Stage-specific rules:
- **Lorekeeper** — input `{ prompt, director, answers, world }`; output ids must exist in their kinds; must include ≥ 3 characters able to be suspects (not Tamsin) and ≥ 2 places; prefer facts tied to the request (stolen storm → vault, ledger, clerk, Mayor, witnesses).
- **Designer** — input `{ prompt, director, answers, selection, world }` (pass full records only for selected ids); output must use only selected ids; follow mystery v1 shape (2–4 rooms, 3–4 suspects incl. culprit, 3–6 clues, each clue's `implies` a suspect, the culprit implied by the most clues); room sizes within schema bounds; `playerCharacter` from the answers ("who you play as") if it's a world character, else `char.tamsin`.
- **Writer** — input `{ prompt, answers, selection, design, world }` (pass full character records incl. speech for the cast); one graph per non-player cast member; 3–8 nodes; `kind: "fact"` lines must cite ids from the world; clue-giving choices use `giveClue` effects whose ids match `design.mystery.clues`; voice: use the character's diction, catchphrases and sample lines as style references (don't just repeat the sample lines).

## Verify
1. `npm run check` (if it fails only on files outside yours, say so).
2. One **live** call against the real Claude CLI with a small tsx script in your scratch dir (not the repo) using `new ClaudeProvider()`, the Tamsin world, the prompt "a detective game where someone stole the town's bottled storm", and default answers (for Designer/Writer, feed outputs from fixtures you write by hand or from a previous stage's live output saved in scratch). Paste a short excerpt of the real output and its duration/cost.

## Report (≤ 160 words)
Files, test results, live-call excerpt + timing, prompt-design choices worth reviewing.
