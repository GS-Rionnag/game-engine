# studio-kit

The **studio kit** is what the app hands to the in-app bots that build a player's game: vetted, pinned
engine skills (and, later, QA and asset-generation skills). Bots read these files; they never search for,
fetch or install skills themselves.

## Never mix with the app toolset

This folder is the product's kit, **not** tooling for the agents that build this repo. Never copy anything
here into `.claude/skills`, `.agents/skills`, `.mcp.json` or `.codex/config.toml`, and never install
app-toolset skills (`skills-lock.json` at the repo root) into `studio-kit/`. See `AGENTS.md`.

## Contents

| Path | Source | Engine pin |
|---|---|---|
| `skills/phaser/<28 skills>` | the `package/skills/` folder of the `phaser@4.2.1` npm tarball (MIT) | Phaser 4.2.1 |
| `skills/pixijs/` | `pixijs/pixijs-skills@93784384269b1d8677fb2ae166c81d750cba4281`, the `pixijs` skill only (MIT) | pixi.js 8.23.0 |
| `skills/three/` | `docs/llms-full.txt` of `mrdoob/three.js` at tag `r187` (commit `7e89746a687bb88271253698fa108b1dd59825d0`; MIT), split into a router `SKILL.md` + 23 `references/` files | three 0.187.0 (r187) |
| `skills/three-core/<12 skills>` | `CloudAI-X/threejs-skills@0e181866f095b5f06d005133876e926515390d95`, the 12 non-React-Three-Fiber topic skills (MIT) | three 0.187.0 (written for r186) |
| `skills/ours/<31 skills>` | written for the studio (batches 1 and 2, see "Our own skills"); `source.type` is `ours` | |
| `roles.json` | which skills each bot role gets (core in the system prompt, on demand through `kit_read`) | |
| `licenses/` | upstream licence texts | |
| `skills-lock.json` | provenance, sha256 of every vendored and our own file, strip notes | |

`pixijs-3d` is held (not vendored). Upstream `phaser` master targets unreleased 4.3.0; the kit uses the
skills that shipped inside the 4.2.1 tarball.

The `three` skill is built differently: three.js ships no skill folder, only the official LLM docs file
`docs/llms-full.txt` (378,970 bytes, 8,596 lines, byte-identical to the copy on threejs.org). It holds a short
getting-started guide, a long TSL (Three.js Shading Language) reference and an index of doc-page names, and
no per-class API pages. A one-off deterministic script (kept out of the repo) cut it at section boundaries
into `references/getting-started.md`, `tsl-*.md` (one per TSL topic, each at most about 600 lines) and
`class-index.md`; the lock records each file's `source_lines` range. `SKILL.md` is authored for the kit
(router, pitfalls, preamble). The lock's `source` records both the tag object (`456a78fd…`) and the commit it
points to. Beyond the strip rules below: the import-map/CDN/"always use latest" guidance became "import from
the bundled `three` module" and the two HTML examples were reduced to module code; `three/addons/…` specifiers
became `three/examples/jsm/…`; in-document `#anchor` links were re-pointed to the split files; the
YouTube/X/GitHub links and the doc-page URLs were removed (the index keeps names only); the third-party
packages in "TSL Extensions" and the CDN-loading physics addons are marked unavailable.

