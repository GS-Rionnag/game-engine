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
| `licenses/` | upstream licence texts | |
| `skills-lock.json` | provenance, sha256 of every vendored file, strip notes | |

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

From the repo root (prints nothing and exits 0 when every file matches the lock):

```sh
node -e '
const fs=require("fs"),c=require("crypto"),L=require("./studio-kit/skills-lock.json");let bad=0;
const chk=(p,e)=>{const h=c.createHash("sha256").update(fs.readFileSync("studio-kit/"+p)).digest("hex");if(h!==e.sha256){bad++;console.log("MISMATCH",p)}};
for(const[p,e]of Object.entries(L.licenses))chk(p,e);
for(const[d,s]of Object.entries(L.skills))for(const[f,e]of Object.entries(s.files))chk(d+"/"+f,e);
process.exit(bad?1:0)'
```
