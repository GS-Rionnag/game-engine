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
| `licenses/` | upstream licence texts | |
| `skills-lock.json` | provenance, sha256 of every vendored file, strip notes | |

`pixijs-3d` is held (not vendored). Upstream `phaser` master targets unreleased 4.3.0; the kit uses the
skills that shipped inside the 4.2.1 tarball.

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
