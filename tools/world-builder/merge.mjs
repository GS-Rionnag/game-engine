// Deterministic merge of per-chapter *.located.json extracts into one draft world pack.
// Usage: node tools/world-builder/merge.mjs <extractDir> <outDir>
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const KINDS = ["characters", "places", "objects", "events", "rules"];
const TEXT_CAP = 400;

const uniq = (arr) => [...new Set(arr)];
const union = (...lists) => uniq(lists.flatMap((l) => l ?? []));
const unionBy = (keyFn, ...lists) => {
  const seen = new Map();
  for (const item of lists.flatMap((l) => l ?? [])) {
    const k = keyFn(item);
    if (!seen.has(k)) seen.set(k, item);
  }
  return [...seen.values()];
};
const norm = (s) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

function mergeSources(...lists) {
  return unionBy((s) => `${s.start}:${s.end}`, ...lists).sort(
    (a, b) => a.start - b.start || a.end - b.end,
  );
}

// Keep the longest non-empty text; append other texts' distinct sentences while staying under the cap.
function mergeText(...texts) {
  const nonEmpty = texts.filter((t) => typeof t === "string" && t.trim() !== "");
  if (nonEmpty.length === 0) return "";
  let base = nonEmpty.reduce((best, t) => (t.length > best.length ? t : best));
  for (const t of nonEmpty) {
    if (t === base) continue;
    for (const sentence of t.match(/[^.!?]+[.!?]*/g) ?? []) {
      const s = sentence.trim();
      if (!s || norm(base).includes(norm(s))) continue;
      const next = `${base} ${s}`;
      if (next.length <= TEXT_CAP) base = next;
    }
  }
  return base;
}

const mergeRels = (...lists) => unionBy((r) => `${r.to}|${r.kind}`, ...lists);
const cap5 = (...lists) => union(...lists).slice(0, 5);
const longest = (...names) =>
  names.filter(Boolean).reduce((a, b) => (b.length > a.length ? b : a), "");

// Some extracts (ch07) emitted rules as name/description without statement/kind.
const ruleStatement = (r) => r.statement ?? [r.name, r.description].filter(Boolean).join(". ");
const inferRuleKind = (r) =>
  /size|nibbl|grow|shrink|clock|tea-time/i.test(`${r.name} ${r.description}`)
    ? "physics"
    : "social";

const MERGERS = {
  characters: (items) => ({
    id: items[0].id,
    name: longest(...items.map((i) => i.name)),
    aliases: union(...items.map((i) => i.aliases)),
    description: mergeText(...items.map((i) => i.description)),
    appearance: mergeText(...items.map((i) => i.appearance)),
    personality: union(...items.map((i) => i.personality)),
    speech: {
      diction: mergeText(...items.map((i) => i.speech?.diction)),
      catchphrases: cap5(...items.map((i) => i.speech?.catchphrases)),
      sampleLines: cap5(...items.map((i) => i.speech?.sampleLines)),
    },
    abilities: union(...items.map((i) => i.abilities)),
    relationships: mergeRels(...items.map((i) => i.relationships)),
    usualPlaces: union(...items.map((i) => i.usualPlaces)),
    sources: mergeSources(...items.map((i) => i.sources)),
  }),
  places: (items) => ({
    id: items[0].id,
    name: longest(...items.map((i) => i.name)),
    description: mergeText(...items.map((i) => i.description)),
    connections: union(...items.map((i) => i.connections)),
    atmosphere: mergeText(...items.map((i) => i.atmosphere)),
    inhabitants: union(...items.map((i) => i.inhabitants)),
    sources: mergeSources(...items.map((i) => i.sources)),
  }),
  objects: (items) => ({
    id: items[0].id,
    name: longest(...items.map((i) => i.name)),
    description: mergeText(...items.map((i) => i.description)),
    properties: union(...items.map((i) => i.properties)),
    foundIn: union(...items.map((i) => i.foundIn)),
    sources: mergeSources(...items.map((i) => i.sources)),
  }),
  rules: (items) => ({
    id: items[0].id,
    statement: mergeText(...items.map(ruleStatement)),
    appliesTo: union(...items.map((i) => i.appliesTo)),
    kind: items.map((i) => i.kind).find(Boolean) ?? inferRuleKind(items[0]),
    sources: mergeSources(...items.map((i) => i.sources)),
  }),
};

const pickEvent = (e) => ({
  id: e.id,
  summary: e.summary ?? "",
  participants: union(e.participants),
  place: e.place ?? null,
  order: e.order,
  sources: mergeSources(e.sources),
});

function mergeKind(kind, extracts, report) {
  if (kind === "events") {
    const used = new Set();
    const out = [];
    for (const ex of extracts) {
      for (const e of ex.events ?? []) {
        let id = e.id;
        for (let n = 2; used.has(id); n++) id = `${e.id}-${n}`;
        if (id !== e.id) report.renamedEvents.push({ from: e.id, to: id });
        used.add(id);
        out.push(pickEvent({ ...e, id }));
      }
    }
    return out.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  }
  const groups = new Map();
  for (const ex of extracts) {
    for (const item of ex[kind] ?? []) {
      if (!groups.has(item.id)) groups.set(item.id, []);
      groups.get(item.id).push(item);
    }
  }
  return [...groups.keys()].sort().map((id) => MERGERS[kind](groups.get(id)));
}

const REF_FIELDS = {
  characters: [["usualPlaces"], ["relationships", "to"]],
  places: [["connections"], ["inhabitants"]],
  objects: [["foundIn"]],
  events: [["participants"], ["place"]],
  rules: [["appliesTo"]],
};

