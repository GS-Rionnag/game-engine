// Locates LLM-proposed quotes in the source book and computes exact offsets.
// Tolerates only whitespace-run, quote/apostrophe and dash differences.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** @typedef {{ chapter: number, title?: string, start: number, end: number }} ChapterRange */
/** @typedef {{ start: number, end: number }} Span */

/**
 * Normalize text; returns the normalized string plus, per normalized char,
 * the original index it came from.
 * @param {string} text
 * @returns {{ norm: string, map: number[] }}
 */
function normalize(text) {
  let norm = "";
  /** @type {number[]} */
  const map = [];
  const push = (s, i) => {
    for (const ch of s) {
      norm += ch;
      map.push(i);
    }
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (/\s/.test(c)) {
      let j = i;
      while (j + 1 < text.length && /\s/.test(text[j + 1])) j++;
      push(" ", i);
      i = j;
    } else if (c === "‘" || c === "’") push("'", i);
    else if (c === "“" || c === "”") push('"', i);
    else if (c === "—" || c === "–") push("--", i);
    else push(c, i);
  }
  return { norm, map };
}

/**
 * @param {string} book
 * @param {ChapterRange[]} chapters
 * @param {number} chapter
 * @param {string} quote
 * @returns {Span | null}
 */
export function locate(book, chapters, chapter, quote) {
  if (typeof quote !== "string" || quote.trim() === "") return null;
  const range = chapters.find((c) => c.chapter === chapter);
  const regions = [];
  if (range) regions.push([range.start, range.end]);
  regions.push([0, book.length]);

  for (const [from, to] of regions) {
    const exact = book.slice(0, to).indexOf(quote, from);
    if (exact !== -1) return { start: exact, end: exact + quote.length };
  }
  const q = normalize(quote.trim()).norm;
  for (const [from, to] of regions) {
    const { norm, map } = normalize(book.slice(from, to));
    const hit = norm.indexOf(q);
    if (hit === -1) continue;
    const start = from + map[hit];
    const lastNorm = map[hit + q.length - 1];
    // Extend over the original character(s) that produced the last normalized char.
    let end = from + lastNorm + 1;
    const lastChar = book[end - 1];
    if (/\s/.test(lastChar)) while (/\s/.test(book[end] ?? "")) end++;
    return { start, end };
  }
  return null;
}

const KINDS = ["characters", "places", "objects", "events", "rules"];

/**
 * @param {any} extract
 * @param {string} book
 * @param {ChapterRange[]} chapters
 */
export function locateExtract(book, chapters, extract) {
  /** @type {string[]} */
  const dropped = [];
  const out = { ...extract };
  for (const kind of KINDS) {
    out[kind] = [];
    for (const ent of extract[kind] ?? []) {
      const sources = [];
      for (const s of ent.sources ?? []) {
        const span = locate(book, chapters, s.chapter, s.quote);
        if (span)
          sources.push({ chapter: s.chapter, ...span, quote: book.slice(span.start, span.end) });
        else dropped.push(`${ent.id ?? ent.name}: source (ch ${s.chapter}) "${s.quote}"`);
      }
      if (sources.length === 0) {
        dropped.push(`${ent.id ?? ent.name}: ENTITY dropped (no sources found)`);
        continue;
      }
      const next = { ...ent, sources };
      const lines = ent.speech?.sampleLines;
      if (Array.isArray(lines)) {
        const chapter = ent.sources?.[0]?.chapter;
        const kept = [];
        for (const line of lines) {
          const span = locate(book, chapters, chapter, line);
          if (span) kept.push(book.slice(span.start, span.end));
          else dropped.push(`${ent.id ?? ent.name}: sampleLine "${line}"`);
        }
        next.speech = { ...ent.speech, sampleLines: kept };
      }
      out[kind].push(next);
    }
  }
  return { located: out, dropped };
}

function main() {
  const args = process.argv.slice(2);
  const opt = (name) => {
    const i = args.indexOf(name);
    return i === -1 ? null : args.splice(i, 2)[1];
  };
  const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const bookPath = opt("--book") ?? join(root, "worlds/quillbarrow/sources/book.txt");
  const chaptersPath = opt("--chapters") ?? join(root, "worlds/quillbarrow/sources/chapters.json");
  const file = args[0];
  if (!file || !existsSync(file)) {
    console.error("usage: node locate.mjs <extract.json> [--book f] [--chapters f]");
    process.exit(1);
  }
  const book = readFileSync(bookPath, "utf8");
  const chapters = JSON.parse(readFileSync(chaptersPath, "utf8"));
  const { located, dropped } = locateExtract(
    book,
    chapters,
    JSON.parse(readFileSync(file, "utf8")),
  );
  const outFile = `${file.replace(/\.json$/, "")}.located.json`;
  writeFileSync(outFile, `${JSON.stringify(located, null, 2)}\n`);
  console.log(`wrote ${outFile}; dropped ${dropped.length} item(s)`);
  for (const d of dropped) console.log(`  - ${d}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
