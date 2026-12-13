import { createHash } from "node:crypto";
import type { DatasetEntity, DatasetWorld, ExtractedString, TextEntry } from "@ce/contracts";
import { wordsOf } from "./canon-text";
import { type CanonV2Issue, type DatasetIndex, indexDataset, nameForms, nameKey } from "./canon-v2";

/**
 * Canon over game text (Phase W+T §40): the names-in-text resolver from before X-3a
 * (`git show ee0407d^:packages/engine/src/checks/canon-v2.ts`), run over the strings `strings.extract` found
 * in the source and over the text the proof replay captured on screen. Pure and deterministic.
 *
 * Claims (slug triples) still go through `checkCanonV2`; this check only resolves names. The dataset has no
 * character state (alive, dead, where now), so a contradiction such as a dead character speaking is out of
 * reach here, as it is for canon v2.
 *
 * **Canon requires captured text (N §2.4).** That rule lives here: `captured: undefined` (the proof has no
 * capture) adds a `no-captured-text` error, so a report built from extracted strings alone always has an
 * error and `canonStringsPass` is false. An empty capture is a capture (a game may draw no text).
 */

/** Names from other stories that a model may borrow (invented examples; a world can pass its own list). */
const OUT_OF_WORLD = [
  "Gloamwyrm",
  "Moth Queen",
  "Brass Admiral",
  "Ember Witch",
  "Hollow King",
  "Tin Oracle",
  "Glass Baron",
  "Fog Duke",
  "Ash Knight",
  "Tide Wraith",
];

/** Sentence openers and other common words that are capitalised without being names. */
const COMMON = new Set(
  (
    "a an the i we you he she it they me him her us them this that these those there here now then " +
    "oh ah well why what who whom whose where when how which and but or so if as at in on of to for " +
    "from with without by not no yes do did does is are was were be been have has had will would " +
    "shall should can could may might must ask tell look come go let off my your our his their its " +
    "someone somebody nobody nothing something everyone everybody everything anyone anything perhaps " +
    "maybe indeed quite very one two three all any some many much more most never always ever once " +
    "please thank thanks hello goodbye dear only just even still yet also too each every " +
    "another other such than though although because since while until unless whether either neither " +
    "both few little big old new first last next again after before about above below between into " +
    "through over under up down out away back take give make see say said think know want need find " +
    "keep leave put bring call try turn stop wait listen remember forget believe imagine suppose " +
    "majesty court highness lordship ladyship sir madam miss mister mr mrs dr " +
    // Game UI words: buttons and HUD labels are often title case without naming anything.
    "start play press space enter click tap game level score lives life health time timer menu pause " +
    "paused resume restart retry quit continue options settings sound music volume win won lose lost " +
    "over victory defeat round stage best high jump move use open close inventory map ok cancel done " +
    "loading ready go meet talk speak visit help follow return collect gather avoid explore escape search " +
    "reach show check read pick drop choose select catch hide run walk climb swim fly fight " +
    "save solve unlock beware welcome main title complete completed quest log arrow keys key boss " +
    "credits controls tutorial load exit hint tip note goal objective warning status coins coin gold " +
    "gems ammo points hp xp mp mana energy stamina speed power combo streak"
  ).split(" "),
);

/** A capitalised word, Unicode letters included: "Wren", "Ölwen", "O'Brien", "Thorne's". */
const WORD = String.raw`(?:\p{Lu}['’])?\p{Lu}\p{Ll}+(?:['’]\p{Ll}+)?`;
/** `\b` is ASCII-only in JS, so word edges are lookarounds over Unicode letters. */
const PHRASE = new RegExp(
  String.raw`(?<![\p{L}\p{N}'’])${WORD}(?:(?:[ -]|\s(?:of|the|de|la)\s)${WORD})*(?![\p{L}\p{N}])`,
  "gu",
);
/** Longest name run resolved at once; longer capitalised runs are split, so the scan stays linear. */
const MAX_RUN = 6;

