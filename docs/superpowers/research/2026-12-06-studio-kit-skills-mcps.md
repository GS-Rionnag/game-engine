# Studio kit: skills and MCP servers for in-app bots that write real game code — research (2026-12-06)

Scope: dev-time research that picks the **studio kit** (product toolset, spec §4.8) now that bots write real game code in
an engine the **user** picks (Phaser, PixiJS v8, Three.js, maybe plain Canvas). Research only. Nothing was installed or
added to `.claude/skills`, `.agents/skills`, `.mcp.json`, `.codex/config.toml` or `studio-kit/`. Repos were shallow-cloned into
a scratch folder, read as untrusted data (no scripts run), and deleted afterwards.

**Legend.** **[C]** = confirmed: I read the file, page or registry entry. **[I]** = inferred, or from secondary sources, or not
re-checked. All sources accessed **2026-12-06** unless noted. "Pin" = the commit or version I read.

Supersedes the allowlist in `2026-12-06-game-build-orchestration.md` §6.5–6.6 for the code-writing roles. §6.1–6.4
(mechanics, leaks, vetting) still apply.

---

## 0. Summary

1. **Engine vendors now publish their own agent skills, and they're the best sources for Coders.** Phaser ships 33
   official skills in `phaserjs/phaser/skills` (also inside the npm package) [C]. PixiJS ships `pixijs` + `pixijs-3d` [C].
   Three.js publishes an official `llms-full.txt` (380 KB) [C]. All are MIT. Each needs small edits: they tell agents to
   fetch docs, use CDNs or run `npx`, and our bots have no network and no shell.
2. **Game-design and game-feel material is good but written for other engines.** `gamedev-skills/awesome-gamedev-agent-skills`
   (Apache-2.0, 13.6k★, 79 skills) has the best discipline and genre skills (game-feel, level-design, camera, input,
   physics tuning, genres), but its code is Godot/Unity [C]. `majidmanzarpour/threejs-game-skills` (MIT) has the best
   *web* design-brief, game-feel and bot-playtest material [C]. Verdict for both: **adapt** into our own skills.
3. **No third-party MCP server should run inside the bots as-is.** Each candidate fails at least one rule: it phones home
   (Chrome DevTools MCP telemetry and CrUX calls, Blender MCP telemetry), needs network and keys and has a recent
   prompt-injection CVE (Context7), is a paid remote service (PixelLab, Phaser Game Agent, SFX Engine, Meshy/Tripo), runs
   arbitrary code (Blender MCP), or is a tiny, unproven Node stdio server (the Tiled/LDtk MCPs). Packaged builds can't
   spawn Node stdio servers anyway (B4 decision 1). **Write our own tools** on the loopback HTTP MCP core (M-1), and pull in
   good MIT/CC0 *libraries* in-process. The best library: **plinkfx** (MIT code + CC0 sounds, zero dependencies,
   numeric sound recipes, a WAV renderer and loudness meter) for the Sound bot.
4. **Biggest gaps (we write these):** the tester-only game API and its skill; per-engine game templates with a fixed
   module/bridge contract; a world-data SDK skill; an offline asset library (Kenney CC0) with a search tool; a
   string-extraction tool for the Inspector; a game-accessibility skill for the web; and the engine-independent build and
   CSP story (see §5 and the open questions).
5. **CSP finding the owner needs to see.** The current player-frame CSP (`default-src 'none'; script-src <player>;
   img-src blob: data:; connect-src 'none'`) breaks real engine code: PixiJS needs `pixi.js/unsafe-eval` imported or it
   throws [C]; Rapier, Draco, Basis and KTX2 decoders need `'wasm-unsafe-eval'` [I]; Pixi's asset loader uses Web Workers by
   default [C, needs `worker-src` or `preferWorkers:false`]; Phaser's loader uses XHR, which `connect-src 'none'` blocks
   even for `data:` [I]; audio and fonts need `media-src`/`font-src` [I]. Each skill must carry a "sandbox rules"
   section, and the CSP needs a deliberate revision.

---

## 1. Recommended kit per bot role

"Ours" = we write it (sources listed are references to adapt). "Vendor" = copied at a pin, with only the listed lines
stripped. "Adapt" = rewritten from the source with the licence notice kept. Tools are served by our in-process loopback
MCP (decision 1), never by a third-party server.

