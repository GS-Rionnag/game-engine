// Regenerates test/fixtures/game-kit/manifest.json after a fixture kit file changes:
//   node packages/engine/test/fixtures/make-game-kit-manifest.mjs
// The esbuild sha256 pins are the real @esbuild/<target>@0.28.2 binaries (S2 §8: the root package's binary is
// byte-identical to the shipped one). kit.test.ts fails while the committed manifest and the files disagree.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const dir = join(import.meta.dirname, "game-kit");
const at = (p) => join(dir, p);
const sha = (p) => createHash("sha256").update(readFileSync(at(p))).digest("hex");
const walk = (d) =>
  readdirSync(at(d), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(`${d}/${e.name}`) : [`${d}/${e.name}`],
  );
const hashes = (ps) => Object.fromEntries(ps.sort().map((p) => [p, sha(p)]));
const kitFile = (name, engine, specifiers, optional) => ({
  name,
  sha256: sha(name),
  bytes: statSync(at(name)).size,
  engine,
  specifiers,
  optional,
});

const manifest = {
  schema: 1,
  templateVersion: "0.1.0",
  files: [
    kitFile("phaser.js", "phaser", ["phaser"], false),
    kitFile("planck.js", "canvas", ["planck"], true),
  ],
  bridge: { sha256: sha("ce-bridge.js") },
  ce: hashes([...walk("ce"), ...walk("adapters")]),
  types: hashes([...walk("types"), ...walk("ts-lib")]),
  toolchain: {
    esbuild: "0.28.2",
    esbuildSha256: {
      "win32-x64": "c7bee37877d0aa6a046e52783fa0a2cf1a9ce5579d68bb3083bda99d4bff18ef",
      "darwin-arm64": "10b6243df618d374bb2d5c9cfbe7052e1405f6aa4e53a6164f11a91b9f2e1384",
      "darwin-x64": "7fe5c9c905fff0a05d92db98929434ab4d3b6dd92d7a7688922db74380c75df3",
      "linux-x64": "e1698a3d5c6c0798fee4fd3b5cc816651f460c63d390a7a26ea4beb0b1884100",
    },
    typescript: "6.0.3",
    lint: "ce-lint-1",
  },
};
writeFileSync(at("manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
