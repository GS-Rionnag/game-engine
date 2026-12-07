import { existsSync } from "node:fs";
import { posix } from "node:path";
import { defineConfig, type Plugin } from "vitest/config";

/**
 * Game-project layout for the templates and adapters (the tsconfig's `rootDirs`, for Vite): inside a game,
 * `templates/shared/**` + `templates/<engine>/**` are one `src/**` tree, `src/ce/index.ts` is the kit runtime's public
 * API (here `test/project/src/ce/index.ts`) and `adapters/<engine>.ts` is `src/ce/adapter.ts`, next to the runtime.
 * A relative import from those folders resolves under each merged root in turn.
 */
/** Vite hands importers over as `/`-separated absolute paths on every OS. */
const KIT = import.meta.dirname.replaceAll("\\", "/");
const at = (...p: string[]) => posix.join(KIT, ...p);
const TEMPLATE_ROOTS = [
  at("templates", "shared"),
  at("templates", "canvas"),
  at("test", "project"),
];
const ADAPTER_ROOTS = [at("adapters"), at("src", "runtime")];

function find(roots: readonly string[], rel: string): string | null {
  for (const r of roots) {
    for (const c of [
      `${posix.join(r, rel)}.ts`,
      posix.join(r, rel, "index.ts"),
      posix.join(r, rel),
    ]) {
      if (c.endsWith(".ts") && existsSync(c)) return c;
    }
  }
  return null;
}

function projectLayout(): Plugin {
  return {
    name: "ce-project-layout",
    enforce: "pre",
    resolveId(source, importer) {
      if (!importer || !(source.startsWith("./") || source.startsWith("../"))) return null;
      const file = (importer.split("?")[0] as string).replaceAll("\\", "/");
      for (const roots of [TEMPLATE_ROOTS, ADAPTER_ROOTS]) {
        const root = roots.find((r) => file.startsWith(`${r}/`));
        if (!root) continue;
        const rel = posix.relative(root, posix.join(posix.dirname(file), source));
        if (rel.startsWith("..")) return null;
        return find(roots, rel);
      }
      return null;
    },
  };
}

/** The Phaser/Pixi/Three adapters run against small stand-ins (test/fakes): the engines are not repo dependencies. */
const ENGINE_FAKES = [
  { find: /^phaser$/, replacement: at("test", "fakes", "phaser.ts") },
  { find: /^pixi\.js\/unsafe-eval$/, replacement: at("test", "fakes", "empty.ts") },
  { find: /^pixi\.js$/, replacement: at("test", "fakes", "pixi.ts") },
  { find: /^three$/, replacement: at("test", "fakes", "three.ts") },
];

export default defineConfig({ plugins: [projectLayout()], resolve: { alias: ENGINE_FAKES } });
