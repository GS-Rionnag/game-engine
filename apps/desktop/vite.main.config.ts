import { readFileSync } from "node:fs";
import path from "node:path";
import { defineConfig, type Plugin } from "vite";

const READ_SIBLING_MD =
  /readFileSync\(\s*new URL\(\s*(["'])\.\/([\w.-]+\.md)\1\s*,\s*import\.meta\.url\s*\)\s*,\s*(["'])utf8\3\s*,?\s*\)/g;

/**
 * The engine loads its stage instructions with
 * `readFileSync(new URL("./director.md", import.meta.url), "utf8")`, which only works unbundled.
 * Vite handles that URL as an asset and, in library mode (which Forge uses for main-type builds),
 * always inlines it as a `data:` URL that readFileSync cannot open. Replace the call with the
 * file's contents at build time instead of editing packages/engine.
 */
function inlineEngineMarkdown(): Plugin {
  return {
    name: "ce:inline-engine-markdown",
    enforce: "pre",
    transform(code, id) {
      const file = id.split("?")[0] ?? id;
      if (file.includes("node_modules") || !/\.[cm]?tsx?$/.test(file)) return null;
      if (!code.includes(".md") || !code.includes("import.meta.url")) return null;
      const dir = path.dirname(file);
      let replaced = false;
      const out = code.replace(READ_SIBLING_MD, (_match, _q1, name: string) => {
        const mdPath = path.join(dir, name);
        this.addWatchFile(mdPath);
        replaced = true;
        return JSON.stringify(readFileSync(mdPath, "utf8"));
      });
      return replaced ? { code: out, map: null } : null;
    },
  };
}

// Forge's plugin-vite supplies entry, output (.vite/build/[name].cjs), externals and defines.
// One config serves both the main entry and the engine-host entry.
export default defineConfig({
  plugins: [inlineEngineMarkdown()],
});
