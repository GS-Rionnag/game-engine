# M12 Phase N — new contracts and the Burrow-core migration (design rev. 4, FROZEN 2026-12-06)

Spec: `specs/2026-12-06-studio-any-game-design.md` (rev. 3, "S3"); Burrow spec "B" where S3 doesn't replace it.
Plan: `plans/2026-12-06-m12-studio.md` Phase N. Deletion map: `plans/2026-12-06-m12-phase-x-map.md` (decision 1: N owns
removing slots, mystery roles and schemas). Research: S1 (pins, CSP), S2 (diagnostics), S3 + **S3b addendum** (tester
API, proof), S5 (AI audio), R3. Rev. 2 adopted the first Opus review and the orchestrator's defaults; rev. 3 adopts the
second review's 13 edits; rev. 4 fixes orders that would not pass `npm run check` alone (design unchanged).

Notation: `T ≤ n` max length/items; `int[a..b]`; `?` optional; objects are `z.strictObject`; every string/array bounded.
**Everything that comes out of a game page is untrusted**: the host caps the raw size (256 KiB per call) and parses with
these schemas — never `JSON.parse` + cast.

## 1. Schemas (`@ce/contracts`)

### 1.1 `paths.ts` — project paths, folding, globs (security-critical; own order + review)
```ts
ProjectPath  = string ≤200, POSIX relative; segments /^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/, depth ≤8; no "."/".." segment,
               no segment ending in "."; no Windows device name (CON PRN AUX NUL COM1-9 LPT1-9, with or without extension);
               refine: foldKey(first segment) ∈ PROJECT_ROOTS (a root file like game.json is then the whole path)
foldKey(p)   = p.split("/").map(asciiLower).join("/")   // ASCII-only fold, segment by segment; ALL comparisons below use it
PROJECT_ROOTS = ["game.json","brief.md","design.md","lore","src","assets","sounds","dist"]
PathGlob     = ProjectPath | `${ProjectPath}/**`          // exact file or whole subtree, nothing else
globsOverlap(a,b) / globCovers(g,p)                        // on folded keys, whole segments ("src/ce" ≠ "src/cell")
ENGINE_OWNED = ["game.json","brief.md","dist/**","src/ce/**","lore/**"]
READ_ONLY_FOR_BOTS = [...ENGINE_OWNED, "assets/uploads/**","sounds/uploads/**"]   // uploads are written by "customer" only
refusePath(p, existingFolded): reason | null   // in this order:
  - a basename folding to package.json, tsconfig.json, jsconfig.json, .npmrc, .babelrc, *.config.{js,ts,json}
  - any path folding to `src/ce.*` or `src/ce` as a file (shadowing the bridge module)
  - a folded folder already present with a different spelling (`src/Game/x.ts` when `src/game/` exists), or a folded
    file key equal to an existing file with a different spelling
  - extension not allowed for its root (FILE_RULES)
FILE_RULES  = { src: [.ts .json .glsl .wgsl], assets: [.png .webp .jpg .jpeg .svg .glb .json .woff2],
                sounds: [.wav .mp3 .ogg .json], lore: [.md], "design.md": [.md] }   // never .js .html .css .wasm .ktx2 .basis
FILE_LIMITS = { textBytes: 512 KiB, binaryBytes: 8 MiB, projectBytes: 96 MiB, files: 2000,
                bundledAssetBytes: 24 MiB /* ≈32 MiB once base64'd into the bundle */, assetFilesPerOrder: 10 }
                // FILE_LIMITS replaces S2's reader caps (1 MiB per file, 16 MiB total); Phase T's readProjectSafe takes
                // these numbers (entries, depth 8, path 200 chars) instead of its own
```
Tests include `src/CE/bridge.ts` vs `src/ce/**`, `SRC/ce/x.ts`, `src/ce.ts`, `src/Ce.d.ts`, `src/game/package.json`,
`Lore/x.md`, `src/cell/x.ts` (allowed), `assets/UPLOADS/a.png`, device names, `..`, mixed-spelling folders.

### 1.2 `project.ts` — ids, files, engines, `game.json`, design metadata, build
```ts
STUDIO_ROLES = ["director","archivist","designer","coder","artist","sound","scribe","inspector","builder","tester","critic"] as const
WorldIdSlug = /^[a-z0-9][a-z0-9-]{0,63}$/   // MOVED here from ipc.ts (ipc.ts re-exports it) — avoids an ipc ↔ project cycle
GameId = /^[a-z0-9][a-z0-9_-]{0,127}$/ (lowercase only: it names a folder on case-insensitive disks)
ProjectRef = { worldId: WorldIdSlug, gameId }
RouteId = /^r-\d{1,6}$/                     // engine-assigned per recorded route
ROLE_WRITE_ROOTS: Record<(typeof STUDIO_ROLES)[number], PathGlob[]>   // defined HERE, keyed by STUDIO_ROLES (not
                  // MakerBotType: that would import orchestrator.ts and create a cycle); values in §2.1; director → []
Lineage = { parent: GameId, root: GameId, generation: int[1..999] }; Sha256 = /^[0-9a-f]{64}$/
FileAuthor = OrderId | "engine" | "customer"
FileEntry  = { hash: Sha256, bytes, version /*wb.version at commit*/, by: FileAuthor, deleted?: true }
EngineId = "phaser"|"pixi"|"three"|"canvas"; PhysicsId = "none"|"arcade"|"matter"|"planck"|"rapier2d"|"rapier3d"
ENGINE_PINS = { phaser {version "4.2.1", physics [none arcade matter], dims 2d}, pixi {"8.23.0", [none rapier2d], 2d},
                three {"0.187.0", [none rapier3d], 3d}, canvas {"template-1", [none planck], 2d} }        // S1 §3
PHYSICS_PINS = { rapier2d "0.21.0", rapier3d "0.21.0", planck "1.5.1" }
ArtSource = "code"|"ai-image"|"uploads"; SoundSource = "procedural"|"ai-audio"|"uploads"|"none"; AiAudioProvider = "elevenlabs"|"stability"
ActionId = /^[a-z][a-z0-9-]{0,31}$/; KeyCode = /^[A-Za-z0-9]{1,24}$/ (KeyboardEvent.code)
ActionBinding = { id: ActionId, label: 1..40, keys: KeyCode[] ≤4, mouse?: ("left"|"right"|"middle"|"move")[] ≤4,
                  gamepad?: /^(button[0-9]{1,2}|axis[0-3][+-])$/[] ≤4 }      // refine ≥1 binding
ActionMap = { actions: ActionBinding[1..24], pointer: boolean }                // refine unique ids, no key bound twice
CheckRef  = { module: ProjectPath (under src/, never under ENGINE_OWNED), export: /^[A-Za-z_$][\w$]{0,63}$/, summary: 1..300 }
           // the export is a PURE `(sim: DeepReadonly<Sim>) => boolean`; the bridge calls it on a frozen clone of the sim
           // store after each frame; a throw or non-boolean counts as false and files a finding
GameJson = { schema: 1, gameId, worldId, title: 1..80, pitch?: ≤400, engine, engineVersion (=== pin), physics (∈ pin),
  template: { id: EngineId, version: semver }, viewport: { width int[320..3840], height int[240..2160] },
  controls: ActionMap, testerApi: 1, winCheck: CheckRef, loseCheck?: CheckRef,
  art: { sources: ArtSource[1..3] }, sound: { sources: SoundSource[1..3] /* "none" alone */ },
  briefVersion: int ≥1, lineage?: Lineage, createdAt, updatedAt }       // engine-written only (from brief + design)