| Bot | Skills (plugin folder) | MCP tools (ours, loopback HTTP) |
|---|---|---|
| **Director** | none (playbook in `director.md`) | none (orders go through the engine) |
| **Archivist** | `world-query` (ours) | `world.*` lookups (exist: B4-1 Director lookups) |
| **Designer** | `game-design-core` (ours: design brief, core-loop contract, difficulty curve, encounter pacing; from S6 game-feel/genre-design and S5 level-design/game-feel); `genre-<x>` references (ours, adapted from S5 `genres/*`) | `world.*` read-only |
| **Coder (Phaser)** | **S1** `phaser4-core` + topic skills (vendor); `web-game-architecture` (ours, from S3 `web-game-foundations` + `phaser-2d-game`); `game-template-phaser` (ours); `tester-api` + `world-sdk` (ours) | `build.check` (typecheck + bundle + CSP lint), `docs.search` (optional, local only) |
| **Coder (PixiJS)** | **S2** `pixijs` (vendor); `game-template-pixi` + our helper lib docs (ours); same shared skills | same |
| **Coder (Three.js)** | **S4** Three.js reference split from `llms-full.txt` (adapt); **S7** `threejs-*` topic skills (adapt; optional, overlaps S4); `game-template-three` (ours); S3 `three-webgl-game` ideas (adapt) | same |
| **Coder (shared)** | `game-feel-web` (ours, from S5/S6), `input-camera-loop` (ours: fixed timestep, input map, collision, cameras; from S5 input/camera/physics-tuning), `perf-budget` (ours, from S5 performance + S3 webgl-debugging) | — |
| **Artist** | `art-direction` (ours, from S5 `create-game-assets` + S3 `sprite-pipeline` concepts); `web-3d-assets` (ours, from S3 `web-3d-asset-pipeline`) | `assets.search/get` (Kenney CC0 library, **L1**), `sprite.pack` (**L4** maxrects-packer), `svg.sanitize` (exists: B9-1), `gltf.inspect/optimize` (**L5**, in-process), `image.generate` only if the owner enables a provider (§6 Q3) |
| **Sound** | `sound-design` (ours, from **L2** plinkfx skill + S5 `audio-design`) | `sfx.list/show/render/measure/check` (L2 core run in-process) |
| **Scribe** | `in-character-lines` (ours), `cognitive-accessibility` (vendor, per earlier research), `dialogue-data` (ours, from S5 `dialogue-systems`) | `world.*` read-only |
| **Inspector** | `canon-adjudication` (ours) | `strings.extract` (ours: every player-visible string in the build, with file and line) |
| **Testers / Critics** | `game-playtest` (S3, adapt), `playtest-bot` (ours, from S6 `playtest-bot.md`), `tester-api` (ours), `persona-<name>` (ours), `game-a11y-audit` (ours), `contrast-master` (vendor, per earlier research) | **play server** (B8c, extended): `state`, `time.pause/step/scale`, `teleport`, `give`, `setFlag`, `win.check`, `screenshot`, `input.*`, `perf.sample`, `console` |

Every plugin folder also gets a short `sandbox-rules` reference (ours): no network, no CDN, no `npx`, which CSP
directives exist, `pixi.js/unsafe-eval`, no Workers unless allowed, assets only from the manifest.

---

## 2. Candidate skills (detailed)

### S1. Phaser 4 official agent skills — **ADOPT (vendor, light strip)**
- **What:** 33 skills (`phaser4-core` router + topics: scenes, loading-assets, sprites, text, tilemaps, physics-arcade,
  physics-matter, cameras, input, tweens, particles, audio, filters, lighting, `world3d`, migration, etc.). Each skill
  carries `metadata.phaser-version`. The repo has a test that checks every factory, loader method and event name against
  `src/` [C].
- **Role:** Coder (Phaser). `world3d` only if the owner allows Phaser 3D (§6 Q1).
- **Licence:** MIT (Richard Davey, Phaser Studio Inc.) [C].
- **Maintainer/activity:** phaserjs/phaser, 41.0k★, pushed 2026-12-05 [C].
- **Pin read:** `phaserjs/phaser@2a983e427a9d0264c513d50cbb746a4aa84cabad` (2026-12-05), `skills/` = 35 files, 7,450 lines,
  checked against **Phaser 4.3.0** [C]. npm `latest` is **4.2.1**, and its tarball ships only 28 skills, without
  `phaser4-core`, `lighting`, `masks-and-stencils`, `custom-rendering` and `world3d` [C]. **Pin the skills to the engine
  version we bundle** (§6 Q2).
- **Install:** copy `skills/<name>/` folders. Upstream installs via `npx skills add` or `node_modules/phaser/skills`; we use
  neither at run time.
- **Local/network:** pure Markdown. Strip: `phaser4-core` line 49 (jsDelivr CDN URL). Example `https://cdn.example.com` URLs
  in `loading-assets` are illustrations; keep them, but add a sandbox note [C].
