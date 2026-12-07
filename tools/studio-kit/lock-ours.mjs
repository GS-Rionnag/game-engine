// Records the sha256 of every file of our own studio-kit skills (`studio-kit/skills/ours/*`) in skills-lock.json.
//   node tools/studio-kit/lock-ours.mjs
// Adds an entry for each new skill folder (`source: { type: "ours" }`), refreshes the hashes of the files it lists, drops
// entries whose folder is gone, and keeps `adaptedFrom` as it is: add that by hand, with the licence file, when any text
// is adapted. Vendored entries are never touched. Then `npx vitest run --project tools` checks the result.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const KIT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "studio-kit");
const LOCK = join(KIT, "skills-lock.json");
const OURS = "skills/ours/";

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)],
  );
}

const lock = JSON.parse(readFileSync(LOCK, "utf8"));
for (const key of Object.keys(lock.skills)) {
  if (key.startsWith(OURS) && !existsSync(join(KIT, key))) delete lock.skills[key];
}
const root = join(KIT, "skills", "ours");
const names = existsSync(root)
  ? readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory())
  : [];
for (const { name } of names) {
  const key = `${OURS}${name}`;
  const dir = join(KIT, key);
  const files = {};
  for (const file of walk(dir).sort()) {
    const rel = relative(dir, file).split(sep).join("/");
    files[rel] = { sha256: createHash("sha256").update(readFileSync(file)).digest("hex") };
  }
  const old = lock.skills[key] ?? {};
  lock.skills[key] = { ...old, source: { type: "ours" }, files };
}
lock.skills = Object.fromEntries(
  Object.entries(lock.skills).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
);
writeFileSync(LOCK, `${JSON.stringify(lock, null, 2)}\n`);
console.log(`locked ${names.length} of our skills in ${LOCK}`);
