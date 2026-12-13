# M0–M1 Foundation (Skeleton + Contracts) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A running Electron app where you type a prompt, the engine runs one real `claude` CLI call whose events stream live into the UI, and a hard-coded tiny blueprint is rendered by the PixiJS player in a sandboxed frame — on top of frozen shared contracts and working quality gates.

**Architecture:** npm-workspaces monorepo. `packages/contracts` (zod schemas) is the only shared vocabulary. `packages/engine` (pure Node, no Electron) owns the Claude CLI adapter and the pipeline state machine. `packages/player` (PixiJS) renders blueprints in any browser. `apps/desktop` (Electron Forge + Vite + React) hosts the engine in a `utilityProcess` and the player in a sandboxed iframe.

**Tech Stack:** Node 24, npm 11 workspaces, TypeScript 7.0.2 (strict), Electron 45.6.1, Electron Forge 8.0.1 + plugin-vite + plugin-fuses, Vite 8.4.1, React 19.3.1, Tailwind 4.3.5, zod 4.6.7, XState 5.33.4, pixi.js 8.23.0, Vitest 5.1.2, Biome 2.6.10, Knip 6.52.0, dependency-cruiser 18.9.0, @playwright/test 1.65.2, cross-spawn.

**Spec:** `docs/superpowers/specs/2026-12-05-character-engine-v1-design.md`

## Global Constraints

- Package manager: **npm workspaces** (no pnpm/yarn; nothing installed globally). Exact versions pinned (no `^`).
- TypeScript `strict: true`, `noUncheckedIndexedAccess: true`, ESM everywhere (`"type": "module"`).
- `packages/engine` must never import `electron` or anything under `apps/`. Renderer code must never import Node built-ins. Enforced by dependency-cruiser.
- Renderer: `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, strict CSP. Player runs in a sandboxed iframe (`sandbox="allow-scripts"`), receives data only via `postMessage`.
- Fuses in packaged builds: RunAsNode off, EnableNodeOptionsEnvironmentVariable off, EnableNodeCliInspectArguments off, EnableEmbeddedAsarIntegrityValidation on, OnlyLoadAppFromAsar on.
- Remote debugging port 9222 only when `CE_DEV_DEBUG=1` and not packaged.
- v1 provider is **Claude only**. Never read, store, or proxy Claude credentials; never pass `--bare` (it refuses subscription login).
- Claude CLI invocation (verified 2026-12-05 against Claude Code 2.1.330 on a subscription login): `claude -p --output-format stream-json --verbose --include-partial-messages --json-schema <schema-json> --tools "" --strict-mcp-config --setting-sources "" --no-session-persistence --model <model>`; prompt on **stdin**; structured result is `result.structured_output` on the final `{"type":"result"}` line; `{"type":"rate_limit_event"}` lines carry `rate_limit_info`.
- Claude executable override: env `CE_CLAUDE_PATH` (used by tests to point at a fake CLI).
- Every check passes via one command: `npm run check` (typecheck, Biome, Vitest, Knip, dependency-cruiser).
- No secrets in committed files; no company-private details in code, fixtures, or commit messages.

## Review Focus

1. **Claude not installed or not logged in** → the app shows a clear status ("Claude Code not found" / "not signed in"), never a crash or a hang. Test in Task 4 (`detectClaude`) and Task 9 (E2E with `CE_CLAUDE_PATH` pointing at a missing file).
2. **Windows `.cmd` shim and paths with spaces** (`C:\Users\...\AppData\Roaming\npm\claude.cmd`) → spawns correctly. Test in Task 4 (spawn a fake CLI from a directory with a space in its name).
3. **Prompt with quotes, newlines, unicode, `%`, `&`, `^`** → reaches the model unchanged because it goes over stdin. Test in Task 4 (fake CLI echoes stdin back).
4. **User cancels mid-run** → the child process (and its children) is killed, a `build.failed` event with `reason: "cancelled"` is emitted, no zombie processes. Test in Task 5.
5. **Malformed, partial, or interleaved stream-json lines / CLI exits non-zero / rate limit hit** → adapter rejects with a typed `ProviderError` (`kind: "not-installed" | "not-signed-in" | "rate-limited" | "bad-output" | "exited" | "cancelled"`), and the UI shows it. Test in Task 4 with fixtures.

---

## File Structure

```
package.json                    workspaces, scripts (check, test, typecheck, lint, knip, depcruise, dev)
tsconfig.base.json              shared strict settings
biome.json  knip.json  .dependency-cruiser.cjs  vitest.workspace.ts
packages/contracts/src/
  world.ts        world pack schemas (§7)
  blueprint.ts    blueprint schemas (§8)
  events.ts       engine event union (§9.5)
  provider.ts     provider interface, ProviderEvent, ProviderError
  ipc.ts          IPC channel names + payload schemas
  index.ts
