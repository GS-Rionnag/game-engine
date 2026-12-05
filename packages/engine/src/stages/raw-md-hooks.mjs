// Node module-customization hooks so unbundled runs (the tsx CLI) understand `./x.md?raw`
// imports the way Vite and Vitest do. Registered by cli.ts; the bundled app never loads this.
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const RAW = /\.md\?raw$/;

export async function resolve(specifier, context, nextResolve) {
  if (!RAW.test(specifier) || !context.parentURL) return nextResolve(specifier, context);
  return { url: new URL(specifier, context.parentURL).href, format: "module", shortCircuit: true };
}

export async function load(url, context, nextLoad) {
  if (!RAW.test(url)) return nextLoad(url, context);
  const file = fileURLToPath(url.replace(/\?raw$/, ""));
  const text = await readFile(file, "utf8");
  return {
    format: "module",
    source: `export default ${JSON.stringify(text)};`,
    shortCircuit: true,
  };
}
