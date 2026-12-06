# Work order: build Red Thread components (Storybook-first)

Your prompt lists the components. Build only those. Don't commit.

## Read first
- `docs/design/DESIGN.md` — tokens, motion system, component inventory with states, accessibility. This is binding.
- Mockups for look and motion: `docs/design/directions/direction-3-red-thread.html` and `direction-3-red-thread-dark.html` (open in a browser; read their CSS/JS for exact values).
- `docs/superpowers/plans/2026-12-05-m7-red-thread-visual.md` — Global Constraints, Review Focus, Task 4.
- Theme system: `apps/desktop/src/renderer/theme/*` (tokens, `data-theme`, `data-world`, `useTheme`); Storybook config `apps/desktop/.storybook/*` (theme/world/reduced-motion toolbars).

## Skills
`frontend-design`, `emil-design-eng`, `apple-design`, `animate`, `choreograph`, `motion` (Motion's hosted skills via the `motion` MCP: use `search-motion-docs` for any `motion/react` API), `animation-performance`, `test-driven-development`, `verification-before-completion`. Storybook skills: `npx storybook skills` (local, pinned) if useful.

## Rules
- Location: `apps/desktop/src/renderer/components/<Name>/{<Name>.tsx,<Name>.stories.tsx,index.ts}` (+ `<name>.test.ts` for pure logic).
- Styling: Tailwind utilities on the token-mapped theme only (no raw hex, no `neutral-*`). Motion via `motion/react` (add `motion` as an exact-pinned dependency of `@ce/desktop` if missing — coordinate: only add it if `package.json` lacks it at the time you run).
- Every state in DESIGN.md gets a story; every story must look right in light AND dark and with reduced motion (toolbar). Interactive components get Storybook interaction tests (`play` functions).
- Accessibility: roles/labels, keyboard, focus ring per DESIGN.md, contrast per theme.
- Performance: transform/opacity/clip-path only; no layout thrash; respect `prefers-reduced-motion` and the toolbar flag.

## Verify
1. `npm run check` and `npm run test-storybook` (if failures are only in files outside your list, say so).
2. `npm run build-storybook`, serve `apps/desktop/storybook-static`, screenshot each component's key states in light and dark with `npx playwright-cli` into `C:/Users/dev/AppData/Local/Temp/claude/766b3af93d790058/544bec7e-0a59-47cf-8e1b-30621ee21afa/scratchpad/m7/components/` and LOOK at them against the mockups; iterate until they match. Stop servers.

## Report (≤ 150 words)
Components + states built, screenshot paths, deviations from DESIGN.md and why.