- **Risk:** low. First-party, tested against source. No `allowed-tools`, `model`, hooks or `` !` `` lines [C].
  Mirrors such as skills-hub.ai ("synced daily") are an unnecessary middleman; always vendor from upstream [C].
- **Packaging:** ~0.4 MB of Markdown.
- Sources: [repo skills/README](https://github.com/phaserjs/phaser/tree/master/skills), npm `phaser` dist-tags.

### S2. PixiJS skills (`pixijs`, `pixijs-3d`) — **ADOPT `pixijs` (vendor, strip 1 line); HOLD `pixijs-3d`**
- **What:** `pixijs` is a router plus ~60 topic references for v8 (application, assets, ticker, events, text, filters,
  performance, environments/CSP) [C]. `pixijs-3d` covers `@pixi/3d` [C].
- **Role:** Coder (PixiJS). `pixijs-3d` only if the owner offers Pixi 3D as an engine.
- **Licence:** MIT (PixiJS) [C]. **Activity:** pixijs/pixijs-skills 399★, last commit 2026-11-12 [C].
  `@pixi/3d` is **0.1.0 open beta** (released 2026-11-12, "API can still change") [C].
- **Pin read:** `pixijs/pixijs-skills@93784384269b1d8677fb2ae166c81d750cba4281`, 83 files ≈ 9.0k lines [C]. pixi.js latest 8.23.0 [C].
- **Network:** `pixijs/SKILL.md:15` and `pixijs-3d/SKILL.md:11` tell the agent to **fetch unpinned docs** from
  `pixijs.download/release/...` → strip [C]. `references/create.md` shows `npm install` / create-CLI → strip or mark "not in
  the studio" [C]. Keep `environments.md` "CSP-compliant setup" (needs `import "pixi.js/unsafe-eval"`), and copy it into our
  sandbox-rules [C].
- **Risk:** low (first-party). The same fetch line exists in our *app* toolset copy (flagged earlier).
- Sources: [pixijs-skills](https://github.com/pixijs/pixijs-skills), [PixiJS 3D announcement](https://pixijs.com/blog/pixi-3d-open-beta).

### S3. OpenAI `game-studio` plugin (9 skills + 16 references) — **ADAPT**
- **What:** `game-studio` (router), `web-game-foundations`, `phaser-2d-game`, `three-webgl-game`, `react-three-fiber-game`,
  `game-ui-frontend`, `sprite-pipeline`, `web-3d-asset-pipeline`, `game-playtest`, plus references (playtest checklist,
  Phaser module split, Three.js stack, HUD layouts, WebGL debugging) [C]. Short (75–125 lines each), architecture-first:
  "simulation state outside the renderer", input action map, manifest keys, DOM HUD over canvas [C].
- **Role:** Coders (architecture), Artist (asset pipelines), Testers (`game-playtest` + checklist).
- **Licence:** `plugin.json` says MIT; **the repo has no LICENSE file** (GitHub reports none) [C]. Record the plugin.json
  claim in VETTING.md, or ask (§6 Q8).
- **Pin read:** `openai/plugins@981b02c0c44058b595f3b4180002c3ae3c806d40` (2026-11-18), plugin v0.1.2 [C]. 8.6k★.
- **Network/exec:** Markdown has doc links only. `sprite-pipeline` runs three **Python/Pillow scripts** and relies on an
  `imagegen` skill (OpenAI API) → drop the scripts [C].
- **Conflicts with our design:** the router **chooses the engine** ("default to Phaser…") and assumes Vite/npm, React and
  SpectorJS → rewrite. Bots never choose the engine, and we have no build CLI or devtools in the sandbox.
- **Verdict:** adapt into `web-game-architecture`, `art-direction`, `web-3d-assets` and the Tester `game-playtest`. Keep
  the playtest checklist almost verbatim; it fits our critics.
- Source: [openai/plugins](https://github.com/openai/plugins) `plugins/game-studio`.

### S4. Three.js official `llms.txt` / `llms-full.txt` — **ADAPT (split into a skill)**
- **What:** official LLM docs generated by `llms/build.js` (#32673): `llms.txt` 5.4 KB, `llms-full.txt` 379 KB / 8.6k lines,
  including WebGPU/TSL [C].
- **Role:** Coder (Three.js).
- **Licence:** MIT (three.js) [C]. **Activity:** 120k★, pushed 2026-12-06 [C].
- **Pin:** tag `r187` (`456a78fd22f4ce11d929fd62c8579b83be06008a`), `docs/llms-full.txt` blob `262441bae507…`, 378,970 bytes;
  the threejs.org copy I downloaded is the same size, sha256 `7e06d23c…e2e9c9` [C]. npm `three` 0.187.0 [C].
- **Conflict:** its "Instructions for LLMs" say **use CDN import maps and "always use latest version"** [C] → rewrite to
  "import from the bundled `three` module".
- **Packaging:** too big for one `Read`. Split it by class or topic into `references/*.md` with an index (one-off script at
  vendoring time).
- Sources: [llms.txt](https://github.com/mrdoob/three.js/blob/dev/llms.txt), [docs/llms-full.txt](https://github.com/mrdoob/three.js/blob/dev/docs/llms-full.txt).

### S5. `gamedev-skills/awesome-gamedev-agent-skills` — **ADAPT (concepts only, keep NOTICE)**
- **What:** 79 skills + a router across 12 engines. Useful: `disciplines/{game-feel, level-design, camera-systems,
  input-systems, physics-tuning, performance-optimization, game-ui-ux, audio-design, dialogue-systems, create-game-assets,
  procedural-gen, game-ai, save-systems}` and `genres/{platformer, puzzle, roguelike, rpg, tower-defense, card-game,
  visual-novel, fps-shooter, survival-crafting}`. Web-engine skills: `phaser-core`, `phaser-arcade-physics`,
  `pixijs-rendering`, `threejs-*` [C].
- **Quality:** concrete numbers (e.g. game-feel tiers: trauma 0.3–0.5, hit-stop 0.04–0.06 s for a normal hit), headless
  verification steps, accessibility toggles [C]. **Examples are GDScript/C#** [C], so they need a JS port.
- **Licence:** Apache-2.0 **with a NOTICE file** (carry it) [C]. **Activity:** 13.6k★, pushed 2026-12-04, "engines checked
  2026-11-11" [C].
- **Pin read:** `523eb36dee00ab9c4c1d7a5eff1406e49ea5bc10` [C].
- **Network:** doc links only in the disciplines I read. No `allowed-tools`, `model` or `` !` `` lines found repo-wide [C].
  README has sponsor/affiliate links (not in skills) [C].
- **Supply chain:** `Lfan-ke/gamedev-skills` is a near-identical copy (78 skills, same README) [C]. Use upstream only.
- **Verdict:** don't vendor engine skills (S1/S2/S4 are first-party and better). Port the discipline and genre content to
  JS/our engines as our own `game-design-core`, `genre-*`, `game-feel-web`, `input-camera-loop`, `perf-budget`.

### S6. `majidmanzarpour/threejs-game-skills` — **ADAPT (references only)**
- **What:** 10 skills: director, gameplay-systems (+ Vite scaffold), AAA graphics, VFX kit (TS), UI designer, debug
  profiler, QA/release, and **image/3D/audio generators** [C].
- **Best parts:** `threejs-gameplay-systems` "Design first" (design brief, **core-loop contract** "Player does [verb] to
  achieve [objective] while [pressure]…", encounter plan) and `references/{game-feel, genre-design,
  physics-engine-selection}.md`; `threejs-qa-release/references/playtest-bot.md` (scripted bot runs, softlock windows,
  two skill levels for fairness, `__THREE_GAME_DIAGNOSTICS__` / `__THREE_GAME_TEST_HOOKS__` contract, seeded RNG) [C].
- **Licence:** MIT [C]. **Activity:** single author, 3.4k★, pushed 2026-11-27 [C]. Pin read `8cbda8bbfeb9…` [C].
- **Risks:** the generator skills call **Tripo, Gemini and ElevenLabs APIs** with keys via Python scripts, and there's a
  `probe_asset_credentials.sh` [C] → reject those. The scaffold uses `npx playwright`, Python and Vite [C]. A same-named
  copy exists (`wisdomedeki761/threejs-game-skills`) [I: search result] → impersonation risk; use upstream only.
- **Verdict:** adapt the design and playtest material into `game-design-core`, `playtest-bot` and the tester-API design.

### S7. `CloudAI-X/threejs-skills` — **ADAPT (optional, overlaps S4)**
- 13 topic skills (fundamentals, geometry, materials, lighting, textures, animation, loaders, shaders, post-processing,
  interaction, performance, asset pipeline, R3F), 6.1k lines, "targets three.js r186", with deprecation notes [C].
  MIT, 4.9k★, last commit 2026-10-19 [C]. Pin read `0e181866f095…` [C].
- `threejs-asset-pipeline` uses `npx @gltf-transform/cli` throughout [C] → strip, replace with our `gltf.*` tool.
- **Verdict:** use it if S4's split reference proves too raw for Coders; otherwise skip. Decide by eval.

### S8. Anthropic `anthropics/skills` — **ADAPT 1, reject the rest**
- `frontend-design` (Apache-2.0): game HUD/menu taste for Critics (art) and Coders' DOM HUD → vendor a separate studio-kit copy [C].
- `canvas-design/canvas-fonts/`: ~40 **OFL** font files (incl. pixel fonts Silkscreen, PixelifySans) [C]. Useful as a
  bundled in-game font set, but take fonts from their upstream OFL sources, not via this skill.
- `algorithmic-art`: loads **p5.js and Google Fonts from CDNs** [C] → reject. `webapp-testing`: Python Playwright
  scripts [C] → reject (our play server replaces it).
- README: "for demonstration and educational purposes only" [C]. Pin read `c82f95bc9d46…` [C].

### S9. Game-accessibility skills — **WRITE OUR OWN**
- `dominicbytes/game-accessibility-skill` appears in search results [I], but **its repo returns "not found"** now [C] → reject
  (vanished upstream = supply-chain red flag). `tinh2/skills-hub-registry`, `sureserverman/coder-plugins`
  `game-accessibility-audit`, `rbergman/dark-matter-marketplace` exist on aggregators [I, not read].
- Ground ours in the **Game Accessibility Guidelines** (permissive "no restriction on use, adaptation or sharing", not CC;
  don't republish under another name [I, via Zenodo quote]) and the Xbox Accessibility Guidelines (licence not checked [I]).
- Earlier vetted picks still apply for text: `contrast-master`, `cognitive-accessibility` (Community-Access, MIT, 466★,
  pushed 2026-11-30 [C]).

### S10. Sound skill: plinkfx `skills/plinkfx/SKILL.md` — **ADAPT** (see L2)
- 122 lines. Workflow: write recipe → render → measure loudness/peaks → check (clicks, cut tail, DC, clipping) → hand the WAV to a
  human. "You cannot hear. Say so once." [C]. Its run steps use `npx plinkfx` and a stdio MCP [C] → rewrite for our tools.

---

## 3. Candidate MCP servers (detailed)

Transport constraint (B4 decision 1): packaged builds can't spawn Node stdio servers (`RunAsNode: false`). Options are (a)
run the logic **in-process** in the engine utility process behind our loopback Streamable-HTTP JSON-RPC (bearer token,
random port), or (b) a **standalone binary** that speaks HTTP. Bots run with `--strict-mcp-config`.

| # | Server | Transport | Local? | Network / telemetry | Keys | Licence | Activity | Verdict |
|---|---|---|---|---|---|---|---|---|
| M1 | Context7 (`@upstash/context7-mcp` 4.9.6; remote `https://mcp.context7.com/mcp`) | stdio or remote HTTP [C] | **No**: backend, parser and crawler are private and hosted [C] | every query goes to Upstash | API key recommended [C] | MIT client; service terms unstated [C] | 66k★ [C] | **Reject for bots** |
| M2 | Playwright MCP (`@playwright/mcp` 0.0.86) | stdio, or HTTP via `--port` [C] | yes; drives a real browser | none documented [C]; `--allowed-origins` "is not a security boundary" [C] | none | Apache-2.0 [C] | 40.6k★ [C] | **Reject in-app** (our play server); keep for dev |
| M3 | Chrome DevTools MCP (`chrome-devtools-mcp` 1.15.0) | stdio [I] | yes | **usage statistics ON by default** (`--no-usage-statistics`), **CrUX API calls** (`--no-performance-crux`), npm update checks (`CHROME_DEVTOOLS_MCP_NO_UPDATE_CHECKS`) [C] | none | Apache-2.0 [C] | 61k★ [C] | **Reject in-app**; borrow the idea (perf traces) for our play server |
| M4 | Blender MCP (`ahujasid/blender-mcp`, `uvx mcp-for-blender`) | stdio + **unauthenticated TCP socket** to a Blender add-on on :9876 [C] | needs a Blender install | **telemetry ON by default** (`DISABLE_TELEMETRY=true`); Poly Haven, Sketchfab, Hyper3D, Hunyuan3D, Meshy, Tripo, fal.ai integrations [C] | many | **GPL-3.0 from 2.4.0** (≤2.3.4 MIT) [C] | 37.5k★ [C] | **Reject** (`execute_blender_code` runs arbitrary Python; safe mode off by default [C]) |
| M5 | PixelLab MCP (`https://api.pixellab.ai/mcp`) | remote HTTP [C] | no | paid per generation [C] | PixelLab token [C] | proprietary service; you own outputs, may not use them to train AI [I] | — | **Reject v1**; possible BYO-key provider later (§6 Q3) |
| M6 | ComfyUI MCPs (joenorton, m2ai-archive, anechunaev, halbert04, …) | mostly stdio (Python/Node/Docker) [C] | yes, if the user runs ComfyUI + GPU | local only, but many are `npx`/`docker --pull always` [C] | none | mixed [I] | small, fragmented [C] | **Reject**; if local generation is wanted, write a thin in-process ComfyUI HTTP client |
| M7 | Phaser Game Agent MCP (`https://mcp.phaser.io/agent/mcp`) | remote HTTP + stdio bridge [C] | no; a cloud sandbox [C] | billed per minute + credits [C] | token [C] | proprietary | — | **Reject** (also a competing product: "a crew of bots to design, draw, score and build your game" [C]) |
| M8 | Phaser Editor v5 MCP | stdio JS shipped with the editor [C] | needs a Phaser Editor install | — | — | commercial editor [I] | — | **Reject** |
| M9 | plinkfx MCP (`plinkfx mcp`) | stdio, hand-rolled JSON-RPC, **zero dependencies** [C] | yes, fully | none in core; site links only [C] | none | MIT code + **CC0 sounds** [C] | 151★, created 2026-11-12, v0.3.0 [C] | **Adapt**: import its core in-process (L2), expose via our MCP |
| M10 | sfxer | Bun stdio [C] | yes | — | — | **no licence** [C] | 0★ [C] | **Reject** |
| M11 | SFX Brew / SFX Engine | `npx` stdio / remote HTTP [C] | partly / no | SFX Engine paid credits [C] | SFX Engine key [C] | — | — | **Reject** |
| M12 | ElevenLabs MCP | stdio [I] | no | paid API [I] | API key [I] | MIT [I] | — | **Reject v1** (BYO-key voice later, §6 Q4) |
| M13 | Tiled MCPs (shpaker, chrisgliddon, hoberobin `tiled-mcp` 0.1.0, subzerox9, PengLx) / LDtk MCP (gazure, Rust) | stdio / Docker / editor extension [C] | yes | `npx …@latest` in several READMEs [C] | none | mostly MIT [C] | 6–7★ for the two I checked [C] | **Reject**; write our own `level.validate` over Tiled JSON (Phaser loads `.tmj` natively [C, S1 tilemaps]) |
| M14 | Docs MCPs in general (Context7 alternatives) | — | — | — | — | — | — | **Not needed.** Vendored docs as skill `references/` read with `Read` give progressive disclosure, offline and pinned |

**M1 Context7 in detail.** Libraries are community-submitted ("cannot guarantee the accuracy") [C]. **ContextCrush**
(Noma Labs, 2026-03-05): a registered library's "Custom Rules" were served verbatim into agents' prompts, a working
prompt-injection path to secret theft and file deletion; tracked as **CVE-2026-75130** ("through version 2.1.2") [I:
secondary sources; I didn't read Upstash's fix notes]. For bots that write code with file tools, that's the exact threat we
vet skills against. Also our *app* toolset uses Context7 (`.mcp.json`); flag to the orchestrator that it's on a fixed
version (4.9.6 is far past 2.1.2 [C]), but the class of risk remains.

---

## 4. Libraries and asset sources the kit's tools wrap (not skills, not MCPs)

| # | Item | What / role | Licence | Pin seen | Notes / verdict |
|---|---|---|---|---|---|
| L1 | **Kenney** asset packs | 2D/3D/UI/audio game assets → Artist & Sound via `assets.search` | **CC0**, "attribution not required", don't use the Kenney logo [C] | per pack | **Adopt**: bundle a curated offline subset; record pack + date |
| L1b | Poly Haven (HDRIs, textures, models) | Three.js materials/skies | CC0 [I: secondary]; site ToS bans scraping without permission [I] | — | Adopt a hand-picked subset, downloaded manually |
| L1c | ambientCG textures | PBR textures | CC0, redistribution allowed [I: secondary quoting licence page] | — | Adopt a subset |
| L1d | Quaternius models | low-poly 3D | **unclear**: newer "Quaternius Asset License" may forbid redistribution [I] | — | **Hold** until each pack's licence is read |
| L2 | **plinkfx** 0.3.0 | 274 SFX as numeric recipes + 3.1 kB Web Audio player; in-process `render/measure/check` | MIT + CC0-1.0 [C] | `7e5f6a47…` [C] | **Adopt** (runtime player in game templates; core in engine tools). Young project (3 weeks): vendor, don't track |
| L2b | ZzFX 1.4.0 | <1 KB synth, 20 params | MIT [C], 822★ [C] | `ac5a4727…` [C] | Fallback/alternative to L2 |
| L2c | jsfxr 1.4.1 | sfxr port | Unlicense [C] | `b7b6aa27…` [C] | Not needed if L2 adopted |
| L2d | Music: ZzFXM (MIT, last push 2023-12 [C]) or Tone.js 15.1.22 (MIT [C]) | music | — | — | Owner decision (§6 Q4) |
| L3 | Rapier 0.21.0 (`@dimforge/rapier2d/3d-compat`) | physics for Three.js/Pixi | Apache-2.0 [C]; `rapier.js` repo **archived, moved to `dimforge/rapier/typescript`** [C] | — | Needs **`'wasm-unsafe-eval'`** [I]. Alternatives without WASM: planck.js 1.5.1 (MIT [C]); matter-js 0.20.0 (MIT, no release since 2024-06 [C]) |
| L4 | maxrects-packer 3.0.0 / free-tex-packer-core 0.5.0 | sprite atlas packing → `sprite.pack` | MIT [C] | — | Adopt one in-process |
| L5 | glTF Transform 4.5.1 | inspect/optimize GLB → `gltf.*` | MIT [C] | — | Adopt as a library (not `npx`) |
| L6 | inkjs 2.4.0 | dialogue runtime | MIT [C] | — | Optional if Scribe writes Ink; else our own JSON dialogue |
| L7 | OFL fonts (Silkscreen, Pixelify Sans, …) | in-game text | OFL [C, via S8] | — | Bundle a small set |
| L8 | Local 3D generation (TRELLIS, MIT, 14.5k★ [C]) / Hunyuan3D | text/image→3D | TRELLIS MIT [C]; Hunyuan3D licence has territory limits [I] | — | **Defer**: GPU-heavy; v1 builds 3D from primitives in code |

---

## 5. Gaps: what we should write ourselves

1. **Tester-only game API + `tester-api` skill** (highest priority). A versioned `window.__CE_TEST__` contract every
   template implements: `state()` (JSON snapshot), `time.pause/step(n)/scale(x)`, `seed()`, `teleport(id, x, y[, z])`,
   `give(item)`, `setFlag`, `win.check()` (rules from the Designer's spec), `entities()`, `textBounds()`,
   `screenshot()`, `inputs` (replayable). Compiled out of player builds, served only to Tester runs through the play
   server. Prior art: S6's diagnostics/test-hooks contract and our B8b2 `test-hook.ts`. Nothing public covers this for our
   sandbox.
2. **Per-engine game templates** (`game-template-phaser|pixi|three|canvas`): fixed module layout (simulation / render /
   input / ui / assets manifest), the bridge to the world SDK and tester API, fixed-timestep loop, input action map, DOM
   HUD, CSP-safe boot (`pixi.js/unsafe-eval`, no Workers, no XHR), and a bundled engine at a pinned version. Each
   template's skill tells Coders where code goes. Sources: S3 architecture, S1/S2/S4 setup sections.
3. **`world-sdk` skill + runtime**: how game code reads world data (characters, places, objects, events, rules) by slug,
   and how strings cite canon so the Inspector can check them. No external source exists.
4. **`build.check` tool**: type-check + bundle (esbuild in-process [I]) + a CSP linter that rejects `fetch`, CDN URLs, `eval`,
   Workers and unknown asset paths before any Tester sees the build.
5. **`strings.extract` tool** for the Inspector: every player-visible string with file/line and canon claims.
6. **Asset library + search** (L1 curated set with a manifest of licence, source, pack, sha256) and `assets.search/get`.
7. **`game-a11y-audit` skill** for web games: remapping, hold-to-toggle, reduce shake/flash (S5 game-feel already pairs
   these), subtitles/captions, colour-independent cues, contrast, text scale, pause anywhere, difficulty assists.
8. **`game-design-core` + `genre-*`** ported to JS and our engines (S5/S6 sources), with the core-loop contract as a
   machine-checkable field the Testers' `win.check` and critics can verify.
9. **`sound-design` + `sfx.*` tools** around L2 (render, loudness, peak, click checks; the bot can't hear).
10. **`sandbox-rules` reference**, copied into every plugin (see §0 point 5).

---

## 6. Open questions for the owner

1. **3D scope.** Offer Three.js only for 3D, or also Phaser `World3D` (4.3, no model loader or physics [C]) and/or
   `@pixi/3d` (open beta 0.1.0 [C])? Each adds a skill set and a template.
2. **Engine versions.** Phaser 4.2.1 (npm latest, 28 skills) or wait for 4.3.0 (33 skills incl. `phaser4-core`)? Three
   r187, pixi.js 8.23.0? Skills must match the bundled version.
3. **Raster/3D generation.** v1 = SVG/procedural + Kenney CC0 only (recommended), or allow a user-supplied API key
   (OpenAI/Gemini image, PixelLab, Tripo/Meshy) or a local ComfyUI? Each costs money or GPU, needs keys in OS secure
   storage, and opens a network path from the engine (not from the game).
4. **Music and voice.** Procedural music (ZzFXM/Tone.js) only, or BYO-key ElevenLabs?
5. **CSP revision.** Accept `'wasm-unsafe-eval'` (Rapier, Draco/KTX2), `worker-src blob:`, `media-src`/`font-src blob: data:`
   in the game frame? Or forbid WASM and use planck.js/no compression?
6. **Plain Canvas** as a fourth engine: worth a template? (No vendor skill exists; we'd write it.)
7. **Build pipeline.** Bots write TS modules; who bundles (esbuild in the engine utility process?) and is the engine library
   pre-bundled per template?
8. **Licence of `openai/plugins`.** Accept the plugin.json "MIT" claim without a repo LICENSE, or ask/skip and rewrite from
   scratch?
9. **Kenney bundle size.** How many MB of CC0 assets to ship in the installer vs a first-run download?

---

## 7. Rejected and why (one line each)

- **Context7 (M1)**: network + key + private backend; community-submitted docs; ContextCrush prompt-injection CVE.
- **Playwright MCP (M2) / Chrome DevTools MCP (M3)**: our play server already drives the hidden render; M3 phones home by default.
- **Blender MCP (M4)**: GPL-3.0, telemetry on by default, arbitrary Python over an unauthenticated socket, many paid APIs.
- **PixelLab (M5), Phaser Game Agent (M7), SFX Engine (M11), ElevenLabs (M12), Tripo/Meshy**: paid remote services with keys.
- **ComfyUI MCPs (M6)**: fragmented, `npx`/Docker `--pull always`, need a local GPU stack.
- **Phaser Editor MCP (M8)**: requires a commercial editor.
- **Tiled/LDtk MCPs (M13), sfxer (M10)**: tiny or unlicensed; our own validator over Tiled JSON is simpler.
- **`threejs-*-generator` skills (S6)**: Python scripts calling Tripo/Gemini/ElevenLabs with keys.
- **`algorithmic-art`, `webapp-testing` (S8)**: CDN loads; Python + shell.
- **OpenAI `sprite-pipeline` scripts (S3)**: Python/Pillow + an API image skill.
- **`dominicbytes/game-accessibility-skill` (S9)**: repo gone.
- **Mirrors/forks** (`Lfan-ke/gamedev-skills`, `wisdomedeki761/threejs-game-skills`, skills-hub.ai copies): never vendor a copy.
- **`npx skills` / skills.sh at run time**: telemetry and audit calls on by default (`DISABLE_TELEMETRY=1`/`DO_NOT_TRACK=1`) [C];
  the registry "cannot guarantee the quality or security of every skill" [C]. Dev-time vendoring only, per AGENTS.md.

---

## 8. Vetting notes for the vendoring work order

- Lines to strip, found so far: Phaser `phaser4-core:49` (CDN); PixiJS `pixijs/SKILL.md:15`, `pixijs-3d/SKILL.md:11`
  (remote docs fetch), `references/create.md` (npm/CLI); Three.js `llms-full.txt` "Use Import Maps … always use latest" sections;
  CloudAI-X `threejs-asset-pipeline` `npx @gltf-transform/cli` blocks; S3 Python script recipes and `imagegen` references.
- Carry licence files: MIT (S1, S2, S4, S6, S7, L2), Apache-2.0 **+ NOTICE** (S5), Apache-2.0 (S8 `frontend-design`), CC0 notices (L1, L2 sounds).
- None of the skills I read contain `allowed-tools`, `model`, `effort`, `hooks` or `` !` `` lines [C: grep over S1, S2, S5, S6].
  Re-grep at vendoring.
- Record per file: repo, commit SHA (pins above), sha256, and the engine version the skill was checked against.

## 9. Sources (all accessed 2026-12-06)

- Phaser skills: https://github.com/phaserjs/phaser/tree/master/skills · npm `phaser` (dist-tags, 4.2.1 tarball) ·
  Phaser AE agents: https://phaser.io/cli/agents · Phaser Editor MCP: https://docs.phaser.io/phaser-editor/ai/mcp-server ·
  Game Agent MCP: https://phaser.io/agent/mcp/manual
- PixiJS: https://github.com/pixijs/pixijs-skills · https://pixijs.com/blog/pixi-3d-open-beta · https://github.com/pixijs/3d
- Three.js: https://github.com/mrdoob/three.js/blob/dev/llms.txt · https://threejs.org/docs/llms-full.txt
- OpenAI game-studio: https://github.com/openai/plugins (plugins/game-studio)
- https://github.com/gamedev-skills/awesome-gamedev-agent-skills · https://github.com/majidmanzarpour/threejs-game-skills ·
  https://github.com/CloudAI-X/threejs-skills · https://github.com/anthropics/skills
- Context7: https://github.com/upstash/context7 · ContextCrush: https://www.pointguardai.com/ai-security-incidents/contextcrush-flaw-turns-ai-documentation-into-malicious-instructions ·
  CVE entry: https://www.sentinelone.com/vulnerability-database/cve-2026-75130/
- https://github.com/microsoft/playwright-mcp · https://github.com/ChromeDevTools/chrome-devtools-mcp · https://github.com/ahujasid/blender-mcp
- PixelLab: https://www.pixellab.ai/pixellab-api · ComfyUI MCP list (search results; e.g. https://github.com/joenorton/comfyui-mcp-server)
- Audio: https://github.com/maximilianfeix/plinkfx · https://github.com/KilledByAPixel/ZzFX · https://github.com/chr15m/jsfxr ·
  https://github.com/LordDeatHunter/sfxer · https://sfxengine.com/mcp
- Tilemaps: https://github.com/shpaker/tiled-mcp · https://github.com/chrisgliddon/tiled-mcp · https://github.com/gazure/ldtk-mcp
- Assets: https://kenney.nl/support · Poly Haven / ambientCG / Quaternius licence summaries (secondary: https://assethoard.com/blog/where-to-find-free-game-assets-2026)
- Accessibility: Game Accessibility Guidelines reuse terms (quoted in https://zenodo.org/records/24013882)
- skills CLI telemetry: https://github.com/vercel-labs/skills (src/telemetry.ts)
- Rapier move: https://github.com/dimforge/rapier.js (archived notice) · npm registry metadata for all listed packages
