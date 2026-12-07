// Verifies the studio kit against its lock and its role map (plan Phase R/Q §2). Pure: reads files, returns problems.
//   - every file the lock lists exists and has the recorded sha256 (licences and vendored and our own skills);
//   - no file under skills/ is missing from the lock;
//   - our skills (`skills/ours/*`): frontmatter name and description, line limits, short lines outside code blocks;
//   - `roles.json`: shape, tokens, every resolved id is a lock entry, core text size.
// RK1 and RK2 both add to the same lock and role map, so a role is checked only for what it names.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

export const ENGINES = ["phaser", "pixi", "three", "canvas"];
/** `StudioRole` minus the Director (prompt-only). */
export const ROLES = [
  "archivist",
  "designer",
  "coder",
  "artist",
  "sound",
  "scribe",
  "inspector",
  "builder",
  "tester",
  "critic",
];
const ROLE_KEYS = ["core", "onDemand", "byEngine", "byPersona"];
const LIMITS = {
  skillLines: 400,
  referenceLines: 600,
  textLine: 200,
  description: 300,
  coreBytes: 60 * 1024,
};
const OURS = "skills/ours/";

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

/** Every file under `dir`, as forward-slash paths relative to `base`. */
function walk(dir, base) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(full, base));
    else out.push(relative(base, full).split(sep).join("/"));
  }
  return out;
}

/** `name` and `description` of a SKILL.md's YAML frontmatter, and the line the body starts on. */
function frontmatter(text) {
  const lines = text.split("\n");
  if (lines[0] !== "---") return null;
  const end = lines.indexOf("---", 1);
  if (end < 0) return null;
  const get = (key) => {
    const line = lines.slice(1, end).find((l) => l.startsWith(`${key}:`));
    return line === undefined
      ? undefined
      : line
          .slice(key.length + 1)
          .trim()
          .replace(/^"(.*)"$/, "$1");
  };
  return { name: get("name"), description: get("description"), bodyStart: end + 1 };
}

function checkHashes(kit, lock, problems) {
  const check = (path, entry) => {
    const full = join(kit, path);
    if (!existsSync(full)) return problems.push(`${path}: listed in the lock but missing`);
    if (sha256(readFileSync(full)) !== entry.sha256)
      problems.push(`${path}: sha256 does not match the lock`);
  };
  for (const [path, entry] of Object.entries(lock.licenses ?? {})) check(path, entry);
  const listed = new Set(Object.keys(lock.licenses ?? {}));
  for (const [dir, skill] of Object.entries(lock.skills ?? {})) {
    for (const [file, entry] of Object.entries(skill.files ?? {})) {
      check(`${dir}/${file}`, entry);
      listed.add(`${dir}/${file}`);
    }
  }
  for (const root of ["skills", "licenses"]) {
    if (!existsSync(join(kit, root))) continue;
    for (const path of walk(join(kit, root), kit)) {
      if (!listed.has(path)) problems.push(`${path}: not in the lock`);
    }
  }
}

function checkOurs(kit, lock, problems) {
  for (const [dir, skill] of Object.entries(lock.skills ?? {})) {
    if (!dir.startsWith(OURS)) continue;
    const name = dir.slice(OURS.length);
    if (skill.source?.type !== "ours") problems.push(`${dir}: source.type must be "ours"`);
    for (const a of skill.adaptedFrom ?? []) {
      if (!a.repo || !a.commit || !a.license || !a.note)
        problems.push(`${dir}: adaptedFrom needs repo, commit, license, note`);
      else if (!(a.license in (lock.licenses ?? {})))
        problems.push(`${dir}: adaptedFrom licence ${a.license} is not in the lock`);
    }
    if (!skill.files?.["SKILL.md"]) {
      problems.push(`${dir}: no SKILL.md in the lock`);
      continue;
    }
    for (const file of Object.keys(skill.files)) {
      const path = `${dir}/${file}`;
      const full = join(kit, path);
      if (!existsSync(full)) continue;
      const text = readFileSync(full, "utf8");
      const lines = text.split("\n");
      const isSkill = file === "SKILL.md";
      const max = isSkill ? LIMITS.skillLines : LIMITS.referenceLines;
      if (lines.length > max) problems.push(`${path}: ${lines.length} lines (max ${max})`);
      if (!isSkill && !file.startsWith("references/"))
        problems.push(`${path}: only SKILL.md and references/* are allowed`);
      if (text.includes("\r")) problems.push(`${path}: has CR characters (the kit is LF)`);
      let start = 0;
      if (isSkill) {
        const fm = frontmatter(text);
        if (fm === null) problems.push(`${path}: missing YAML frontmatter`);
        else {
          start = fm.bodyStart;
          if (fm.name !== name)
            problems.push(`${path}: frontmatter name "${fm.name}" must be "${name}"`);
          if (!fm.description) problems.push(`${path}: frontmatter description is missing`);
          else if (fm.description.length > LIMITS.description)
            problems.push(
              `${path}: description is ${fm.description.length} characters (max ${LIMITS.description})`,
            );
        }
      }
      let fenced = false;
      for (let i = start; i < lines.length; i++) {
        const line = lines[i];
        if (line.startsWith("```")) fenced = !fenced;
        else if (!fenced && line.length > LIMITS.textLine)
          problems.push(
            `${path}:${i + 1}: ${line.length} characters outside a code block (max ${LIMITS.textLine})`,
          );
      }
    }
  }
}