const TITLE_SMALL = new Set("a an the of in on at to for and or but with by from is as".split(" "));
/** Every word capitalised (small words aside): a title or a button label, so capitals prove little. */
const isTitleCase = (text: string) =>
  (text.match(/\p{L}[\p{L}'’]*/gu) ?? []).every(
    (w) => TITLE_SMALL.has(w.toLowerCase()) || /^\p{Lu}/u.test(w),
  );

/** An all-capitals word of two or more letters ("GLOAMWYRM", "O'BRIEN"). */
const CAPS_WORD = /(?<![\p{L}\p{N}'’])\p{Lu}[\p{Lu}'’]*\p{Lu}(?![\p{L}\p{N}])/gu;
/** "GLOAMWYRM" -> "Gloamwyrm", "O'BRIEN" -> "O'Brien", "OF" (not first) -> "of". */
const titleWord = (w: string, first: boolean) => {
  const lower = w.toLowerCase();
  if (!first && TITLE_SMALL.has(lower)) return lower;
  const m = /^(\p{L}['’])?(\p{L})(.*)$/su.exec(lower);
  if (!m) return w;
  return `${(m[1] ?? "").toUpperCase()}${(m[2] as string).toUpperCase()}${m[3]}`;
};

/**
 * Text in capitals reads as names case-insensitively: words in a run of two or more capitals, every word
 * of a text with no lower-case letter, a speaker label ("WREN: …") and a lone capital word that is a
 * dataset name are title-cased first, so "THE GLOAMWYRM" and "SALTWORT MARKET" are checked like
 * "The Gloamwyrm" and "Saltwort Market". Lone abbreviations ("Press OK", "HP") stay as they are.
 */
function uncap(idx: DatasetIndex, text: string): string {
  const caps = [...text.matchAll(CAPS_WORD)];
  if (caps.length === 0) return text;
  const noLower = !/\p{Ll}/u.test(text);
  let out = "";
  let last = 0;
  caps.forEach((m, k) => {
    const at = m.index ?? 0;
    const word = m[0];
    const prev = caps[k - 1];
    const next = caps[k + 1];
    /** The previous capital word joins this one ("SALTWORT MARKET"). */
    const joined =
      prev !== undefined && /^[ -]$/.test(text.slice((prev.index ?? 0) + prev[0].length, at));
    const joins = next !== undefined && /^[ -]$/.test(text.slice(at + word.length, next.index));
    const speaker = /^\s*$/.test(text.slice(0, at)) && /^\s*:/.test(text.slice(at + word.length));
    const known = idx.names.has(nameKey(word));
    if (!(noLower || joined || joins || speaker || known)) return;
    out += text.slice(last, at) + titleWord(word, !joined);
    last = at + word.length;
  });
  return out + text.slice(last);
}

const plain = (s: string) => s.toLowerCase().replace(/’/g, "'");
/** What issue ids and the scan cache key on: case, quotes, spacing and digits don't matter. */
const normText = (s: string) => plain(s).replace(/\d+/g, "0").replace(/\s+/g, " ").trim();

const sentenceInitial = (text: string, at: number) => {
  const before = text.slice(0, at).replace(/[\s"'“‘([]+$/, "");
  return before === "" || /[.!?…:;—–]$/.test(before);
};

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export const CANON_STRING_LIMITS = {
  errors: 200,
  warnings: 200,
  claims: 500,
  /** Distinct texts (after `normText`) scanned; the rest are counted in `skipped`. */
  texts: 20_000,
} as const;

/** Where a text was found: a source line (`strings.extract`) or the sim frame it was first drawn in. */
type StringLocation = { path: string; line: number } | { frame: number };

/** A canon v2 issue plus where its text was found; `at` is absent only on `no-captured-text`. */
type CanonStringIssue = CanonV2Issue & { at?: StringLocation };

/** A name in the text that resolves to exactly one dataset entity. */
type NameClaim = { name: string; slug: string; at: StringLocation };

/**
 * Assignable to `CanonV2Report` as is (the test pins this), so it can be stored in `wb.canon` without a
 * mapping; the extra fields ride along.
 */
type CanonStringsReport = {
  errors: CanonStringIssue[];
  warnings: CanonStringIssue[];
  /** Resolved names, once per (entity, text), first location. */
  claims: NameClaim[];
  /** Captured text was supplied (N §2.4). */
  captured: boolean;
  /** Distinct texts past `CANON_STRING_LIMITS.texts`, not scanned. */
  skipped: number;
  /** A list hit its limit and dropped entries. */
  truncated: boolean;
};

type CanonStringsInput = {
  extracted: readonly ExtractedString[];
  /** `textLog(0)` from the proof replay; `undefined` when the proof has no capture. */
  captured: readonly TextEntry[] | undefined;
  /** Names that belong to another story; defaults to the pre-X-3a list. */
  outOfWorld?: readonly string[];
};

/** Name resolution: a single entity, several candidates, or nothing. */
type Resolution = { entity: DatasetEntity } | { candidates: DatasetEntity[] } | undefined;

type Scan = {
  outOfWorld: string[];
  unknown: { name: string; candidates: DatasetEntity[] }[];
  resolved: { name: string; slug: string }[];
  /** One name run made of partial names of different characters ("Wren Vell"). */
  mixed: { name: string; slugs: string[] }[];
};

const isCommon = (w: string) => COMMON.has(w);
const nameWordsOf = (name: string) =>
  nameKey(name)
    .split(" ")
    .filter((w) => w.length > 0);

type NameEntry = DatasetIndex["nameWords"][number];
const wordMaps = new WeakMap<DatasetIndex, Map<string, NameEntry[]>>();
/** Name forms by each word they contain, built once per index, so a partial match visits few names. */
function byWord(idx: DatasetIndex): Map<string, NameEntry[]> {
  let map = wordMaps.get(idx);
  if (map) return map;
  map = new Map();
  for (const entry of idx.nameWords) {
    for (const w of new Set(entry.words)) {
      const list = map.get(w);
      if (list) list.push(entry);
      else map.set(w, [entry]);
    }
  }
  wordMaps.set(idx, map);
  return map;
}

/** A text word may hold several index words ("O'Brien" is "o brien" in the index). */
const flat = (words: readonly string[]) =>
  words.flatMap((w) => w.split(" ")).filter((w) => w.length > 0);

function exactName(idx: DatasetIndex, text: string[]): Resolution {
  const words = flat(text);
  if (words.length === 0) return undefined;
  const key = words.join(" ");
  for (const k of [key, key.replace(/es$/, ""), key.replace(/s$/, "")]) {
    const exact = idx.names.get(k);
    if (exact)
      return exact.length === 1 ? { entity: exact[0] as DatasetEntity } : { candidates: exact };
  }
  return undefined;
}

function resolveWords(idx: DatasetIndex, text: string[]): Resolution {
  const words = flat(text);
  if (words.length === 0) return undefined;
  const exact = exactName(idx, words);
  if (exact) return exact;
  if (words.every(isCommon)) return undefined; // "the Old" is not a partial name
  const any = new Map<string, DatasetEntity>();
  const tails = new Map<string, DatasetEntity>();
  for (const { entity, words: name } of byWord(idx).get(words[0] as string) ?? []) {
    for (let i = 0; i + words.length <= name.length; i++) {
      if (words.every((w, j) => name[i + j] === w)) {
        any.set(entity.slug, entity);
        if (i + words.length === name.length) tails.set(entity.slug, entity);
      }
    }
  }
  if (any.size === 1) return { entity: [...any.values()][0] as DatasetEntity };
  if (tails.size === 1) return { entity: [...tails.values()][0] as DatasetEntity };
  if (any.size > 1) return { candidates: [...any.values()] };
  return undefined;
}

/** Names in `text`: those that resolve to one entity, and those the dataset cannot pin down. */
function namesIn(idx: DatasetIndex, text: string): Omit<Scan, "outOfWorld"> {
  const unknown: Scan["unknown"] = [];
  const resolved: Scan["resolved"] = [];
  const mixed: Scan["mixed"] = [];
  // In a title or button label every word is capitalised, so an unknown run counts only next to a
  // resolved name in the same run ("Ask Ansel Vel") or when it is ambiguous; "Quest Log" is not a name.
  const title = isTitleCase(text);
  for (const m of text.matchAll(PHRASE)) {
    const at = m.index ?? 0;
    const raw = m[0].split(/[ -]|\s/).filter((w) => w.length > 0);
    const opener = sentenceInitial(text, at);
    // A speaker label ("Wren: …") is a name even though it opens the line.
    const speaker =
      /^\s*:/.test(text.slice(at + m[0].length)) && /(?:^|\n)[\s"'“‘([]*$/.test(text.slice(0, at));
    // Unverifiable: any sentence starts capitalised.
    if (opener && raw.length === 1 && !speaker) continue;
    const runUnknown: Scan["unknown"] = [];
    // Possessives end a name ("Pip's Brass Lantern" is two names) unless the whole run is a dataset name.
    const words = raw.map((w) => wordsOf(w).join(" "));
    const ends = raw.map((w) => /['’]s$/.test(w));
    const label = (from: number, to: number) =>
      raw
        .slice(from, to)
        .join(" ")
        .replace(/['’]s$/, "");
    const skippable = (i: number) =>
      isCommon(words[i] as string) || (i === 0 && opener && /(?:ed|ing|ly)$/.test(words[0] ?? ""));
    /** This run's resolved names, by word span, for the mixed-name check. */
    const spans: { from: number; to: number; entity: DatasetEntity }[] = [];
    const resolve = (from: number, to: number, entity: DatasetEntity) => {
      resolved.push({ name: label(from, to), slug: entity.slug });
      spans.push({ from, to, entity });
    };
    let pending: number[] = [];
    const flush = () => {
      while (pending.length > 0 && /^[a-z]/.test(raw[pending.at(-1) as number] as string)) {
        pending.pop();
      }
      if (pending.length === 0) return;
      const r = resolveWords(
        idx,
        pending.map((i) => words[i] as string),
      );
      const name = pending
        .map((i) => raw[i] as string)
        .join(" ")
        .replace(/['’]s$/, "");
      runUnknown.push({ name, candidates: r && "candidates" in r ? r.candidates : [] });
      pending = [];
    };
    let i = 0;
    while (i < words.length) {
      let end = i;
      while (end < words.length - 1 && !ends[end] && end - i < MAX_RUN - 1) end++;
      let matched = 0;
      // A canonical name may itself be possessive ("Warden's Lantern"): exact names may cross a possessive.
      for (let j = Math.min(words.length, i + MAX_RUN) - 1; j > end && matched === 0; j--) {
        const r = exactName(idx, words.slice(i, j + 1));
        if (!r) continue;
        flush();
        if ("candidates" in r) runUnknown.push({ name: label(i, j + 1), candidates: r.candidates });
        else resolve(i, j + 1, r.entity);
        matched = j - i + 1;
      }
      if (matched > 0) {
        i += matched;
        if (ends[i - 1]) flush();
        continue;
      }
      for (let j = end; j >= i; j--) {
        const r = resolveWords(idx, words.slice(i, j + 1));
        if (r && "entity" in r) {
          flush();
          resolve(i, j + 1, r.entity);
          matched = j - i + 1;
          break;
        }
      }
      if (matched > 0) {
        i += matched;
      } else {
        const joiner = /^[a-z]/.test(raw[i] as string); // "of", "the" inside "Duke of Mossglen"
        if (joiner && pending.length > 0) pending.push(i);
        else if (skippable(i)) flush();
        else pending.push(i);
        i++;
        if (pending.length >= MAX_RUN) flush();
      }
      if (ends[i - 1]) flush();
    }
    flush();
    for (const u of runUnknown) {
      if (!title || spans.length > 0 || u.candidates.length > 0) unknown.push(u);
    }
    const partial = (s: (typeof spans)[number]) =>
      s.entity.type === "character" &&
      !nameForms(s.entity).some((f) => nameKey(f) === words.slice(s.from, s.to).join(" "));
    spans.forEach((b, k) => {
      const a = spans[k - 1];
      if (!a || a.to !== b.from || ends[a.to - 1] || a.entity.slug === b.entity.slug) return;
      if (!partial(a) || !partial(b)) return;
      mixed.push({ name: label(a.from, b.to), slugs: [a.entity.slug, b.entity.slug].sort() });
    });
  }
  return { unknown, resolved, mixed };
}

/** Out-of-world names in `text`, then the names the dataset cannot pin down (minus those). */
function scanText(
  idx: DatasetIndex,
  outOfWorld: readonly RegExp[],
  names: readonly string[],
  original: string,
): Scan {
  const text = uncap(idx, original);
  const covered: string[] = [];
  const found: string[] = [];
  names.forEach((name, n) => {
    if (!(outOfWorld[n] as RegExp).test(text)) return;
    if (covered.some((c) => c.includes(plain(name)))) return; // part of a longer name
    const r = resolveWords(idx, nameWordsOf(name));
    // In the dataset but ambiguous: not out-of-world; the name scan reports the ambiguity.
    if (r && "candidates" in r) return;
    covered.push(plain(name));
    if (!r) found.push(name);
  });
  const { unknown, resolved, mixed } = namesIn(idx, text);
  return {
    outOfWorld: found,
    mixed,
    unknown: unknown.filter(({ name }) => {
      const p = plain(name);
      return !covered.some((c) => p.includes(c) || c.includes(p));
    }),
    resolved,
  };
}

const isIndex = (source: DatasetWorld | DatasetIndex): source is DatasetIndex =>
  "kind" in source && source.kind === "canon-v2-index";

/** Resolves the names in extracted and captured game text against the dataset. */
export function checkCanonStrings(
  source: DatasetWorld | DatasetIndex,
  input: CanonStringsInput,
): CanonStringsReport {
  const idx = isIndex(source) ? source : indexDataset(source);
  const names = [...(input.outOfWorld ?? OUT_OF_WORLD)];
  const patterns = names.map(
    (n) => new RegExp(String.raw`(?<![\p{L}\p{N}'’])${escapeRegExp(n)}(?![\p{L}\p{N}])`, "u"),
  );
  const report: CanonStringsReport = {
    errors: [],
    warnings: [],
    claims: [],
    captured: input.captured !== undefined,
    skipped: 0,
    truncated: false,
  };
  const ids = new Set<string>();
  const claimed = new Set<string>();
  const scans = new Map<string, Scan>();

  /** Issue ids hash (code, normalised name, normalised text), so rulings survive line moves. */
  const add = (issue: Omit<CanonStringIssue, "issueId">, name: string, text: string) => {
    const issueId = createHash("sha256")
      .update(`${issue.code}\n${plain(name)}\n${text}`)
      .digest("hex")
      .slice(0, 12);
    if (ids.has(issueId)) return;
    ids.add(issueId);
    const list = issue.severity === "error" ? report.errors : report.warnings;
    const limit =
      issue.severity === "error" ? CANON_STRING_LIMITS.errors : CANON_STRING_LIMITS.warnings;
    if (list.length >= limit) report.truncated = true;
    else list.push({ issueId, ...issue });
  };

  if (input.captured === undefined) {
    add(
      {
        severity: "error",
        code: "no-captured-text",
        message:
          "canon needs the text captured from the proof replay; extracted strings alone cannot pass",
        slugs: [],
        path: "proof.capturedText",
      },
      "",
      "",
    );
  }

  const check = (raw: string, at: StringLocation) => {
    const text = normText(raw);
    let scan = scans.get(text);
    if (!scan) {
      if (scans.size >= CANON_STRING_LIMITS.texts) {
        report.skipped++;
        scans.set(text, { outOfWorld: [], unknown: [], resolved: [], mixed: [] }); // counted once
        return;
      }
      scan = scanText(idx, patterns, names, raw);
      scans.set(text, scan);
    }
    const path = "frame" in at ? `frame ${at.frame}` : `${at.path}:${at.line}`;
    for (const name of scan.outOfWorld) {
      add(
        {
          severity: "error",
          code: "out-of-world",
          message: `"${name}" belongs to another story and is not in this world's dataset`,
          slugs: [],
          path,
          at,
        },
        name,
        text,
      );
    }
    for (const { name, candidates } of scan.unknown) {
      const slugs = candidates.map((e) => e.slug).sort();
      add(
        {
          severity: "warning",
          code: "unknown-name",
          message:
            slugs.length > 0
              ? `"${name}" is ambiguous: it could be ${slugs.join(", ")}; use the full name`
              : `"${name}" names nothing in the dataset (no character, place, object or event matches)`,
          slugs,
          path,
          at,
        },
        name,
        text,
      );
    }
    for (const { name, slugs } of scan.mixed) {
      add(
        {
          severity: "warning",
          code: "name-mismatch",
          message: `"${name}" mixes the names of ${slugs.join(" and ")}; use one character's name`,
          slugs,
          path,
          at,
        },
        name,
        text,
      );
    }
    for (const { name, slug } of scan.resolved) {
      const key = `${slug}\n${text}`;
      if (claimed.has(key)) continue;
      claimed.add(key);
      if (report.claims.length >= CANON_STRING_LIMITS.claims) report.truncated = true;
      else report.claims.push({ name, slug, at });
    }
  };

  for (const s of input.extracted) check(s.text, { path: s.path, line: s.line });
  for (const t of input.captured ?? []) check(t.text, { frame: t.f });
  return report;
}

/** Canon over strings passes only with captured text, every text scanned, and no error. */
export function canonStringsPass(report: CanonStringsReport): boolean {
  return report.captured && report.skipped === 0 && report.errors.length === 0;
}