packages/contracts/test/*.test.ts
packages/contracts/fixtures/    tiny-world/ (valid world pack), tiny-blueprint.json
packages/engine/src/
  providers/claude/args.ts       build CLI args
  providers/claude/stream.ts     parse stream-json lines → ProviderEvents + result
  providers/claude/adapter.ts    ClaudeProvider (spawn, cancel, detect)
  pipeline/machine.ts            XState build machine (skeleton: director stage only)
  pipeline/run-build.ts          runBuild(): wires machine + provider + events
  stages/director.md             stage instructions (prompt file)
  stages/director.ts             stage definition (schema, prompt assembly)
  cli.ts                         `engine make --prompt "..."` (prints events as JSON lines)
packages/engine/test/            unit + spawn tests, fixtures/fake-claude.mjs, fixtures/*.jsonl
packages/player/src/
  index.ts         mountPlayer(el, blueprint) → PlayerHandle
  map.ts           blueprint place → tile layout (pure)
  test-hook.ts     window.__GAME__
packages/player/test/map.test.ts
packages/player/harness/index.html   standalone page for manual/Playwright use
apps/desktop/
  forge.config.js  vite.main.config.ts  vite.preload.config.ts  vite.renderer.config.ts  vite.player.config.ts
  src/main/index.ts            window, CSP, debug port, engine host launch, IPC routing
  src/main/engine-host.ts      utilityProcess entry: receives commands, runs engine, posts events
  src/preload/index.ts         contextBridge: window.ce = { startBuild, cancelBuild, onEvent, getStatus }
  src/renderer/main.tsx  App.tsx  screens/Skeleton.tsx  player-frame.tsx
  src/player-frame/index.html  index.ts   (sandboxed iframe page that mounts @ce/player)
  e2e/skeleton.spec.ts
.claude/settings.json (modify: Stop hook)
AGENTS.md (modify: commands + layout)
```

---

### Task 1: Workspace root and quality gates

**Files:**
- Create: `package.json`, `tsconfig.base.json`, `biome.json`, `knip.json`, `.dependency-cruiser.cjs`, `vitest.workspace.ts`, `.npmrc` (`save-exact=true`)
- Create: `packages/contracts/package.json`, `packages/contracts/tsconfig.json`, `packages/contracts/src/index.ts` (empty export), `packages/contracts/test/smoke.test.ts`

**Interfaces:**
- Produces: workspace package names `@ce/contracts`, `@ce/engine`, `@ce/player`, `@ce/desktop`; root scripts `check`, `test`, `typecheck`, `lint`, `knip`, `depcruise`, `dev` (→ `npm run dev -w @ce/desktop`).

- [ ] **Step 1:** Write `packages/contracts/test/smoke.test.ts`: `expect(1 + 1).toBe(2)`.
- [ ] **Step 2:** Run `npm run test` → FAIL (no vitest installed / config).
- [ ] **Step 3:** Create the root files. dependency-cruiser rules: `engine-no-electron` (from `^packages/engine` to `^electron$|^apps/`), `renderer-no-node` (from `^apps/desktop/src/renderer` to node built-ins), `player-no-node` (same for `^packages/player`), `no-circular`. `check` = `npm run typecheck && npm run lint && npm run test && npm run knip && npm run depcruise`. Install dev deps at root with exact versions.
- [ ] **Step 4:** Run `npm run check` → all pass.
- [ ] **Step 5:** Commit `chore: workspace root and quality gates`.

### Task 2: World pack contracts

**Files:**
- Create: `packages/contracts/src/world.ts`, `packages/contracts/fixtures/tiny-world/{world,characters,places,objects,events,rules}.json`, `packages/contracts/test/world.test.ts`

**Interfaces:**
- Produces (all exported zod schemas + inferred types):
  - `SourceRef = { chapter: number; start: number; end: number; quote: string }`
  - `FactId` = string matching `^(char|place|obj|event|rule)\.[a-z0-9-]+$`
  - `Character { id; name; aliases: string[]; description; appearance; personality: string[]; speech: { diction: string; catchphrases: string[]; sampleLines: string[] }; abilities: string[]; relationships: { to: FactId; kind: string }[]; usualPlaces: FactId[]; sources: SourceRef[] }`
  - `Place { id; name; description; connections: FactId[]; atmosphere; inhabitants: FactId[]; sources }`
  - `WorldObject { id; name; description; properties: string[]; foundIn: FactId[]; sources }`
  - `WorldEvent { id; summary; participants: FactId[]; place: FactId | null; order: number; sources }`
  - `WorldRule { id; statement; appliesTo: FactId[]; kind: "ability" | "constraint" | "physics" | "social"; sources }`
  - `WorldMeta { id; title; sourceEdition; summary; tone: string[]; themes: string[]; artStyles: string[] }`
  - `WorldPack { meta; characters; places; objects; events; rules }`
  - `validateWorldPack(pack: WorldPack): WorldIssue[]` — cross-reference check (every referenced FactId exists; ids unique; ids' prefix matches their collection). `WorldIssue = { factId: string; message: string }`.

- [ ] **Step 1:** Tests: `tiny-world` parses with `WorldPack.parse`; `validateWorldPack` returns `[]` for it; a copy with `usualPlaces: ["place.nowhere"]` yields one issue mentioning `place.nowhere`; duplicate id yields an issue; a character id `place.tamsin` (wrong prefix) yields an issue; `sources: []` is rejected by the schema (min 1).
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. Fixture: 3 characters (Tamsin, Wick Pollard, Mayor Grange), 2 places, 2 objects (incl. `obj.lantern`), 1 event, 2 rules — quotes taken verbatim from a public-domain e-text.
- [ ] **Step 4:** Run → PASS. **Step 5:** Commit `feat(contracts): world pack schema`.

### Task 3: Blueprint, events, provider and IPC contracts

**Files:**
- Create: `packages/contracts/src/{blueprint,events,provider,ipc}.ts`, `packages/contracts/fixtures/tiny-blueprint.json`, `packages/contracts/test/{blueprint,events}.test.ts`

**Interfaces:**
- Produces:
  - `Provenance = { kind: "canon"; facts: FactId[] } | { kind: "invented"; buildsOn: FactId[]; note: string }`
  - `Blueprint { meta: { id; worldId; type: "mystery" | "explore"; title; logline; prompt; setupAnswers: Record<string,string>; createdAt: string }; cast: CastMember[]; places: BlueprintPlace[]; objects: BlueprintObject[]; dialogue: Record<FactId, DialogueGraph>; logic: { variables: Record<string, boolean|number|string>; winWhen: Condition; loseWhen?: Condition }; mystery?: MysteryPlan; explore?: ExplorePlan; art: { styleId: string; palette: string[]; assets: AssetRef[] } }`
  - `CastMember { characterId: FactId; role: "player"|"suspect"|"culprit"|"witness"|"npc"|"hazard"; placeId: FactId; tile: [number, number]; behavior: "idle"|"wander"|"patrol"|"follow"; portrait?: string; sprite?: string; provenance: Provenance }`
  - `BlueprintPlace { placeId: FactId; width: number; height: number; tiles: number[][]; collision: boolean[][]; exits: { to: FactId; at: [number, number] }[]; provenance: Provenance }`
  - `BlueprintObject { objectId: FactId; placeId: FactId; tile: [number, number]; interaction: "inspect"|"collect"|"use"; clueId?: string; provenance: Provenance }`
  - `DialogueGraph { start: string; nodes: Record<string, { line: string; cites?: FactId[]; choices?: { text: string; next: string; requires?: Condition; effects?: Effect[] }[]; next?: string }> }`
  - `Condition`, `Effect`: minimal recursive union (`{ var: string; eq: boolean|number|string }`, `{ all: Condition[] }`, `{ any: Condition[] }`, `{ hasClue: string }`; effects `{ set: string; to: ... }`, `{ giveClue: string }`).
  - `MysteryPlan { culprit: FactId; motive: string; clues: { id; text; foundAt: { objectId?: FactId; characterId?: FactId }; implies: FactId; provenance: Provenance }[] }`; `ExplorePlan { goal: string; collectibles: FactId[]; hazards: { ruleId: FactId; characterId?: FactId }[] }`
  - `AssetRef { id: string; kind: "portrait"|"sprite"|"tile"|"prop"; path: string }`
  - `StageId = "director"|"lorekeeper"|"designer"|"writer"|"artist"|"builder"|"tester"|"canon"`
  - `EngineEvent` discriminated union on `type` with `buildId` and `at` (ISO) on every member: `build.started {prompt}`, `stage.started {stage}`, `stage.progress {stage; message}`, `stage.completed {stage}`, `stage.failed {stage; error: ProviderErrorShape}`, `agent.thinking {stage; textDelta}`, `agent.tool {stage; name}`, `fact.selected {stage; factId}`, `asset.created {assetId; path}`, `blueprint.patched {path: string}`, `test.result {ok; details}`, `canon.issue {severity: "error"|"warning"; message; factIds}`, `canon.passed {}`, `repair.started {stage; reason}`, `usage.updated {fiveHourUtilization?: number; resetsAt?: number}`, `build.completed {gameId}`, `build.failed {reason: string}`.
  - `provider.ts`: `ProviderErrorKind = "not-installed"|"not-signed-in"|"rate-limited"|"bad-output"|"exited"|"cancelled"`; `class ProviderError extends Error { kind; detail? }`; `ProviderEvent = {type:"text-delta"; text} | {type:"tool"; name} | {type:"rate-limit"; utilization?: number; resetsAt?: number; status: string}`; `ProviderStatus = { installed: boolean; version?: string; signedIn?: boolean; path?: string }`; `interface AgentProvider { readonly id: "claude"|"codex"; detect(): Promise<ProviderStatus>; run<T>(req: AgentRunRequest<T>): Promise<AgentRunResult<T>> }`; `AgentRunRequest<T> { stage: StageId; systemPrompt: string; prompt: string; files?: Record<string,string>; output: z.ZodType<T>; model?: string; signal?: AbortSignal; onEvent?: (e: ProviderEvent) => void }`; `AgentRunResult<T> { output: T; costUsd?: number; durationMs: number }`.
  - `ipc.ts`: `IpcChannels = { startBuild: "ce:start-build", cancelBuild: "ce:cancel-build", engineEvent: "ce:engine-event", getStatus: "ce:get-status" }`, payload schemas `StartBuildRequest { prompt: string (1..2000 chars) }`, `StartBuildResponse { buildId }`, `StatusResponse { claude: ProviderStatus }`.

- [ ] **Step 1:** Tests: `tiny-blueprint.json` parses; a cast member with `characterId: "tamsin"` (no prefix) fails; every `EngineEvent` variant round-trips `EngineEvent.parse`; unknown `type` fails; `StartBuildRequest` rejects `""` and a 2001-char prompt.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS. **Step 5:** Commit `feat(contracts): blueprint, events, provider, ipc`.

### Task 4: Claude CLI adapter

**Files:**
- Create: `packages/engine/{package.json,tsconfig.json}`, `src/providers/claude/{args,stream,adapter}.ts`, `test/claude-args.test.ts`, `test/claude-stream.test.ts`, `test/claude-adapter.test.ts`, `test/fixtures/fake-claude.mjs`, `test/fixtures/{success,rate-limited,malformed,not-signed-in}.jsonl`

**Interfaces:**
- Consumes: `AgentProvider`, `AgentRunRequest`, `ProviderEvent`, `ProviderError`, `ProviderStatus` (Task 3).
- Produces: `buildClaudeArgs(opts: { jsonSchema: object; model?: string; systemPrompt: string }): string[]`; `parseClaudeStream(lines: AsyncIterable<string>, onEvent?): Promise<{ structured: unknown; costUsd?: number; durationMs: number }>`; `class ClaudeProvider implements AgentProvider { constructor(opts?: { executable?: string }) }` — executable = `opts.executable ?? process.env.CE_CLAUDE_PATH ?? "claude"`.

- [ ] **Step 1:** Tests:
  - args: contains, in order-independent form, `-p`, `--output-format stream-json`, `--verbose`, `--include-partial-messages`, `--json-schema <JSON.stringify(schema)>`, `--tools ""`, `--strict-mcp-config`, `--setting-sources ""`, `--no-session-persistence`, `--append-system-prompt <systemPrompt>`; never contains `--bare`; includes `--model x` only when given.
  - stream: `success.jsonl` (copy of the 2026-12-05 spike output, trimmed) → `structured` equals `{"title":"The Case of the Bottled Storm","suspects":["Wick Pollard","Silas Thorne","Widow Fenn"]}` and emits one `rate-limit` event with `utilization: 0.09`; `malformed.jsonl` (truncated last line, no result) → `ProviderError` kind `bad-output`; a result with `is_error: true` → `exited`; `rate-limited.jsonl` (`status: "rejected"`) → `rate-limited`.
  - adapter (spawns `fake-claude.mjs`, which replays a fixture chosen by env `FAKE_CLAUDE_FIXTURE` and echoes stdin into a `text-delta`): runs from a temp directory **containing a space**; a prompt `He said "hi" & 100% ^ \n ünïcode` arrives byte-identical; `output` schema validation failure → `bad-output`; `CE_CLAUDE_PATH` to a missing file → `not-installed`; `not-signed-in.jsonl` (auth error text) → `not-signed-in`; aborting the signal mid-run (fake sleeps 5 s) rejects with `cancelled` within 2 s and the child pid no longer exists.
  - `detect()`: fake prints `2.1.330 (Claude Code)` for `--version` → `{ installed: true, version: "2.1.330" }`; missing → `{ installed: false }`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement. Spawn with `cross-spawn` (handles `.cmd` shims and quoting on Windows), `stdio: ["pipe","pipe","pipe"]`, prompt written to stdin then closed; stdout read line by line; kill the process tree on abort (`taskkill /T /F /PID` on Windows, process group `kill(-pid)` elsewhere — spawn with `detached: true` on POSIX). Validate `structured` with `req.output.parse`. Schema to pass: `z.toJSONSchema(req.output)`.
- [ ] **Step 4:** Run → PASS. **Step 5:** Commit `feat(engine): claude cli adapter`.

**Spike findings (2026-12-05, binding for Task 4):**
- Never spawn through `cmd.exe` / the `claude.cmd` shim on Windows: its ~8 KB command-line limit is smaller than real schemas (the full Blueprint schema is ~26 KB). Resolve the real executable: if `claude` resolves to an npm shim (`claude.cmd`/`claude` script), use `<npm prefix>/node_modules/@anthropic-ai/claude-code/bin/claude.exe` (Windows) or the shim's target; spawn with `shell: false`. Keep `CE_CLAUDE_PATH` as the override (tests point it at `node fake-claude.mjs` via a small wrapper or accept `CE_CLAUDE_PATH` + `CE_CLAUDE_ARGS_PREFIX`).
- Add `toCliJsonSchema(schema: z.ZodType): object` in `providers/claude/schema.ts`: `z.toJSONSchema`, delete top-level `$schema`, convert any `prefixItems` tuple to `items` + `minItems`/`maxItems`, and throw if the root is not `type: "object"` (the API rejects top-level `oneOf/anyOf/allOf`). Stage outputs are always plain objects; whole-Blueprint unions are never sent to the model.
- Verified: a mystery-variant Blueprint schema passed through this conversion produced a `Blueprint.safeParse`-valid object (Sonnet, 31 s, $0.09).

### Task 5: Build pipeline skeleton and engine CLI

**Files:**
- Create: `packages/engine/src/pipeline/{machine,run-build}.ts`, `src/stages/{director.md,director.ts}`, `src/cli.ts`, `src/index.ts`, `test/run-build.test.ts`

**Interfaces:**
- Consumes: `AgentProvider`, `EngineEvent`, `StageId` (Task 3); `ClaudeProvider` (Task 4).
- Produces: `DirectorOutput = { gameType: "mystery"|"explore"; title: string; questions: { id: string; text: string; options: string[]; default: string }[] }` (3–5 questions); `runBuild(opts: { prompt: string; provider: AgentProvider; onEvent: (e: EngineEvent) => void; signal?: AbortSignal; buildId?: string }): Promise<{ buildId: string; director: DirectorOutput }>`; package `@ce/engine` exports `runBuild`, `ClaudeProvider`; bin `ce-engine make --prompt <text>` printing one `EngineEvent` JSON per line.

- [ ] **Step 1:** Tests with a fake `AgentProvider` (in-memory): events arrive in order `build.started → stage.started(director) → agent.thinking* → stage.completed(director) → build.completed`; every event passes `EngineEvent.parse`; provider throwing `ProviderError("rate-limited")` → `stage.failed` then `build.failed`; aborting → `build.failed { reason: "cancelled" }`; provider rate-limit events map to `usage.updated`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement the XState v5 machine with states `idle → director → done | failed` (structure leaves room for later stages; one stage only now). `director.md`: role, the "invent freely, never contradict" contract (spec §2.1) in brief, task: infer game type (mystery/explore) and write 3–5 setup questions (type, length, who you play as, featured characters, art style) with defaults.
- [ ] **Step 4:** Run → PASS. Then manual smoke (spends a little usage): `npx ce-engine make --prompt "a detective game where someone stole the town's bottled storm"` → JSON event lines ending in `build.completed`, with 3–5 questions.
- [ ] **Step 5:** Commit `feat(engine): build pipeline skeleton and cli`.

### Task 6: Player package

**Files:**
- Create: `packages/player/{package.json,tsconfig.json}`, `src/{index,map,test-hook}.ts`, `test/map.test.ts`, `harness/index.html`, `harness/main.ts`

**Interfaces:**
- Consumes: `Blueprint` (Task 3), `tiny-blueprint.json` fixture.
- Produces: `layoutPlace(place: BlueprintPlace, tileSize: number): { tiles: { x: number; y: number; kind: number }[]; size: { w: number; h: number } }`; `mountPlayer(el: HTMLElement, bp: Blueprint, opts?: { tileSize?: number }): Promise<PlayerHandle>`; `PlayerHandle { destroy(): void; state(): { placeId: FactId; player: [number, number]; ready: boolean } }`; `window.__GAME__ = { ready: boolean; state(): ...; step(ms: number): void }` installed by `mountPlayer`.

- [ ] **Step 1:** Tests: `layoutPlace` on a 3×2 place returns 6 tiles with correct pixel coords for tileSize 32 and size `{w:96,h:64}`; a non-rectangular `tiles` array throws.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement with PixiJS v8 (`await app.init(...)`, use the `pixijs` skill): draw tiles as coloured rects, cast as labelled circles at their tiles, player highlighted; arrow keys move the player respecting `collision`. Harness page loads `tiny-blueprint.json` and mounts.
- [ ] **Step 4:** Run tests → PASS. Verify with `playwright-cli`: open the harness (`npm run harness -w @ce/player`), screenshot, `window.__GAME__.ready === true`, press ArrowRight, player x increments unless blocked.
- [ ] **Step 5:** Commit `feat(player): minimal blueprint renderer`.

### Task 7: Electron shell with secure defaults and engine host

**Files:**
- Create: `apps/desktop/package.json`, `forge.config.js`, `vite.{main,preload,renderer,player}.config.ts`, `src/main/{index,engine-host}.ts`, `src/preload/index.ts`, `src/renderer/{index.html,main.tsx,App.tsx}`, `src/renderer/global.d.ts`

**Interfaces:**
- Consumes: `IpcChannels`, `StartBuildRequest`, `StatusResponse`, `EngineEvent` (Task 3); `runBuild`, `ClaudeProvider` (Task 5).
- Produces: `window.ce: { startBuild(prompt: string): Promise<{ buildId: string }>; cancelBuild(buildId: string): Promise<void>; onEvent(cb: (e: EngineEvent) => void): () => void; getStatus(): Promise<StatusResponse> }`. Main ↔ engine host messages: `{ kind: "start"; buildId; prompt } | { kind: "cancel"; buildId } | { kind: "status" }` and back `{ kind: "event"; event } | { kind: "status"; status }`.

- [ ] **Step 1:** Implement main: `BrowserWindow` with the Global Constraints' webPreferences; CSP header via `session.webRequest.onHeadersReceived` (`default-src 'self'; script-src 'self'; frame-src ce-player:` plus dev-server allowances in dev only); `setWindowOpenHandler(() => ({ action: "deny" }))`; block navigation away from the app origin; `CE_DEV_DEBUG=1` → `app.commandLine.appendSwitch("remote-debugging-port","9222")` when `!app.isPackaged`. Fork `engine-host` with `utilityProcess.fork`; validate every IPC payload with the zod schemas; forward engine events to the renderer.
- [ ] **Step 2:** Preload exposes exactly `window.ce` above via `contextBridge`. Fuses plugin configured per Global Constraints.
- [ ] **Step 3:** Run `npm run dev` → window opens; DevTools console free of security warnings; `CE_DEV_DEBUG=1 npm run dev` then `curl http://127.0.0.1:9222/json/version` returns JSON.
- [ ] **Step 4:** Run `npm run check` → PASS (depcruise proves engine has no electron import).
- [ ] **Step 5:** Commit `feat(desktop): secure electron shell and engine host`.

### Task 8: Skeleton screen and sandboxed player frame

**Files:**
- Create: `apps/desktop/src/renderer/screens/Skeleton.tsx`, `src/renderer/player-frame.tsx`, `src/player-frame/{index.html,index.ts}`, Tailwind setup in renderer
- Modify: `apps/desktop/src/main/index.ts` (register `ce-player:` protocol serving the player-frame build)

**Interfaces:**
- Consumes: `window.ce` (Task 7), `mountPlayer` (Task 6), `tiny-blueprint.json`.
- Produces: `<PlayerFrame blueprint={Blueprint} />` — renders `<iframe sandbox="allow-scripts" src="ce-player://frame/index.html">` and posts `{ kind: "load"; blueprint }` after the frame posts `{ kind: "ready" }`; the frame accepts messages only from its parent and validates them with `Blueprint.parse`.

- [ ] **Step 1:** Skeleton screen: Claude status line (from `getStatus`), prompt textarea + Build button, a live event list (each `EngineEvent` as one row; `agent.thinking` deltas concatenated into a single live line per stage), Cancel button while running, the Director's questions rendered when complete, and `<PlayerFrame>` showing the tiny blueprint. Functional, not styled beyond basic Tailwind — visual design is M7.
- [ ] **Step 2:** Run `npm run dev`; type the storm prompt; observe live events and questions; player visible and arrow keys work inside the frame. Screenshot via `playwright-cli` attach to 9222.
- [ ] **Step 3:** Commit `feat(desktop): skeleton screen with live events and player frame`.

### Task 9: End-to-end test and agent guardrails

**Files:**
- Create: `apps/desktop/e2e/skeleton.spec.ts`, `apps/desktop/playwright.config.ts`
- Modify: `.claude/settings.json` (add Stop hook), `AGENTS.md` (commands, layout, rules), root `package.json` (`e2e` script)

**Interfaces:**
- Consumes: everything above; `fake-claude.mjs` (Task 4).

- [ ] **Step 1:** E2E tests (`_electron.launch`, env `CE_CLAUDE_PATH=<fake-claude>`): (a) status shows version `2.1.330`; (b) entering the storm prompt and clicking Build shows `stage.started` row, then 3 questions, within 10 s; (c) Cancel during a slow fake run shows "cancelled"; (d) with `CE_CLAUDE_PATH` pointing to a missing file the status reads "Claude Code not found" and Build is disabled; (e) player frame reports `__GAME__.ready === true` (via `frame.evaluate`).
- [ ] **Step 2:** Run `npm run e2e` → FAIL first if any wiring is missing; fix; → PASS.
- [ ] **Step 3:** Add a Claude Code `Stop` hook running `npm run check` (exit 2 on failure with the failing output). Update `AGENTS.md`: commands (`dev`, `check`, `e2e`, `ce-engine make`), package map, the dependency rules, "never use `--bare`", and "show command output or screenshots as evidence before claiming done".
- [ ] **Step 4:** Run `npm run check && npm run e2e` → PASS.
- [ ] **Step 5:** Commit `test(desktop): e2e skeleton flow; chore: agent guardrails`.

---

## Self-review notes

- Spec coverage for M0/M1: contracts §7/§8/§9.5 (Tasks 2–3), Claude adapter §9.3 (Task 4), pipeline/orchestration §9.2 skeleton (Task 5), player (Task 6), processes/security §6.2 (Tasks 7–8), quality §12 (Tasks 1, 9). Out of this plan by design: world extraction (M2), real stages beyond Director (M3), art (M5), tester/canon (M3/M6), visual design (M7) — each gets its own plan.
- Deferred tools from AGENTS.md: Biome, Vitest, Knip, dependency-cruiser, Playwright land here; Storybook 11 lands with the M7 plan; react-doctor, `typescript-lsp`, and `@playwright/cli` are added in Task 9's follow-up commit if time allows, otherwise in the M3 plan.