/** Ids a list names, with `{engine}` filled in and a trailing `/*` expanded to direct child skill folders. */
function expand(ids, engine, lock, problems, where) {
  const out = [];
  for (const raw of ids) {
    const id = raw.replaceAll("{engine}", engine);
    if (/[{}]/.test(id)) {
      problems.push(`${where}: "${raw}" uses a token other than {engine}`);
    } else if (id.endsWith("/*")) {
      const prefix = `skills/${id.slice(0, -1)}`;
      const kids = Object.keys(lock.skills ?? {}).filter(
        (d) => d.startsWith(prefix) && !d.slice(prefix.length).includes("/"),
      );
      if (kids.length === 0) problems.push(`${where}: "${raw}" matches no skill`);
      out.push(...kids.map((d) => d.slice("skills/".length)));
    } else if (id.includes("*")) {
      problems.push(`${where}: "${raw}" uses * outside a trailing /*`);
    } else {
      out.push(id);
    }
  }
  return out;
}

function checkRoles(kit, lock, problems) {
  const path = join(kit, "roles.json");
  if (!existsSync(path)) return;
  const map = readJson(path);
  if (map.v !== 1) problems.push("roles.json: v must be 1");
  const roles = map.roles ?? {};
  const exists = (id) => `skills/${id}` in (lock.skills ?? {});
  const list = (v, where) => {
    if (v === undefined) return [];
    if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) {
      problems.push(`${where}: must be a list of skill ids`);
      return [];
    }
    return v;
  };
  const part = (obj, where) => {
    if (obj === undefined) return { core: [], onDemand: [] };
    for (const k of Object.keys(obj))
      if (!ROLE_KEYS.includes(k)) problems.push(`${where}: unknown key "${k}"`);
    return {
      core: list(obj.core, `${where}.core`),
      onDemand: list(obj.onDemand, `${where}.onDemand`),
    };
  };
  for (const [role, def] of Object.entries(roles)) {
    if (!ROLES.includes(role))
      problems.push(`roles.json: "${role}" is not a studio role (the director has no skills)`);
    const base = part(def, role);
    for (const k of Object.keys(def.byEngine ?? {}))
      if (!ENGINES.includes(k)) problems.push(`${role}.byEngine: "${k}" is not an engine`);
    const personas = Object.keys(def.byPersona ?? {});
    for (const engine of ENGINES) {
      const eng = part(def.byEngine?.[engine], `${role}.byEngine.${engine}`);
      for (const persona of [undefined, ...personas]) {
        const per = part(
          persona === undefined ? undefined : def.byPersona[persona],
          `${role}.byPersona.${persona}`,
        );
        const where = `${role}/${engine}${persona === undefined ? "" : `/${persona}`}`;
        const core = [
          ...new Set(
            expand([...base.core, ...eng.core, ...per.core], engine, lock, problems, where),
          ),
        ];
        const onDemand = expand(
          [...base.onDemand, ...eng.onDemand, ...per.onDemand],
          engine,
          lock,
          problems,
          where,
        );
        let bytes = 0;
        for (const id of [...core, ...onDemand])
          if (!exists(id)) problems.push(`${where}: "${id}" is not a lock entry`);
        for (const id of core) {
          const file = join(kit, "skills", id, "SKILL.md");
          if (existsSync(file)) bytes += readFileSync(file).length;
        }
        if (bytes > LIMITS.coreBytes)
          problems.push(`${where}: core text is ${bytes} bytes (max ${LIMITS.coreBytes})`);
      }
    }
  }
  return problems;
}

/** Problems found in `kit` (a studio-kit folder); `[]` means the kit matches its lock and its role map. */
export function verifyStudioKit(kit) {
  const problems = [];
  const lock = readJson(join(kit, "skills-lock.json"));
  checkHashes(kit, lock, problems);
  checkOurs(kit, lock, problems);
  checkRoles(kit, lock, problems);
  return [...new Set(problems)];
}