function stripDangling(pack, report) {
  const known = new Set(KINDS.flatMap((k) => pack[k].map((i) => i.id)));
  for (const kind of KINDS) {
    for (const item of pack[kind]) {
      for (const [field, sub] of REF_FIELDS[kind]) {
        const refOf = (v) => (sub ? v[sub] : v);
        const value = item[field];
        if (Array.isArray(value)) {
          item[field] = value.filter((v) => {
            const ok = known.has(refOf(v));
            if (!ok) report.dangling.push({ owner: item.id, field, ref: refOf(v) });
            return ok;
          });
        } else if (value != null && !known.has(value)) {
          report.dangling.push({ owner: item.id, field, ref: value });
          item[field] = null;
        }
      }
    }
  }
}

const STOP = new Set(["the", "of", "and", "a", "an", "in", "to"]);

// Report only: groups of ids in one kind whose normalized names/aliases overlap or whose slugs share a token.
function findDuplicates(pack) {
  const out = [];
  for (const kind of ["characters", "places", "objects"]) {
    const items = pack[kind];
    const parent = items.map((_, i) => i);
    const find = (i) => {
      while (parent[i] !== i) i = parent[i] = parent[parent[i]];
      return i;
    };
    const names = items.map(
      (it) =>
        new Set(
          [it.name, ...(it.aliases ?? [])]
            .map((n) => norm(n.replace(/^the\s+/i, "")))
            .filter(Boolean),
        ),
    );
    const tokens = items.map(
      (it) =>
        new Set(
          it.id
            .split(".")[1]
            .split("-")
            .filter((t) => t.length >= 3 && !STOP.has(t)),
        ),
    );
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const sameName = [...names[i]].some((n) => names[j].has(n));
        const sharedTok = [...tokens[i]].some((t) => tokens[j].has(t));
        if (sameName || sharedTok) parent[find(j)] = find(i);
      }
    }
    const groups = new Map();
    items.forEach((it, i) => {
      const r = find(i);
      if (!groups.has(r)) groups.set(r, []);
      groups.get(r).push(it);
    });
    for (const g of groups.values()) {
      if (g.length < 2) continue;
      const sorted = g.sort((a, b) => a.id.localeCompare(b.id));
      out.push({ kind, ids: sorted.map((x) => x.id), names: sorted.map((x) => x.name) });
    }
  }
  return out;
}

export function mergeExtracts(extracts) {
  const report = { dangling: [], duplicates: [], renamedEvents: [], counts: {} };
  const pack = {};
  for (const kind of KINDS) pack[kind] = mergeKind(kind, extracts, report);
  stripDangling(pack, report);
  report.duplicates = findDuplicates(pack);
  for (const kind of KINDS) report.counts[kind] = pack[kind].length;
  return { pack, report };
}

function validate(outDir) {
  const code = `
    import { readFileSync } from "node:fs";
    import { WorldPack, validateWorldPack } from "@ce/contracts";
    const d = ${JSON.stringify(outDir)};
    const rd = (f) => JSON.parse(readFileSync(d + "/" + f + ".json", "utf8"));
    const r = WorldPack.safeParse({ meta: rd("world"), characters: rd("characters"), places: rd("places"), objects: rd("objects"), events: rd("events"), rules: rd("rules") });
    if (!r.success) console.log(JSON.stringify({ parseErrors: r.error.issues.slice(0, 20) }));
    else console.log(JSON.stringify({ issues: validateWorldPack(r.data) }));
  `;
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
  const out = execFileSync(
    process.execPath,
    ["--import", "tsx", "--input-type=module", "-e", code],
    { cwd: root, encoding: "utf8" },
  );
  return JSON.parse(out.trim().split("\n").pop());
}

function main(extractDir, outDir) {
  const files = readdirSync(extractDir)
    .filter((f) => /^ch\d+\.located\.json$/.test(f))
    .sort();
  const extracts = files.map((f) => JSON.parse(readFileSync(join(extractDir, f), "utf8")));
  const { pack, report } = mergeExtracts(extracts);
  mkdirSync(outDir, { recursive: true });
  const write = (name, data) =>
    writeFileSync(join(outDir, `${name}.json`), `${JSON.stringify(data, null, 2)}\n`);
  for (const kind of KINDS) write(kind, pack[kind]);
  write("duplicates", report.duplicates);
  const worldJson = join(dirname(resolve(extractDir)), "world.json");
  if (existsSync(worldJson)) copyFileSync(worldJson, join(outDir, "world.json"));
  console.log(`merged ${files.length} extracts -> ${outDir}`);
  console.log("counts:", JSON.stringify(report.counts));
  console.log(`dangling refs removed: ${report.dangling.length}`);
  for (const d of report.dangling) console.log(`  ${d.owner}.${d.field} -> ${d.ref}`);
  if (report.renamedEvents.length)
    console.log("renamed event ids:", JSON.stringify(report.renamedEvents));
  console.log(`duplicate groups: ${report.duplicates.length}`);
  if (existsSync(join(outDir, "world.json"))) {
    const v = validate(outDir);
    if (v.parseErrors) console.log("WorldPack parse errors:", JSON.stringify(v.parseErrors));
    else
      console.log(
        `validateWorldPack issues: ${v.issues.length}`,
        v.issues.length ? JSON.stringify(v.issues) : "",
      );
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [extractDir, outDir] = process.argv.slice(2);
  if (!extractDir || !outDir) {
    console.error("usage: node merge.mjs <extractDir> <outDir>");
    process.exit(2);
  }
  main(extractDir, outDir);
}
