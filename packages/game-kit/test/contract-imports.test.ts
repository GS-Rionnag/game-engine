import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const pkg = join(import.meta.dirname, "..");

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...sources(p));
    else if (/\.tsx?$/.test(name)) out.push(p);
  }
  return out;
}

// Static `import`/`export … from "<spec>"` statements.
const FROM = /^\s*(import|export)\s+(type\s+)?([^;]*?)\bfrom\s+["']([^"']+)["']/gm;
const BARE = /^\s*import\s+["']([^"']+)["']/gm;

describe("game-kit runtime code imports only contract types", () => {
  const files = [join(pkg, "src")].flatMap(sources);

  it("finds the source files", () => {
    expect(files.length).toBeGreaterThan(0);
  });

  it.each(files)("%s", (file) => {
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(FROM)) {
      const [, , typeOnly, clause = "", spec = ""] = m;
      if (spec.startsWith(".")) continue;
      expect(spec, `${file}: only @ce/contracts may be imported`).toBe("@ce/contracts");
      const allInline = /^\{\s*(type\s+[^,}]+,?\s*)+\}$/.test(clause.trim());
      expect(
        Boolean(typeOnly) || allInline,
        `${file}: @ce/contracts must be imported with \`import type\``,
      ).toBe(true);
    }
    for (const m of text.matchAll(BARE)) {
      expect(m[1]?.startsWith("."), `${file}: no side-effect import of ${m[1]}`).toBe(true);
    }
  });
});