ModuleId = /^[a-z][a-z0-9-]{0,39}$/
ModuleEntry = { id, owner: "coder"|"artist"|"sound"|"scribe", paths: PathGlob[1..8], purpose: 1..300, dependsOn: ModuleId[] ≤8 }
DesignMeta = { schema: 1, coreLoop: 1..400, controls: ActionMap, winCheck: CheckRef, loseCheck?: CheckRef,
  physics: PhysicsId (chosen here, not in the brief; "∈ ENGINE_PINS[brief.engine].physics" is NOT a schema refine —
           DesignMeta has no engine field — it is checked by B4 / the `design.set` reducer against the approved brief),
  physicsConstants?: Record</^[a-z][a-zA-Z0-9]{0,31}$/, number> ≤24 (for testers, S3b rec. 3),
  modules: ModuleEntry[1..40], levels?: { id, summary: 1..200 }[] ≤30, testerNotes?: ≤600 }
  // refines: ids unique; module paths pairwise disjoint (folded); each inside ROLE_WRITE_ROOTS[owner]; NO module path
  // overlaps READ_ONLY_FOR_BOTS (so a "src/**" module is refused); dependsOn acyclic; winCheck.module covered by a coder module
DiagnosticSource = "guard"|"esbuild"|"tsc"|"reader"|"map"|"lint"                                       // S2 §6
LintRule = "no-network"|"no-cdn-url"|"no-eval"|"no-worker"|"no-unknown-asset"|"no-nondeterminism" /*Math.random,
           Date.now, performance.now, rAF time in sim*/|"no-ce-test"|"no-global-write"|"no-prototype-write"|"no-ce-internal-import"
Diagnostic = { source, severity: "error"|"warning", file?: ProjectPath, line?, col?, message: 1..500, code?: ≤24, rule?: LintRule }
BuildMode = "test"|"play"|"export"
BuildResult = { mode, key: Sha256 /*project key, §2.4*/, ok /*=== errors 0*/, diagnostics ≤200,
                counts { errors, warnings }, truncated, durationMs, dist?: { key: Sha256 /*dist key, §2.4*/, bytes } }
ExtractedString = { id: /^s-\d{1,6}$/, text: 1..500, path: ProjectPath, line: int ≥1, col: int ≥1,
                    kind: "literal"|"template-static", context?: ≤80 /*callee or property, e.g. "add.text"*/ }
StringsReport  = { key: Sha256 /*project key*/, strings: ExtractedString[] ≤5000, truncated: boolean }  // strings.extract (Phase T)
```
**Bridge isolation.** A test build is two scripts: `ce-bridge.js` (built by the engine from its own template copy, never
from the project) loads **before** `game.js`, defines `window.__CE_TEST__` non-writable/non-configurable, `Object.freeze`s
it, and exposes one single-use registration call that the project's engine-owned `src/ce/` stubs make. The lint rules
`no-ce-test`, `no-global-write`, `no-prototype-write`, `no-ce-internal-import` (only `src/ce/index.ts` is importable) keep
bot code away from it. Play/export builds ship no bridge.

### 1.3 `tester-api.ts` — `__CE_TEST__` v1 (S3 + S3b)
```ts
interface CeTestV1 { readonly version: 1
  ready(): boolean                      // assets loaded, frame 0; nothing async in the sim afterwards
  reset(seed: uint32): void             // frame 0, paused, clears investigate taint; the ENGINE picks proof seeds
  seed(): uint32
  time: { frame(): int; step(n: int[1..600]): StepResult /*sync; the only way the sim advances in test builds*/;
          pause(); resume(); scale(x: [0.1..4]) /*live play only*/ }
  input: { press(a); release(a); tap(a) /*down 1 frame*/; hold(a: ActionId[1..8], frames: int[1..240], { rePress? }): StepResult
           held(): ActionId[]; scheduled(): InputEvent[]; route(): Route; loadRoute(r: Route): void }  // only game.json actions
  state(): Snapshot; hash(): string /^[0-9a-f]{16,64}$/; hashes(): Checkpoint[]
  entities(): EntityBox[]; level(): BoundedJson; events(sinceFrame): GameEvent[]
  textLog(sinceFrame): TextEntry[]; textBounds(): TextBox[]
  win: { check(): boolean }; lose: { check(): boolean }
  render(): int                         // draws, returns the committed sim frame, also written to the marker pixel
  investigate: { teleport(id, x, y); give(item, n); setFlag(name, v) }   // taints the session until reset()
  proofEligible(): boolean }
HASH_COVERS (frozen, template-implemented): frame; every RNG state (the game's seeded RNG and each engine/physics RNG the
  template seeds); held actions; won/lost; the template-listed entities from the scene graph AND the physics world
  (pose, velocity, body state); the whole sim store. Hashed over the FULL canonical state, never over the 64 KiB
  Snapshot. Checkpoints every 60 frames, taken AFTER the frame's inputs apply; the pending input queue is EXCLUDED (S3b fix).
InputEvent = { f: int[0..1e6], a: ActionId, d: boolean }   // applied at the start of frame f
Route = { v: 1, seed: uint32, endFrame: int[0..1e6], won, events: InputEvent[] ≤20000 (sorted), checkpoints: Checkpoint[] ≤20000 }
Checkpoint = { f, h }
Snapshot = { v: 1, frame, seed, held, won, lost, hud: Record ≤32 (string≤80|number|boolean), player?: EntityBox & { grounded? },
             timers: { id ≤40, nextChangeFrame }[] ≤32 /*absolute frames, S3b rec. 3*/, sim: BoundedJson ≤64 KiB /*view only*/ }
EntityBox = { id ≤40, type ≤40, x, y, w, h, vx?, vy?, z?, d? }   // world units; 2D: px, y down
GameEvent = { f, type: /^[a-z][a-z0-9.-]{0,31}$/ (reserved: win lose death pickup jump land checkpoint level), data?: ≤2 KiB }
StepResult = { from, to, events ≤200 }
TextEntry = { f /*first SIM frame drawn*/, until /*last consecutive sim frame*/, text: 1..500, source: "canvas"|"engine"|"dom", box?: TextBox }
TextBox = { x, y, w, h, text ≤500, clipped: boolean }
TesterVerdict = "won"|"unwinnable"|"stuck"       // from the tester's game_report; a run ending with neither = stuck
ProofResult = { key /*test dist hash*/, testerOrder?: OrderId, recheckOf?: RouteId, verdict, eligible,
  route?: { id: RouteId, hash: Sha256, seed, endFrame, events: int },
  replay?: { won, endFrame, finalHash, checkpointsMatched, checkpointsTotal, mismatchAt? },
  control?: { won: boolean },   // same seed, NO inputs, same endFrame: must NOT win
  guards: { wonAtFrame0, inputEvents, foreignActions: int /*actions not in game.json*/, engineSeed: boolean },
  capturedText?: { hash: Sha256, entries: int },     // textLog(0) from the fresh replay window → canon (§2.4)
  passed }  // ⇔ verdict won ∧ eligible ∧ replay.won ∧ matched===total ∧ ¬control.won ∧ ¬wonAtFrame0 ∧ inputEvents≥1 ∧ foreignActions=0 ∧ engineSeed
FuzzResult = { key, runs, frames, crashes: { seed, frame, message ≤300 }[] ≤20, stuck: { seed, frame, reason ≤200 }[] ≤20,
               wins: { seed, frame }[] ≤20 /*random play that won ⇒ suspect win check*/, passed /* ⇔ no crashes, no stuck */ }
