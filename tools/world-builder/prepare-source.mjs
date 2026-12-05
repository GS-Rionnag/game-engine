// Usage: node tools/world-builder/prepare-source.mjs <url> <outDir>
// Downloads a Project Gutenberg text, keeps only the book body, normalizes
// line endings, and writes book.txt plus chapters.json (offsets into book.txt).
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const [, , url, outArg] = process.argv;
if (!url || !outArg) {
  console.error("usage: prepare-source.mjs <url> <outDir>");
  process.exit(1);
}
const outDir = resolve(outArg);

const response = await fetch(url);
if (!response.ok) throw new Error(`download failed: ${response.status} ${url}`);
const raw = await response.text();

const text = raw.replace(/\r\n?/g, "\n");

const startLine = text.indexOf("\n*** START OF");
const endLine = text.indexOf("\n*** END OF");
if (startLine === -1 || endLine === -1 || endLine <= startLine) {
  throw new Error("Gutenberg START/END markers not found");
}
const startMarkerEnd = text.indexOf("\n", startLine + 1);
const body = text.slice(startMarkerEnd + 1, endLine + 1);

// Trim leading and trailing blank lines, keep one final newline.
const book = `${body.replace(/^(?:[ \t]*\n)+/, "").trimEnd()}\n`;

const ROMAN = { I: 1, V: 5, X: 10, L: 50, C: 100 };
const fromRoman = (s) => {
  let total = 0;
  for (let i = 0; i < s.length; i++) {
    const v = ROMAN[s[i]];
    const next = ROMAN[s[i + 1]] ?? 0;
    total += v < next ? -v : v;
  }
  return total;
};

// A chapter heading is "CHAPTER <roman>." alone on its line, followed by the title line.
// The table of contents puts the title on the same line, so it does not match.
const headingRe = /^CHAPTER ([IVXLC]+)\.[ \t]*\n([^\n]+)/gm;
const found = [];
for (const m of book.matchAll(headingRe)) {
  found.push({ chapter: fromRoman(m[1]), title: m[2].trim(), start: m.index });
}

if (found.length !== 12 || found.some((c, i) => c.chapter !== i + 1)) {
  throw new Error(`expected chapters 1..12, found ${found.map((c) => c.chapter).join(",")}`);
}

const chapters = found.map((c, i) => ({
  chapter: c.chapter,
  title: c.title,
  start: c.start,
  end: i + 1 < found.length ? found[i + 1].start : book.length,
}));

await mkdir(outDir, { recursive: true });
await writeFile(join(outDir, "book.txt"), book, "utf8");
await writeFile(join(outDir, "chapters.json"), `${JSON.stringify(chapters, null, 2)}\n`, "utf8");

console.log(`wrote ${join(outDir, "book.txt")} (${book.length} chars)`);
console.log(`wrote ${join(outDir, "chapters.json")} (${chapters.length} chapters)`);
