# M7 Red Thread Visual Identity Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The app looks and moves like the approved Red Thread direction, in light and dark: playing-card crew with cue lights, book pane with footnoted quotes, red threads drawn from each quote to the game element it became, a polished Play screen, and every other screen restyled — driven by the real engine event stream.

**Architecture:** Design tokens (light + dark + world theme) live in one CSS file consumed by Tailwind v4 `@theme` and by the player frame (theme passed over the frame protocol). Components are built and reviewed in Storybook 11 first, then composed into screens. The Live Build view is a pure function of the engine event stream (`build-state` reducer → view model), so it can be developed and demoed by replaying a recorded `build-log.jsonl`. Threads are an SVG overlay anchored to element refs (per DESIGN.md recommendation).

**Spec:** `docs/design/DESIGN.md` (source of truth for tokens, motion, components, screens, event needs). Reference mockups are not included in this public copy.

## Global Constraints
- Everything in DESIGN.md is binding: tokens, type, motion durations/easings, reduced-motion rules, contrast targets, focus rings, keyboard access.
- Both themes ship together: `System` (follows `prefers-color-scheme`) default, manual Light/Dark persisted in settings. No component is "done" until it's verified in both.
- CSP stays strict: fonts are bundled locally (e.g. `@fontsource/*` packages), never loaded from Google at runtime. No inline scripts.
- Motion: Motion (`motion/react`) for UI, CSS for simple state transitions, PixiJS only inside the game. Animate transform/opacity/clip-path only; 60 fps on the live view with 30+ threads.
- Contracts change additively only. Skills: `frontend-design`, `emil-design-eng`, `apple-design`, `animate`, `choreograph`, `motion`, `animation-performance`, `review-animations`, `shadcn` (if using its primitives), `pixijs` (player), `playwright-cli` (verification).

## Review Focus
1. Theme switch mid-build / mid-game → everything re-themes without reload, including the game frame and threads.
2. Very long build (many facts, repairs) → threads don't pile into noise; thread count capped/clustered per DESIGN.md; no frame drops.
3. Reduced motion → every animation has a non-animated equivalent; nothing essential is conveyed only by motion.
4. Window resize during live build → thread anchors recompute; nothing detaches.
5. Failure and cancel states in both themes are readable and calm.

---

### Task 1: Event-stream and protocol additions (contracts + engine)
Per DESIGN.md "event stream" section: emit `blueprint.patched` per element (op, element {kind,id,placeId,tile}, provenance); `fact.selected` per pick with `why` and `source {chapter,start,end}`; `stage.progress` with `focus {kind, elementId, factIds}`, `done/total`, plain-words `message`; `canon.issue.elementId`; `canon.resolved.byStage`; `test.result.check`. Player protocol: `theme` in, `clue-gained` out. IPC `getPassage(worldId, chapter, start, end, context)`. Split: **1a** contracts + tests; **1b** engine emission (Builder emits per-element patches; Lorekeeper emits picks with sources; stages emit progress) + tests; **1c** desktop IPC getPassage + protocol messages.

### Task 2: Tokens, fonts, theme system
`apps/desktop/src/renderer/theme/{tokens.css,themes.ts,ThemeProvider.tsx}`: light/dark token sets from DESIGN.md into Tailwind `@theme`; world theme layer (Tamsin values from DESIGN.md, later read from the world pack); bundled fonts; Light/Dark/System toggle persisted (main-process settings file via IPC, additive contract), `prefers-color-scheme` listener. Storybook decorator for theme switching.

### Task 3: Storybook 11
Install Storybook 11 for the renderer (Vite builder), its agent skills via `npx storybook automigrate skills` (vet before keeping), Vitest addon for interaction tests, theme toolbar (light/dark). Add `npm run storybook` and `npm run build-storybook` (not part of `check`). Update AGENTS.md tooling section.

### Task 4: Core components (Storybook-first)
Group A (Sonnet high): buttons, inputs, question picker, games list item, toast, focus ring, cue light. Group B (Opus high): crew card with flip (face-down → called → working → done → failed/repairing), quote card with footnote number, fact chip, stage progress. Each with stories for every state × both themes and reduced-motion; interaction tests where interactive.

### Task 5: Live Build screen
Book pane (selected chapter passages, highlighted quotes with footnote numbers — via getPassage), board pane (abstract room plan built from `blueprint.patched` events: rooms, cast tokens, objects), crew rail with cards + cue lights, thread overlay (SVG; anchored to quote spans and board elements; draw-on animation; cluster/cap rules), counters ("N placed things tied to the book / 0 loose"), canon issue states (thread turns warning/error colour; resolves). Driven by the reducer; a dev "Replay build" loads a `build-log.jsonl` at speed ×1/×4. Opus high, split into 5a layout + book pane, 5b board + crew rail, 5c thread overlay + choreography.

### Task 6: Play screen + player theming
Frame receives theme tokens; Pixi palette from tokens (board grid, room outlines, tokens as in mockup — circular initials with world-accent rings); dialogue box, notebook, accuse panel, toast, win/lose restyled per DESIGN.md inside the frame (DOM overlay, CSP-safe); the quote-under-dialogue "built on this line" card with a thread to the speaker. Sonnet high.

### Task 7: Other screens
Studio prompt (hero prompt, world chip, Your games), Questions, Failure/cancel, World explorer (quote cards, footnotes), settings (theme toggle). Sonnet medium.

### Task 8: Visual + motion review
Screenshot every screen in both themes and compare to the mockups; `review-animations` + `animation-performance` pass with a DevTools performance trace of a replayed build (Chrome DevTools MCP); fix list → fix orders. Opus.