```
A fuzz win is a **finding** (`bug`, evidence `route`), not a gate failure: the Director gets one fix attempt; if the next
fuzz still wins, the engine raises a needs-you card asking the user to waive it ("random play can win — keep it?") or stop.
A hard fail would only loop into the budget pause (§2.5).
Spec §4.6 `screenshot()` is **host-side**: `capturePage` until the marker pixel equals `render()`'s frame (S3). Rewind =
`loadRoute(prefix)` + `step` in the same window (S3b; costs templates nothing, never taints). Play-server tools for Phase Q
(not frozen here): `game_act`, `game_sequence {steps ≤30, ≤600 frames, stops at death/win}`, `game_wait`, `game_rewind {frame}`,
`game_reset`, `game_look`, `game_report {verdict, reason, evidence}`; calls serialised per game; abort unless every MCP server is `connected`.

### 1.4 `brief.ts` — question rounds and the brief (S3 §4.2, decision 3)
```ts
FreeTopic = "game-kind"|"core-loop"|"goal"|"win-lose"|"tone"
EnumTopic = "engine"|"art-source"|"sound-source"|"controls"|"length"|"difficulty"|"player-role"|"featured"
REQUIRED_TOPICS = all FreeTopic ∪ all EnumTopic
CardContext = { codexSignedIn: boolean, aiAudioKeySet: boolean, characters: { slug, name }[] ≤60, featuredCandidates: DatasetSlug[] ≤24 }
buildEnumCard(topic, ctx): StudioQuestion    // engine-built; machine values; "ai-image" only when codexSignedIn,
                                             // "ai-audio" only when aiAudioKeySet; engine card has allowYouDecide = false
Option = { value: /^[a-z0-9][a-z0-9-]{0,63}$/ (machine), label: 1..80, explain?: ≤300 }
CARD_CAPS: Record<FreeTopic|EnumTopic|"other", { options: int, pick: int }> =      // per-topic caps, frozen
  { engine {4,1}, art-source {3,3}, sound-source {4,3}, controls {3,3}, length {3,1}, difficulty {3,1},
    player-role {61,1} /*≤60 characters + "new"*/, featured {24,16} /*= Brief.featured cap*/, free topics + other {6,3} }
StudioQuestion = { id: /^[a-z0-9][a-z0-9-]{0,39}$/, text: 1..300, topic, kind: "free"|"enum"|"picker" /*picker: player-role,
                   featured — a searchable list in the UI*/, options: Option[0..61], multi: { min, max } | null,
                   allowText, allowYouDecide, recommended?: Option.value }
                   // refine: options.length ≤ CARD_CAPS[topic].options; multi.max ≤ CARD_CAPS[topic].pick; values unique
StudioAnswer = { questionId, answer: { kind: "options", values: string[1..16] } | { kind: "text", value: 1..500 } | { kind: "you-decide" } }
               // the engine checks values ⊆ the card's options and count within the card's multi (or exactly 1)
ROUND_SIZE = { min: 1, max: 8 }   // the ONE bound used by DirectorTurn.ask, questions.asked and submitAnswers
QuestionRound = { n: int ≥1, questions: StudioQuestion[ROUND_SIZE], answers?: StudioAnswer[] }
Decided = "user"|"director"; Field<T> = { value: T, decided: Decided }
Brief = { title: 1..80, pitch: 1..300, coreLoop: Field<1..400>, goal: Field<1..300>, win: Field<1..300>, lose: Field<1..300>,
  tone: Field<1..200>, engine: Field<EngineId> /*decided always "user"*/, art: Field<ArtSource[1..3]>, sound: Field<SoundSource[1..3]>,
  controls: Field<{ schemes: ("keyboard"|"mouse"|"gamepad")[1..3], summary: 1..300 }>, length: Field<"short"|"medium"|"long">,
  difficulty: Field<"easy"|"normal"|"hard">, playerRole: Field<{ kind: "character", slug } | { kind: "new", description: 1..200 }>,
  featured: Field<DatasetSlug[] ≤16>, userNotes: (1..200)[] ≤12 }   // ≤4 KiB; no value like "tbd"/"you decide"
BriefRecord = { version, brief, status: "proposed"|"approved"|"superseded", by: "director"|"customer"|"engine", at, editedFields?: BriefField[] }
briefMatchesAnswers(brief, rounds, parent?): Mismatch[]   // pure: every enum field equals the answered values (sets);
   // decided "director" only where that topic's answer was you-decide; free-topic fields marked "user" unless you-decide