The `three-core` skills fill the gap the `three` skill leaves: the official `llms-full.txt` is mostly TSL
reference with no core-class docs, so `three-core` covers the core library (scene and renderer setup,
geometry, materials, lighting, textures, loaders, animation, interaction, performance, post-processing,
shaders and the glTF asset pipeline). Each is a single `SKILL.md`, byte-faithful except for annotated edits;
`skills/three/SKILL.md` stays the router for r187 changes. The upstream text targets three.js r186 and is
**not** corrected for r187: every `SKILL.md` carries a studio preamble saying so, and the lock's
`notes.three-core` lists the r186 to r187 API flags we found. The preamble also says: no network, imports from
the bundled `three` and `three/examples/jsm/…` (upstream's `three/addons/…` was rewritten, the same files),
`data:`/`blob:` assets, `import.meta.url` defined by the build, KTX2/Basis unusable, Draco only with
template-supplied decoder files, and that the template's fixed-timestep loop owns simulation
(`setAnimationLoop` / `requestAnimationFrame` examples are render-only). `threejs-asset-pipeline` lost its
`npx @gltf-transform/cli`, Node SDK and `gltfjsx` sections (asset optimisation is done by the engine's tools)
and now documents loader wiring only; PointerLockControls is marked unavailable (the game frame is sandboxed
without `allow-pointer-lock`). The upstream `threejs-react-three-fiber` skill is held (React Three Fiber is
not a studio engine).

`README.md` itself is not covered by the lock (the lock covers only vendored skill and licence files).

## Our own skills (`skills/ours/`)

Both batches are written from scratch for this studio's real APIs: the game kit's `ce.*` facade and fixed-timestep
loop, the template layout, the contracts (`DesignMeta`, `ActionMap`, findings, reports) and the engine tools (`fs_read`,
`fs_list`, `fs_search`, `fs_write`, `fs_edit`, `fs_delete`, `build_check`, `strings_extract`, `kit_list`, `kit_read`,
`world_search`, `world_get`, and the play tools `game_act`, `game_sequence`, `game_wait`, `game_rewind`, `game_reset`,
`game_look`, `game_investigate`). **No external skill text was copied or adapted**, so no entry has `adaptedFrom` and no
new licence file is needed. The ideas (core-loop contract, game-feel tiers, softlock checks, accessibility categories) are
common practice, restated here. The ZzFX recipes were measured with the kit's own synthesiser (`zzfxSamples`) for length and
pitch direction.

Batch 1 (bundle RK1) is the code roles' kit: `sandbox-rules` (the frame CSP, refused calls by lint rule, imports, the
fixed-step loop), `tester-api` (route replay, control run, text capture, fuzz, and the hooks a game provides), `world-sdk`
(`ce.world` and canon), `build-fix` (the Builder's playbook) and one `game-template-<engine>` per engine (`phaser`, `pixi`,
`three`, `canvas`), each read against `packages/game-kit/templates` and the adapters. Batch 2 (bundle RK2) is the design,
text, art, sound, canon, playtest and persona skills.

| Role | Skills |
|---|---|
| designer | core `game-design-core`; on demand `genre-platformer`, `genre-arcade`, `genre-top-down`, `genre-puzzle`, `genre-physics`, `genre-3d-explore`, `tester-api`, `world-sdk` |
| coder | core `sandbox-rules`, `tester-api`, `game-template-{engine}`; on demand `world-sdk`, `input-camera-loop`, `game-feel-web`, `perf-budget`, `build-fix`; by engine `phaser/*`, `pixijs`, `three` + `three-core/*` |
| builder | core `sandbox-rules`, `build-fix`; on demand `game-template-{engine}`, `tester-api`, `world-sdk`; by engine as the coder |
| artist | core `art-direction`, `sandbox-rules`; on demand `game-template-{engine}`, `perf-budget`; by engine, the vendored render skills (Phaser `graphics-and-shapes`, `render-textures`, `sprites-and-images`; Pixi `pixijs`; Three `three-core/threejs-geometry`, `threejs-materials`) |
| sound | core `sound-design` (ZzFX); on demand `sandbox-rules` |
| scribe | core `in-character-lines`, `world-sdk`; on demand `dialogue-data`, `cognitive-a11y` |
| inspector | core `canon-adjudication`; on demand `world-sdk` |
| tester | core `playtest-bot`; on demand `tester-api` |
| critic | core `playtest-bot`; on demand `game-a11y-audit`, `tester-api`; by persona `persona-newcomer`, `persona-speedrunner`, `persona-art-critic`, `persona-accessibility`, `persona-lore-pedant` |

The archivist has no skills (its prompt carries its method; the plan's `world-query` skill is not written). The Director is
prompt-only: its playbook is `packages/engine/src/stages/bots/director.md`.

`byPersona` keys are the contract's persona ids (`confused-newcomer`, `speedrunner`, `grumpy-art-critic`,
`accessibility-advocate`, `lore-pedant`) plus the short names the plan uses (`newcomer`, `art-critic`, `accessibility`); a
persona with no entry (`completionist`, `chaos-gremlin`, which is the engine fuzz) gets the base critic skills.

Rules every skill of ours follows (checked by the lock test): `SKILL.md` at most 400 lines, each reference at most 600,
frontmatter `name` equal to the folder and a `description` of at most 300 characters, lines of at most 200 characters outside
code blocks (`fs_read` and `kit_read` cannot show the rest of a single line over about 20 to 23 KiB), LF line endings.

### Adding or changing one of ours

1. Edit the files under `skills/ours/<name>/` (a `SKILL.md`, optional `references/*.md`).
2. `node tools/studio-kit/lock-ours.mjs` records the new hashes, adds entries for new folders and drops entries whose folder is
   gone. It keeps `adaptedFrom`; if any external text is adapted, add `adaptedFrom` (`repo`, pinned `commit`, `license` as a
   `licenses/` file that is also in the lock, `note`) by hand and copy the licence text into `licenses/`.
3. Map the skill in `roles.json` (format: the frozen plan, `v: 1`; ids are folder paths under `skills/`; only `{engine}` and a
   trailing `/*` are tokens).
4. `npx vitest run --project tools` (part of `npm run check`) runs `tools/studio-kit/lock.test.mjs`.

## Edits to upstream files

Every edit is minimal, marked with a `<!-- studio-kit: removed … (reason) -->` comment, and listed under
`edits` in the lock (with the upstream `original_sha256`). We remove remote-doc fetching, `npx` / `npm`
scaffolding and install commands, and external tool links: studio bots have no network and no installs.
Illustrative `https://cdn.example.com`-style URLs in asset-loading examples are kept, each with a note that
assets are packed into the game build as `data:`/`blob:` URLs. A "Studio preamble (assets)" at the top of
`skills/phaser/loading-assets/SKILL.md` and `skills/pixijs/SKILL.md` says there is no network and assets are
embedded keys/aliases; examples that load by path or URL in the other skills point to it. Features that
cannot work in the studio (remote loader types, KTX2/Basis, Web Workers, Node adapters) are labelled as
unavailable, and Phaser source-path tables are marked reference-only. Phaser files were CRLF upstream and
are normalised to LF (repo `.gitattributes`); that is recorded as an edit too.
Bulk mechanical rewrites (e.g. `three/addons/` → `three/examples/jsm/`) are recorded in the lock's edit notes rather than marked inline.

## Moving the pins

Skills and engine move together. To bump an engine (for example Phaser 4.3.0): bump the engine version the
studio ships, fetch the matching skills (`npm pack phaser@<v>`, or the pixijs-skills commit that targets
the new pixi.js), read every file, strip per the rules above, replace the folder, regenerate
`skills-lock.json`, and run `npm run check`.

## Re-verify hashes

`npx vitest run --project tools` (and so `npm run check`) fails if any locked file's hash differs, if a file under `skills/` or
`licenses/` is not in the lock, if one of our skills breaks the rules above, or if `roles.json` names an id that is not a lock
entry. The same hash check by hand, from the repo root (prints nothing and exits 0 when every file matches the lock):

```sh
node -e '
const fs=require("fs"),c=require("crypto"),L=require("./studio-kit/skills-lock.json");let bad=0;
const chk=(p,e)=>{const h=c.createHash("sha256").update(fs.readFileSync("studio-kit/"+p)).digest("hex");if(h!==e.sha256){bad++;console.log("MISMATCH",p)}};
for(const[p,e]of Object.entries(L.licenses))chk(p,e);
for(const[d,s]of Object.entries(L.skills))for(const[f,e]of Object.entries(s.files))chk(d+"/"+f,e);
process.exit(bad?1:0)'
```