briefDiff(a, b): BriefDiff { from, to, changes: { field, before, after }[] ≤20 }; renderBriefMd(b): string
```
No `brief.changed`: a revision is a new `brief.proposed` with a diff against the approved version.

### 1.5 Providers, media, pins
`BotProviders = z.partialRecord(z.enum(STUDIO_ROLES), ProviderId)` (absent = claude; zod 4 enum-keyed `z.record` would
require every key; keyed by `STUDIO_ROLES`, not `BotType`, so it is stable across the D3 narrowing). `Settings += { bots: { providers }.default, media:
{ aiAudio?: { provider: AiAudioProvider, enabled } }.default }`; the key lives in the secrets store (`media.<provider>`), never
in settings or IPC responses. `MediaKeyRequest = { provider, key: 8..512 }` (write-only), `MediaStatus`. **Codex account
shape: decided to wait for S4 and settle in Phase P**; a role on `codex` without a Codex sign-in fails start with `account`.
`BurrowConfig.pins = { promptHashes, cliVersion, providers?: Partial<Record<BotType, ProviderId>>, cliVersions?:
Partial<Record<ProviderId, string>> }`, frozen at `build.start`. `cliVersion` **stays beside** `cliVersions` (engine-loop.ts
~L286 and resume.ts ~L60 read it) and equals `cliVersions.claude`; D1c moves those readers, D1e drops it. Memo keys include
the role's provider and CLI version.

## 2. Role model and the Burrow core

### 2.1 Roles
`BotType = z.enum(STUDIO_ROLES)` at the end (old ∪ new during the migration, §5). `planner`, `tinker`, `tuner` go.
`ROLE_WRITE_ROOTS` (in `project.ts`, keyed by `STUDIO_ROLES`; director `[]`) = archivist `[]` (engine renders `lore/`), designer `["design.md"]`,
coder `["src/**"]`, artist `["assets/**","src/assets/**"]`, sound `["sounds/**","src/audio/**"]`, scribe `["src/text/**"]`,
builder `["src/**"]`, inspector/tester/critic `[]` — always minus `READ_ONLY_FOR_BOTS`. `checkWrites(type, spec, wb)`:
every glob inside the roots, none overlapping read-only paths; coder, artist, sound and scribe orders need `module`
(writes default to its paths, must be inside them, `owner === type`); **designer, builder and archivist are exempt** — the
designer writes exactly `design.md`, the archivist writes nothing itself, and the **Builder** may write only exact paths
named in an error diagnostic of the current failing test build. `PER_TYPE_RUNNING_CAPS`: director 1, archivist 2, designer 1, coder 4, artist 2, sound 2, scribe 2,
inspector 1, builder 1, tester 3, critic 3. Reports (engine `stages/bots/role-schemas.ts`): `noop?`/`decline?` first, then
`summary ≤400`, `asks? ≤3`; Archivist `cards: LoreCard[] ≤24`; Designer `meta: DesignMeta`; Artist/Sound asset lists
(`path, kind, source, alt|loop`); Inspector `{ verdict, claims (CanonClaim & { at: {path,line} | {frame} }) ≤200, rulings ≤50 }`;
Tester `{ verdict, reason, evidence: EvidenceRef[1..6], findings ≤8 }` (the route is read engine-side); critic schemas kept.

### 2.2 Files and records replace slots
- **Atomic order writes (B §4.1).** `fs.write/edit/delete` stage into the order's own overlay (blobs written + fsynced at
  once, overlay in memory); the order's reads see its staged files. Nothing reaches the workbench until one
  `order.complete { orderId, writes: ({ path, hash, bytes } | { path, deleted: true })[] ≤200, reads: ReadEntry[] ≤2000,
  report?, noop?, costUsd, memoKey? }`.
  `ReadEntry = { kind: "file", path, version /*0 = the file was missing*/ } | { kind: "tree", glob: PathGlob, maxVersion,
  count }` — `fs.read` records a file entry (a staged own file is not recorded); `fs.list` and `fs.search` record a tree
  entry: the highest version of any entry under the glob, **tombstones included**, and the live count. Stale when a file
  entry's version moved, or a tree's highest version (now counting files created or deleted since) exceeds `maxVersion`. A failed, killed or stalled run discards its overlay (unreferenced blobs are
  collected at build end). The reducer refuses writes outside the order's leased globs or failing `refusePath`/limits.
- **Staleness = the read set.** If any `reads[i]` path's version moved by commit time, the commit is refused and the order
  re-runs on fresh files (`order.rerun`, not counted as a failure; after 3 reruns it fails and escalates). No per-write ifVersion.
  The committed read set is kept on the order as `OrderRecord.reads: ReadEntry[]` (B0's `readSet`, renamed at D1e once
  the slot `reads` went).
- **Leases at admission stay**: `PathLeases { held: { glob, order }[] }`, acquire iff no folded overlap.
- **Records:** `wb.files: Record<foldKey, FileEntry & { path }>`, `wb.questions: { rounds: QuestionRound[] }`,
  `wb.brief: { records: BriefRecord[] ≤20, approved?: int, nextVersion: int }` (past 20 the reducer drops the oldest
  `superseded` records — never the approved one or the latest proposal; the journal keeps all, versions keep counting), `wb.design?`, `wb.game?`, `wb.build?: { test?, play? }`,
  `wb.strings?: { key, extracted, capturedHash }`, `wb.canon` (kept), `wb.proof?`, `wb.fuzz?`, findings/waivers (kept),
  `failuresByWork` (key = module id, else sorted folded writes). `wb.version` counts committed content changes (UI + staleness only).
- **Actions:** `order.complete` gains `writes`/`reads`/`report` (`patch` goes at D1e); `order.rerun`; `answers` becomes a
  **union** of the legacy `{ answers: { questionId, answer }[] }` and `{ round, answers: StudioAnswer[] }` — it stays a union
  until Phase R, which also removes the legacy `submitAnswers` IPC (7 desktop main/preload files use it);
  `questions.ask { round }`; `brief.propose { brief, by }`; `brief.approve { version, edits?: Partial<Brief> }` —
  **only the host command produces it**: the journal record carries `origin: "engine"|"host"` (B0 adds the tag), and
  `reduce`'s third argument — today `{ seq, at }` at engine.ts ~L182 and ~L447 — becomes `{ seq, at, origin }` so the
  reducer refuses `brief.approve` unless `origin === "host"` (plumbing assigned to B10; until then nothing emits it);
  DirectorTurn has no approve; `design.set`, `game.write`, `build.result`, `strings.result`, `proof.result`,
  `fuzz.result`, `tester.report`, `project.import { from: ProjectRef, files, brief: BriefRecord, design?, game }` (remix:
  first action after `build.start`; blobs copied, never hard-linked — the S2 reader refuses nlink > 1; never the parent's journal).

### 2.3 Brief gate (validate, engine-enforced)
Before the first approval only Archivist orders are accepted. A **pending revision blocks new maker orders** (Archivist
excepted) until approved. `brief.propose` is refused unless every `REQUIRED_TOPIC` has an answer (in a remix the parent's
approved brief counts as answered), `briefMatchesAnswers` is empty, slugs exist, `art`/`sound` sources were available, and
the engine field was answered by the user. **Approve with edits** (explicit button): the edited fields become
`decided: "user"`; schema and slug checks run, topic coverage does not. Rounds: `AskStudio = { questions:
StudioQuestion[0..5] (free), cards: EnumTopic[0..8] }`, total within `ROUND_SIZE` (a cards-only round is valid); the engine
builds the cards from `CardContext`. **Between A1a and D3** `DirectorTurn.ask = { questions?: DirectorQuestion[1..5]
(legacy), studio?: AskStudio }`, refine exactly one; the validator accepts `studio` only when `config.studio`, legacy
only otherwise. A1a guards the one engine reader (`state.ts` ~L197 `t.ask.questions` → `t.ask?.questions ?? []`); D1e
drops the legacy branch (~L195). **At D3b** `ask = { studio: AskStudio }` (keeping the `studio` key, so B4's validate and
B7b's director need no change). The legacy `Question` and `stages.ts` stay until Phase R (`QuestionCard.tsx`,
`Director.stories.tsx` use them).

### 2.4 Gates keyed by input hashes (S3 §4.4)
`GateId = "brief"|"build"|"proof"|"fuzz"|"canon"|"inspector"|"critics"`. A record passes only when its `key` equals the
current key:
- **project key** = sha256 over sorted (folded path, hash) of `src/ assets/ sounds/ game.json` + template version +
  engine pin + the **kit manifest** (each pre-bundled kit file's hash) + the **toolchain hash** (esbuild binary sha256,
  TypeScript version, lint rules version) → build, strings;
- **dist key** = sha256 over every script the test page loads (`ce-bridge.js`, each kit file, `game.js`) + the
  `game.json` fields the proof reads (`controls`, `winCheck`, `loseCheck`, `testerApi`) → proof, fuzz, critics;
- **canon key** = `StringsReport` hash + `proof.capturedText.hash` + dataset hash → canon; inspector → the canon report hash.

Unrelated writes (design.md, lore) no longer invalidate gates. An open fuzz-win finding blocks `finish` like a verified
critic blocker until fixed or waived by the user (§1.3). Canon **requires captured text** from the proof replay: it cannot pass on extracted strings
alone. Before ordering another tester, the engine **re-checks** the last passed route on the new dist (replay + control,
same seed) → `proof.result { recheckOf }`; only a failed recheck schedules a tester. Order: brief → build → proof → fuzz →
strings/canon → Inspector → critics.

### 2.5 Budgets (decided: no cap ever fails a build)
Soft cost cap → a notice to the Director. Hard cost cap, `MAX_ORDERS` (200), `MAX_DIRECTOR_TURNS` (150) → `crew.pause
{ reason: "budget" }` plus a needs-you card (continue / raise / stop). No wall-clock limit: `wallClockMs` stays a
**required** `BurrowConfig` field through B (budgets.ts ~L162–176 and engine.ts ~L422 read it); B9 stops reading it, D1e
drops it. B0 adds `"budget"` to the `crew.pause` action and `wb.crew.paused.reason` (types.ts ~L224/~L287).

### 2.6 Module changes
| Module | Change |
|---|---|
| `types.ts`, `state.ts` | §2.2 actions and records; leases by slot-or-glob during migration |
| `slots.ts` | deleted (D1) → `paths-leases.ts` (folded globs, `checkWrites`) |
| `workbench.ts` | `MERGE_RULES`/`applyPatch` go (D1); new `files.ts` (overlay commit, read-set staleness, `projectView`) |
| `order-machine.ts` | `checkCompletion`: writes, a report or a noop; `dupGuard` by work key |
| `validate.ts` | per-role preconditions (designer: approved brief; makers: + design + module; builder: failing test build; inspector: captured text; tester: clean test build; critic: passed proof) + §2.3 |
| `gates.ts` | §2.4; `completeness`, `MIN_CLUES`, playtest, blueprint checks go |
| `checks-runner.ts` | injected `buildCheck`, `extractStrings`, `replayProof` (replay + control + capture), `fuzz`, `canon`; `afterOrder(wb, order, changed)` → build; error diagnostics bounce to the file's last writer |
| `director.ts` | studio fallback: 1 cards for open topics → 2 brief from answers (you-decide → template default, `director`; engine never) → 3 wait for approval → 4 designer → 5 one order per module without files → 6 builder on errors → 7 tester/recheck → 8 Inspector → 9 finish |
| `consult.ts` | callee slice = `ProjectView` of the files its orders wrote |
| `ledger.ts` | case section → brief/design/build/proof/canon lines; `failuresByWork`; orders show `module`/writes |
| `resume.ts` | replay dependency by path: re-run orders whose read set includes a path a re-run order wrote; pins per role/provider/CLI |
| `memo.ts` | key adds provider + CLI version; value stores the commit's `writes` (hit valid only if every blob exists) |
| `scheduler.ts`, `budgets.ts`, `cost.ts`, `mailbox.ts` | lease check; §2.5; enum; subjects = project paths / `module <id>` |
| `engine-loop.ts`, `engine.ts` | `outcome.writes/report` → `to-records.ts`; `profile` default: code-writing roles use tools + MCP |
| **Untouched** | journal, journal-codec, quota, retry, watchdog, pid-ledger, wake, resources |
| `stages/bots/` | catalogue entries for the 11 roles (prompts in Phase R); `role-schemas.ts`, `to-records.ts`; mystery schemas + `to-patch.ts` deleted (D1) |

## 3. Events and IPC
Additions: `file.written { path, by, botId?, bytes, hash, version, created }`, `file.deleted { path, by, botId?, version }`,
`file.opened { botId, path }` (ephemeral), `order.rerun { orderId, stalePaths ≤20 }`, `build.result { result }`,
`questions.asked { round, questions: StudioQuestion[ROUND_SIZE] }`, `questions.answered { round, answers }`,
`brief.proposed { record, diff? }`, `brief.approved { version, editedFields ≤20 }`, `design.updated { modules: { id, owner, paths }[] ≤40 }`,
`game.updated { game }`, `proof.result { result }`, `fuzz.result { result }`, `strings.checked { key, extracted, captured }`;
`crew.paused.reason` += `"budget"`; `asset.created` reshaped (`path, kind: image|sheet|model|font|sfx|music, source, by, hash, bytes`).
Changed during migration: `order.queued` + `writes?`, `module?`; `workbench.versioned` + `paths? ≤20`; legacy
`build.awaiting-answers.questions` becomes `Question[1..5]` to agree with `DirectorTurn.ask` (X-6 review) until D3 removes it.
Removed at D3: `playtest.result`, `test.result`, `blueprint.patched`, `build.awaiting-answers`, `order.queued.slot`,
`workbench.versioned.slot`, `usage.updated.stage` (→ `role?: BotType`) and `StageId` (`AgentRunRequest.stage` becomes the
literal `"bot"`; only `consult.ts` sets it in the engine). Desktop stops reading the slot fields and
`build.awaiting-answers` first (D2c). **Not** removed in N (deferred to Phase R): the legacy `submitAnswers` IPC shape,
the legacy `answers` action variant, `Question`/`stages.ts`.

Critics (`critics.ts`, added in A1a, legacy values removed in D3):
- `FindingCategory` adds `"feel"`, `"controls"`, `"readability"`, `"sound"`, `"bug"`, `"performance"`; keeps `"difficulty"`,
  `"lore"`, `"visuals"`, `"accessibility"`, `"other"`; D3 removes `"dialogue"`, `"clues"`, `"layout"`, `"structure"`.
- `EvidenceRef` adds `{ kind: "frame", frame }`, `{ kind: "region", shotId, frame, region: ShotRegion }`,
  `{ kind: "state-diff", fromFrame, toFrame, paths: (≤120)[1..10] }`, `{ kind: "route", routeId, toFrame? }`,
  `{ kind: "file", path: ProjectPath, line? }`, `{ kind: "text", frame, text: ≤200 }`; keeps `"shot"`, `"slug"`;
  D3 removes `"step"`, `"line"`. `PlaytestFailure`/`PlaytestResult` are removed in D3.

IPC (contract in N; wiring phase in brackets): `startBuild` + `remixOf?` → `{ buildId, gameId }` [R/F];
`answerRound { buildId, round, answers: StudioAnswer[ROUND_SIZE] }` [R]; `approveBrief { buildId, version, edits?: Partial<Brief> }`
→ `{ version }` [R] (the only path to `brief.approve`); `listProjectFiles ProjectRef` → files ≤2000 [U];
`readProjectFile ProjectRef & { path, hash?: Sha256 }` → text (≤512 KiB, hash, authors ≤500) | binary (mime, bytes, hash)
[U] — `hash` fetches that earlier version from the blob store (Peek diff, diff shimmer), refused unless the journal
recorded that hash for that path;
`listGames`/`getGame` (GameJson) [F]; `mediaSetKey`/`mediaClearKey`/`mediaStatus` [P]. Uploads use a main-process dialog [P].

## 4. Fixtures and tests
- Contracts: `game.phaser.json`, `game.three.json`, `brief.json`, `design-meta.json`, `route-v1.json`, `build-result.json`,
  `proof-result.json` (synthetic). Tests: §1.1 path table; glob overlap by segments; pins; DesignMeta refines (a `src/**`
  module refused); Brief refines; `buildEnumCard` availability and no you-decide on engine; `briefMatchesAnswers`
  (multi-select sets, you-decide); `ProofResult.passed` (control win, foreign action, frame-0 win); `FuzzResult.wins`; round bounds agree.
- Engine: `test/fixtures/studio-project/`; `test/fixtures/studio-runner.ts` (fake executor staging files through an
  in-memory overlay); new `files`, `paths-leases`, `brief-gate`, `to-records` tests; commit atomicity (kill mid-run →
  nothing applied; `kill9.test.ts` with blobs); stale rerun; host-only approve; gate keys survive a `design.md` write;
  recheck instead of a tester; budget pause. D1a/D1e delete `slots`, `to-patch` tests and `two-room-mystery.json`.
- Desktop: unknown-role fallbacks; new events in `burrow-state`; phase rail; Peek from `file.written`;
  `apps/desktop/test/fixtures/studio-events.jsonl` (scripted synthetic build) for Phase U.

## 5. Work-order split — `npm run check` green after EVERY order
Each ≤ ~5 files / ~300 lines (deletions may exceed the file count; tests count with their source). No two orders in one
wave share a file; ≤3 writers per wave. Everything new lands **beside** the mystery path, behind `config.studio`, until C4.
Line numbers (~L) are as of 5f9bf09 and only locate the change.

| # | Order | Files (main) | Deps | Model |
|---|---|---|---|---|
| N1 | paths, folding, globs | `contracts/src/paths.ts`, test, `index.ts` | — | Opus (+ own review) |
| N2 | project contracts + all export lines | `project.ts` (incl. `WorldIdSlug`, `RouteId`, `ROLE_WRITE_ROOTS` keyed by `STUDIO_ROLES`), `ipc.ts` (`WorldIdSlug` imported + re-exported from project — no cycle), test, fixtures (2 games, design, build), `index.ts` (exports `project`, `tester-api`, `brief`; the last two created as `export {}` stubs) | N1 | Opus |
| N3 | tester API, proof, fuzz | `tester-api.ts`, test, route + proof fixtures | N2 | Opus |
| N4 | brief, cards, rounds | `brief.ts`, test, brief fixture | N2 | Opus |
| A0 | desktop maps accept unknown roles | `bot-look.ts` (fallback look), `Bot.tsx`, `BotFace.tsx`, `Bot.stories.tsx` (Partial NAMES/WORK), test | — | Sonnet |
| A0b | engine maps accept unknown roles | `slots.ts` (Partial maps), `validate.ts` ("role not available yet"), `director.ts` (BOT_NAMES), `catalogue.ts` (entries optional; the executor refuses a role with none), tests | — | Sonnet |
| A1a | contracts additive: roles, orders, turn, critics | `orchestrator.ts` (BotType = old ∪ new, caps, `writes?`, `module?`, `ask { questions?, studio? }`, `brief?`), `critics.ts` (§3 additions), engine `state.ts` (~L197 guard `t.ask?.questions ?? []`), tests | A0, A0b, N4 | Opus |
| A1b | contracts additive: events + paused reason | `events.ts` (§3 additions, `"budget"`), `burrow-state.ts` (~L146), `CrewControls.tsx` (~L35), `selectors.ts` (~L385 `pauseView`), tests | N2–N4 | Opus |
| A1c | contracts additive: IPC + settings | `ipc.ts` (new channels/types, `Settings.bots`/`media` with `.default()`), `apps/desktop/src/main/settings-store.ts` (`DEFAULTS`, `parseLeniently`), tests | N2–N4 | Opus |
| B0 | types only | `burrow/types.ts`, `workbench.ts` (`emptyWorkbench` only), `helpers.test.ts`: every later type, all optional/additive — records (`files`, `questions`, `brief`, `design`, `game`, `build`, `strings`, `proof`, `fuzz`), `OrderRecord.writes/module/reads`, new actions, `BotRunOutcome.writes/report`, `key` on gate + canon records, new `GateId`s, `PathLeases`, pins `providers?`/`cliVersions?` beside the kept `cliVersion`, `config.studio`, `"budget"` in the `crew.pause` action + `wb.crew.paused`, journal `origin` tag. `wallClockMs` stays **required**. The reducer ignores the new actions until B1b/B2 (nothing emits them) | A1a, A1b, A1c | Opus |
| B1a | file store (pure) | `burrow/files.ts` (overlay, commit check, `ReadEntry` staleness, limits, folded dup guard, `projectView`), test | B0 | Opus |
| B1b | file + record wiring | `state.ts` (commit, staleness, `order.rerun`, design/game/build/strings/proof/fuzz/tester records), tests | B1a | Opus |
| B2 | brief + questions | `burrow/brief-gate.ts`, `state.ts` (`answers` union, `questions.ask`, `brief.propose`, `brief.approve` refused unless origin host, record compaction, `project.import`), tests | B1b | Opus |
| B3a | leases by slot-or-glob | `burrow/paths-leases.ts`, `state.ts` (~L247 lease check, ~L399 `order.admit` acquire), tests | B2 | Sonnet |
| B3b | lease readers | `scheduler.ts`, `order-machine.ts` (dup guard by work key), `cost.ts` (~L142), `mailbox.ts` (~L143, path subjects), tests | B3a | Sonnet |
| B4 | role preconditions + brief gate | `validate.ts` (+ `checkWrites`, module exemptions, ask legacy/studio rule, design physics ∈ `ENGINE_PINS[brief.engine]`), tests | B2, B3a | Opus |
| B5 | role reports + to-records + catalogue | `stages/bots/role-schemas.ts`, `to-records.ts` (emits B0's action types), `catalogue.json`, `catalogue.ts` (`writes` as globs, `tools`/`mcp` enums for the new roles), tests | B0 | Sonnet |
| B6 | studio gates (flagged) | `gates.ts` (input keys, recheck scheduling, fuzz-win finding), tests | B4 | Opus |
| B7a | studio checks (flagged) | `checks-runner.ts`, tests | B5, B6 | Sonnet |
| B7b | studio fallback (flagged) | `director.ts`, tests | B5, B6 | Sonnet |
| B8 | core adapters | `consult.ts`, `ledger.ts`, `resume.ts`, `memo.ts`, tests | B0, B1b | Sonnet |
| B9 | budgets pause + pins per role | `budgets.ts` (pause; stops reading `wallClockMs`), `constants.ts`, `engine.ts` (freeze providers + CLI versions at start; ~L422 stops reading `wallClockMs`), tests | B0 | Sonnet |
| B10 | wiring + studio runner + host origin | `engine-loop.ts`, `engine.ts` (reduce's 3rd arg `{ seq, at, origin }` at ~L182/~L447; host commands journal `origin: "host"`), `test/fixtures/studio-runner.ts`, `studio-project/`, engine test | B3b, B7a, B7b, B8, B9 | Sonnet |
| C1 | desktop state on the new events | `burrow-state.ts`, `selectors.ts`, `test/fixtures/studio-events.jsonl`, tests | A1b | Sonnet |
| C2 | Peek file diff | `PeekPanel.tsx`, new `peek/FileDiff.tsx` + `file-diff.ts`, `Peek.stories.tsx`, test | C1 | Sonnet |
| C3 | critics evidence + phase rail | `critics-model.ts`, `Polaroid.tsx`, `phase-model.ts` (Questions → Brief → Design → Build → Art & Sound → Check → Play-test), `Controls.stories.tsx`, tests | A1a, A1b | Sonnet |
| C4 | studio by default | `engine.ts` config default `studio: true`, engine tests move to the studio runner; e2e unchanged | B10, C1–C3 | Sonnet |
| D1a | delete mystery bot layer | `schemas.ts` mystery parts, `to-patch.ts` + test, old catalogue entries + prompts | C4 | Sonnet |
| D1b | slot branches, group 1 | `validate.ts`, `scheduler.ts`, `mailbox.ts`, `cost.ts`, `order-machine.ts` + tests | C4 | Sonnet |
| D1c | slot branches, group 2 | `consult.ts`, `ledger.ts`, `budgets.ts`, `engine-loop.ts` (~L286 → `cliVersions`), `resume.ts` (~L60 → `cliVersions`) + tests | C4 | Sonnet |
| D1d | mystery gates/checks/fallback | `gates.ts` (completeness, `MIN_CLUES`, playtest ~L27/~L93), `checks-runner.ts` (`validateCase`, playtest ~L39/~L84), `director.ts` (old playbook) + tests | C4 | Sonnet |
| D1e | slot types last | `slots.ts`, `workbench.ts` (MERGE_RULES, `applyPatch`), `types.ts` (Slot types, playtest ~L23/~L213, `wallClockMs`, `pins.cliVersion`, `config.studio`), `state.ts` (`slot.lock`, patches, test.result/playtest.result emits ~L266–292, legacy ask ~L195), `constants.ts`, `burrow/index.ts`, `two-room-mystery.json`, tests | D1a–D1d | Sonnet |
| D2a | desktop legacy looks | `bot-look.ts`, `Bot.stories.tsx`, `BotStyles.stories.tsx` + dev `catalogue.ts`, `Flights.stories.tsx`, `QuoteCard.stories.tsx` | C4 | Sonnet |
| D2b | desktop legacy reducers | `patch-diff.ts`, `PatchDiff.tsx`, `burrow-state.ts` (`blueprint.patched`, playtest), `Peek.stories.tsx`, tests | C4 | Sonnet |
| D2c | desktop slot reads + old question event | `burrow-state.ts` (~L33/67/374/435, `build.awaiting-answers` case), `selectors.ts` (~L321/347), `phase-model.ts` (~L100), `PeekPanel.tsx` (~L14), tests | D2b | Sonnet |
| D3a | narrow events/provider | `events.ts` (§3 removals), `provider.ts` (`stage: "bot"`), `consult.ts`, tests — legacy IPC answers NOT touched (Phase R) | D1e, D2a, D2c | Opus |
| D3b | narrow roles/critics | `orchestrator.ts` (BotType = STUDIO_ROLES, no Slot/slot, `ask = { studio: AskStudio }`), `critics.ts` (legacy values, Playtest*), tests — `stages.ts` kept until Phase R | D3a | Opus |

**Waves (≤3 writers, no shared files):**
- W1 N1 ∥ A0 ∥ A0b
- W2 N2
- W3 N3 ∥ N4
- W4 A1a ∥ A1b ∥ A1c
- W5 B0 ∥ C1 ∥ C3
- W6 B1a ∥ C2
- W7 B1b ∥ B5 ∥ B9
- W8 B2 ∥ B8
- W9 B3a
- W10 B3b ∥ B4
- W11 B6
- W12 B7a ∥ B7b
- W13 B10
- W14 C4
- W15 D1a ∥ D1b ∥ D2a
- W16 D1c ∥ D1d ∥ D2b
- W17 D1e ∥ D2c
- W18 D3a
- W19 D3b

Reviews: Opus on N1 alone; on N2–N4 + A1a–A1c before freezing; on B0, B1a, B1b, B2, B4, B6, B10 (atomicity, host-only
approval, gate logic). W/T/K may start after W4 in new files; Phase U on `studio-events.jsonl` after C1.

## 6. Decided defaults (orchestrator, rev. 2–4)
1. Codex accounts: wait for S4; settle in Phase P. 2. Limits: text 512 KiB, binary 8 MiB, project 96 MiB, 2000 files,
≤10 asset files per order, ≈32 MiB of assets in the bundle. 3. Case-folded paths everywhere (§1.1). 4. Globs: exact or
`dir/**`, overlap by whole segments. 5. Remix = new `gameId` + lineage via one `project.import` and copied blobs.
6. Win-check guards: §1.2 pure check, §1.3 proof (control replay, engine seed, controls-only actions); a fuzz win is a
finding the user may waive after one fix attempt.
7. Budgets pause, never fail (§2.5). 8. "Approve with edits" only by the explicit button (§2.3). 9. Lore cards: engine-rendered files.

## 7. Open questions (none block a schema)
- `studio-events.jsonl` source: hand-written in C1 (default) vs recorded from the studio runner in B10 — default hand-written, re-recorded in B10.

## 8. Review carry-forwards (from order reviews after the freeze)
- **N1 review → B1a:** the folded duplicate guard compares each write against existing files PLUS earlier writes in the
  same commit (`src/Foo.ts` + `src/foo.ts`, `src/a` + `src/a/b.ts` in one commit must be refused); `project.import`
  rejects folded duplicates (`foldedIndex` keeps the last silently).
- **N1 review → B3a/B4:** nothing protects `src/ce/**` until these land. The read-only check on a lease uses
  `globsOverlap(readOnly, lease)` (NOT `globCovers` — `globCovers("src/ce/**","src/**")` is false); the commit reducer
  also checks every written path with `READ_ONLY_FOR_BOTS.some(r => globCovers(r, path))` regardless of lease; the
  Builder's exemption from `module` is explicit and does NOT exempt it from READ_ONLY_FOR_BOTS; add an end-to-end test
  where a coder and a builder each try to write `src/CE/index.ts` and both are refused.
- **N1 review → Phase T:** S2's project reader must skip only the top-level `dist/` (not `src/dist/…`), and refuse (not
  skip) `node_modules` anywhere; Windows long paths (200-char project path under AppData) need the `\\?\` prefix or long-path
  support for writes.
- **N1 re-review → Phase T lint / build.check:** reject `declare module '…'` (ambient module declarations override the
  kit's types before resolution), `declare global`, `/// <reference …>`, `// @ts-nocheck`, `// @ts-ignore` /
  `@ts-expect-error` in project code.
- **N1 re-review → engine (B1b and later):** apply `refusePath` to every write path the engine takes — renames/moves and
  any folder it creates — and to customer uploads (uploads are exempt from bot ownership rules, not from path rules).
- **N2 review → Phase T diagnostic mapper:** `Diagnostic.file` is a `ProjectPath`, so diagnostics about paths outside the
  project (kit `.d.ts`, `node_modules`, invalid names) must drop file/line/col (keep the message, ≤ 500 chars) rather than
  fail `BuildResult`.
- **N2 review → B4:** also run `refusePath` on design module paths and `CheckRef.module` (today `CheckRef` accepts
  `src/ce.ts` / `src/x.d.ts`; writes are refused anyway, but the design should be refused up front).
- **N3 review → Phase Q proof builder:** `proofPasses` is the frozen conjunction, but the engine's builder must ALSO require
  `route` present when passed, `replay.checkpointsTotal ≥ 1`, `replay.endFrame === route.endFrame` and
  `guards.inputEvents === route.events`. Add per-call caps in the play server: `entities()` ≤ 1000, `textBounds()` ≤ 256,
  `events()`/`textLog()` ≤ 2000 (the 256 KiB raw cap already bounds them). Consumers must not `Object.assign` a
  BoundedJson value (an own `"__proto__"` key would set the target's prototype) — spread or structured clone only.
- **N4 review → A1a / Director prompt (Phase R):** `featured` requires ≥ 1 candidate and offers no "feature nobody"
  option — fine while every world has entities; the round builder must say so. The player-role card takes no text, so
  a "someone new" description comes from a follow-up free question (topic `other`); the Director prompt says so. Free
  topics can repeat within a round — "latest answer" follows question order. The edit-and-approve UI strips line
  breaks from pasted text.
- **A1a review → B2 / B4:** a free question id `card-<topic>` can collide with an engine-built card id and fail
  `QuestionRound` uniqueness — B2 refuses free ids starting `card-`; a `studio` ask during a mystery build is accepted by
  `validate.ts` without a card (the Director could wait forever) — B4 rejects it. The scribe running cap stays 3 until D3.
- **Owner direction (2026-12-06) → §1.5, B9:** every bot runs on Claude — `BotProviders` / `Settings.bots` are void (A1c
  omitted them), B0 added only `pins.cliVersions?` (no per-role `providers?`), B9 freezes CLI versions only.
- **B0 (merged) → later orders:** the order's read set lives in `OrderRecord.readSet` (`reads` already holds slots; the
  action keeps `reads`) — B1b and B8 store/read `readSet`; D1e decides whether to rename it to `reads` and updates §2.2.
  B0 also added (beyond §2): `files.engine { files ≤200, reason: template|world|brief|lore|credits }` — the only action
  that may write ENGINE_OWNED paths (B1b enforces; engine writes bump file versions like bot writes; `game.write` and
  the brief render `game.json` / `brief.md` through it — see `plans/2026-12-06-m12-phase-wt.md` A1); `wb.importedFrom?:
  ProjectRef` (B2/B4: a remix's parent brief counts as answered); `budget.raise { hardCapUsd?, maxOrders?,
  maxDirectorTurns? }` — host-origin only, each value above the current one (B9 enforces; the needs-you card's
  "raise"); `reads` on the run outcome; `key` on `gate.result` / `canon.result` (B1b stores it).
- **B0 review → B5 / B6:** B5 ties the zod role schemas to `TesterReport` / `BotReport` with a type-level check
  (`BotReport`'s `unknown` index signature admits non-JSON values); B6 stores a fuzz win as a `FindingRecord` (persona
  `"fuzz"`, category `bug`) and keeps the last PASSED route somewhere — `wb.proof` holds only the latest, so a failed
  recheck would lose it; a user waiver of a fuzz win needs a host action (Phase R).
- **C1/C3 reviews → Phase U / B2 / D3:** the phase rail isn't mounted yet and picks the studio rail from orders (a
  studio-only role or a Director questions/brief plan line); when Phase U mounts it, pass `studio` from C1's studio state
  (`config.studio` or the first `questions.asked`) so the rail is right from the first event, keeping the order guess as
  a fallback; the Director plan lines are keyed on `slot`, which D3 removes — give them a `plan` field before D3. The
  critics' corner speech bubbles overlap Polaroid captions (pre-existing, seat/slot layout) — Phase U's composition fix.
  `brief.approved` carries only edited field NAMES, so "approve with edits" shows edited text only if the engine first
  emits a user-authored `brief.proposed` (as the C1 fixture does), which flashes needs-you briefly — B2 confirms the
  event order (or emits the edited record with the approval); nothing clears a superseded proposal except a newer one.
- **Phase W+T plan (frozen rev. 2) → B1b:** enforce a `files.engine` reason → paths table (`brief` → `brief.md` +
  `game.json`; `template` → create-only outside `ENGINE_OWNED`, never over a live file; `world`/`lore`/`credits` → their
  engine-owned roots); engine writes bump versions and emit `file.written { by: "engine" }`. B1b also wires the
  `budget.raise` reducer case using B9's pure `applyRaise` (host origin only).
- **B1a review (accept with notes) → B1b (B1b may edit `files.ts` for the first item):** `stage()` doesn't apply the
  200-write cap to deletes (200 puts + 1 delete stages 201; `checkCommit` refuses only at commit) — cap at stage time;
  `checkCommit` takes no role, so the `outside-role` check (ROLE_WRITE_ROOTS) must be added in B1b; keep `files.engine`
  off paths a live order has leased; pre-parse read-set globs (worst case `staleReads` ~0.77 s at 2000 tree reads ×
  2000 files, paid again on replay). **→ B2:** `project.import` stamps versions ≥ 1 (a live file at version 0 would make a
  later delete invisible to readers). **→ Phase W:** `readFile`/`listTree` don't validate paths — the fs tools must;
  `fs_edit` reads through `readFile` so the read is recorded; check `staleReads` early so an order can stop before
  stale work. Customer uploads (`by: "customer"`) have no write path yet (Phase P).
- **B5 review (accept with notes) → B10 / B7a / Phase P / D1a:** `to-records` lets any asset with `source: "uploads"`
  through without a write — require uploads assets under `assets/uploads/**` / `sounds/uploads/**` (B10 or Phase P);
  call `toRecords` inside the executor's try so `invalid` retries (a `ToRecordsCallerError` in `settle` would leave the
  order `running`; type `RoleRun.role` as `ReportRole`); the noop branch drops `memoKey` (mystery keeps it — align);
  `design.set` can be refused after `order.complete` was accepted (design.md written, no meta) — check physics before
  commit; studio catalogue variants make `promptPins` skip the mystery archivist/scribe/artist/inspector until their
  `*-studio.md` prompts exist (memo key falls back to ""). **B7a:** an Inspector noop has no verdict — never a pass.
  **Phase P:** engine-fetched media (Codex images, AI audio, CC0 sounds) must be staged into the order's overlay or
  recorded by the engine itself — `to-records` rejects assets the run didn't write; `SoundSource` lacks `internet` (S6
  addendum). **D1a:** move the `LoreCard` import before `schemas.ts` is deleted.
- **B9 (merged, re-review: accept with notes) → B9b follow-up + B1b/B10:** continue steps journal an engine `heads-up`
  message ("Budget limit <which>: N.") that `budgetLimits` parses back — not forgeable today (engine-only, anchored) but
  brittle: **interim only**. Replace it with a dedicated engine-only record or `budget.raise` stored in `wb` (B1b wires
  `applyRaise`, host origin only); keep the message as display text. **B9b (small, queued):** step from
  `max(used, limit)` (an overshoot — limit $10, spent $16 — now re-pauses at once); `ledger.ts` ~L170 reads
  `budgetLimits` instead of the constants; a test that resumes an engine from a journal after a continue. Mystery builds
  lost the forced finish at turn 16 — they run until a stall or the turn-150 pause.
- **B1b review (accept with notes) → B9b / B2 / B3a / B8 / B10 / Phase P:** B9b also narrows `ENGINE_WRITE_PATHS` in
  `state.ts`: `world` → exactly `src/ce/world-data.ts`; `template` outside `ENGINE_OWNED` → create-only under `src/**`
  only (never `design.md`/`assets/**`), and refused when `wb.importedFrom` is set; B9b wires `applyRaise` into a `wb`
  limits field (a host raise is accepted but changes nothing until then) and replaces B9's message trick. Until B3a,
  glob leases aren't acquired at admission — the commit check uses the order's own `writes` (fine meanwhile). A commit
  both stale and with a bad path re-runs before failing (acceptable). **B10:** the live reduce (`engine.ts` ~L182)
  passes no `origin` while replay (~L447) passes the record — pass it live too. **B2:** roles with no write roots can
  complete with neither report nor noop — require one. **B8:** a stale run's `memoKey` stays on the re-run order.
  **Phase P:** until A4, credits paths are bot-writable; an artist's `assets/**` lease makes a credits engine write throw —
  the emitter waits and retries.
- **B8 review (accept; consult perf fixed in B8-fix) → B10 / B2:** `engine-loop.ts` ~L414 switches to
  `completionMemoKey`; `state.ts` must stop carrying a stale run's memoKey through `order.rerun`; the memo `inputSlice`
  must include read versions (else a replayed hit re-runs on stale reads until it escalates); resume's replay ignores
  `files.engine` writes (e.g. lore re-rendered after an archivist re-run) — B10 decides; ledger `keys` option must be
  passed (stale lines by input key).
- **W4 (blob store) → W5:** temp files are `.tmp-*` in the shard folder (gc cleans them, not a `tmp/` sweep on open);
  one store per game; run gc only when no orders are running (put-return → journal record is unprotected).
- **B2 review (reject → B2-fix: host-only studio answers + import, import refuses engine-owned paths, `untouched`
  covers all records, `roundsAtApproval` so user edits persist, no propose while a round is open) → B4 / B7b / B10:**
  B4 enforces "only Archivist orders before the first approval" and "a pending revision blocks maker orders" in the
  REDUCER too (engine-origin orders bypass validate); in a remix the Director re-asks parent art/sound sources no longer
  available and slugs missing from the current world. B7b's fallback never proposes with stale answers. B10 passes
  `origin` on live reduces and journals answers / import / approve as `host`.
- **B3a review (accept) → B3b / B4:** B3b's scheduler runs `checkWrites` + `canAcquire` BEFORE journaling
  `order.admit` (a refused/blocked admit throws and could retry forever) — export one shared resolver. B4: run
  `checkWrites` in `validate` at order creation; refuse a maker order with `writes: []` (it leases nothing); designer /
  builder orders naming a module are refused (stricter than §2.1 — align validate); a design change doesn't re-check globs
  already leased by live orders. Studio journals from before B3a won't replay `order.start` (fine: studio not wired yet).
- **T16 (merged) → T15 / Phase Q:** `no-captured-text` joined canon v2's code union (additive); `unknown-name` stays a
  warning — show warnings to the Inspector.
- **B4 review (accept; reducer gate added in B4-fix) → B6 / B7b / B10:** validate has no gate keys — the Tester accepts a
  stale `test.ok` at an old project key and the Critic/Inspector a proof from an old dist; B6 passes `keys` into validate
  (B4-fix adds the cheap critic check `proof.key === build.test.dist?.key`). B7b/B10: the Director's actions emit
  `brief.propose` before `order.create`. `designProblems` checks only physics + paths — a design older than the latest
  brief still passes (B6/B7b decide whether a re-approval invalidates the design).
- **B3b review (accept) → next state.ts order / B10:** `state.ts` ~L320 must call `dupGuard(d.wb, given.slot, given)` (else
  the studio duplicate guard never fires in the reducer); B10 fails each `Schedule.refused` order exactly once
  (`order.end failed`); dedupe the two `workKey` implementations (state.ts ~L624 vs order-machine).
- **B10 + C4 (merged; review: accept) → Phase R / Q / T:** an exception inside `afterOrder` (build/proof/recheck) fails
  the build as `engine-crashed` — T13/Q must journal a failed `build.result`/`proof.result` instead of throwing; checks
  run on the engine's single queue, so Director turns wait during a build (move heavy checks off-queue in Phase R/T14).
  Count a tester report as progress only when its verdict/failure changes (else a tester repeating one failure resets
  the stall counter forever). A chat message during an open round gets no reply until it's answered (by design; say so
  in the UI). `RoleRun.role` still typed `BotType` (trivial). Remix re-ask of unavailable parent art/sound sources /
  missing slugs: owned by Phase R's Director prompt. Until Phase Q supplies `testerProof`, studio builds can't finish.
- **D2 (merged; review: accept) → Phase U / D3:** nothing emits the Director plan lines' new `plan` field yet —
  Phase U builds the rail's Questions/Brief lines from `questions.asked` / `brief.proposed`. The chat hold during an
  open round should also cover a brief awaiting approval (the engine blocks there too) — Phase U. D3 deletes the two
  "retired event changes nothing" tests in `burrow-state.test.ts` with the events.
