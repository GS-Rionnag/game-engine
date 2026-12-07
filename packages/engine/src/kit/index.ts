/**
 * The studio kit (R1, R/Q plan A3, E36, §2): the skills the app hands its bots, served from memory through the
 * `kit_list`/`kit_read` MCP tools (never the CLI's Skill/Read, which reach the whole disk).
 *
 * `loadStudioKit` reads every skill folder the role map can reach, **up front**, and refuses the whole kit when:
 * - a resolved id has no lock entry, or a trailing `/*` matches no skill folder;
 * - a locked file is missing, or its sha256 differs from the lock;
 * - a reached skill folder holds a file the lock does not list (a nested skill folder of its own is fine);
 * - a reached skill has no `SKILL.md`, or one of ours (`ours/*`) lacks the frontmatter `name` (= its folder) or a
 *   `description` ≤ 300 characters;
 * - a role's core text (for any engine and persona it can resolve under) exceeds 60 KiB.
 *
 * After that, nothing touches the disk: a `KitView` serves text from memory. Each role's **core** skills go into its
 * system prompt (`core()`, byte-identical for a role, engine and persona); the rest are read on demand. `read` pages by
 * lines at ≤ 24 KiB per result and hard-wraps any line over 20 KiB with a marker rather than failing (WT note: a giant
 * single line can't be shown whole otherwise).
 */
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { EngineId } from "@ce/contracts";
import {
  type KitRole,
  type ResolvedSkills,
  type ResolveOptions,
  RolesMap,
  resolveContexts,
  resolveSkills,
  SkillsLock,
} from "./roles";

/** Most bytes of core skill text one role (engine, persona) puts in its system prompt. */
const MAX_CORE_BYTES = 60 * 1024;
/** One `read` result's text at most (the CLI's result cap, W0 row 7). */
export const KIT_PAGE_BYTES = 24 * 1024;
/** Lines longer than this are hard-wrapped into display lines. */
export const KIT_WRAP_BYTES = 20 * 1024;
/** A `kit_list` description at most (our own skills must fit it; vendored ones are clipped). */
const MAX_DESCRIPTION_CHARS = 300;

const WRAP_MARKER = " [line continues on the next line]";
const encoder = new TextEncoder();
const bytesOf = (s: string): number => encoder.encode(s).length;
const sha256 = (b: Uint8Array): string => createHash("sha256").update(b).digest("hex");

/** The kit on disk does not match its lock or role map. Never served. */
export class KitCorruptError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "KitCorruptError";
  }
}

/** A bot asked for a skill or file its role can't see, or a line past the end. */
export class KitRequestError extends Error {
  constructor(
    readonly code: "not-found" | "invalid-input",
    message: string,
  ) {
    super(message);
    this.name = "KitRequestError";
  }
}

/** One page of a skill file. `nextLine` is where the next page starts (absent on the last page). */
interface KitPage {
  text: string;
  nextLine?: number;
}

/** One role's skills (§2). */
export interface KitView {
  /** The core skills' text for the system prompt; "" when the role has none. */
  core(): string;
  /** Every skill the role may read (core first), with its description. */
  list(): { skill: string; description: string; core: boolean }[];
  /** A page of `file` (default `SKILL.md`) from display line `fromLine` (1-based). Throws `KitRequestError`. */
  read(skill: string, file?: string, fromLine?: number): KitPage;
}

export interface StudioKit {
  forRole(role: KitRole, o?: { engine?: EngineId; persona?: string }): KitView;
}

interface Skill {
  id: string;
  description: string;
  files: ReadonlyMap<string, string>;
}

/** The YAML frontmatter's scalar fields (`key: value`, quoted or plain; block scalars folded). */
function frontmatter(text: string): Record<string, string> {
  const lines = text.split("\n");
  if (lines[0]?.trim() !== "---") return {};
  const out: Record<string, string> = {};
  let key: string | undefined;
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (line.trim() === "---") break;
    const m = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
    if (m) {
      key = m[1] as string;
      let v = (m[2] ?? "").trim();
      if (v === ">" || v === "|" || v === ">-" || v === "|-") v = "";
      else if (v.length >= 2 && (v[0] === '"' || v[0] === "'") && v.at(-1) === v[0]) {
        v = v[0] === '"' ? safeJsonString(v) : v.slice(1, -1).replaceAll("''", "'");
      }
      out[key] = v;
    } else if (key !== undefined && /^\s+\S/.test(line)) {
      out[key] = `${out[key] ?? ""} ${line.trim()}`.trim();
    }
  }
  return out;
}

function safeJsonString(v: string): string {
  try {
    const s: unknown = JSON.parse(v);
    return typeof s === "string" ? s : v.slice(1, -1);
  } catch {
    return v.slice(1, -1);
  }
}

/** Every file under `dir` (relative, `/`-separated), skipping the subfolders `skip` says are other skills. */
async function walk(dir: string, rel: string, skip: (rel: string) => boolean): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(path.join(dir, rel), { withFileTypes: true })) {
    const r = rel === "" ? e.name : `${rel}/${e.name}`;
    if (e.isDirectory()) {
      if (!skip(r)) out.push(...(await walk(dir, r, skip)));
    } else {
      out.push(r);
    }
  }
  return out;
}

/** A file's lines: a final newline ends the last line rather than starting an empty one. */
function splitLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

/** `line` cut into pieces of at most `max` UTF-8 bytes, never inside a code point. */
function wrapLine(line: string, max: number): string[] {
  if (bytesOf(line) <= max) return [line];
  const pieces: string[] = [];
  let cur = "";
  let used = 0;
  for (const ch of line) {
    const n = bytesOf(ch);
    if (used + n > max) {
      pieces.push(cur);
      cur = "";
      used = 0;
    }
    cur += ch;
    used += n;
  }
  if (cur !== "") pieces.push(cur);
  return pieces.map((p, i) => (i < pieces.length - 1 ? `${p}${WRAP_MARKER}` : p));
}

/** The text as display lines: every line over `KIT_WRAP_BYTES` becomes several, marked. */
function displayLines(text: string): string[] {
  return splitLines(text).flatMap((l) => wrapLine(l, KIT_WRAP_BYTES));
}

/** One page of `lines` from `from` (1-based), header and continuation note included, under `KIT_PAGE_BYTES`. */
function page(skill: string, file: string, lines: readonly string[], from: number): KitPage {
  const head = `${skill} ${file} (${lines.length} lines)`;
  if (lines.length === 0) return { text: `${head}\n[empty file]` };
  if (from > lines.length) {
    throw new KitRequestError(
      "invalid-input",
      `fromLine ${from} is past the end of ${skill} ${file} (${lines.length} lines)`,
    );
  }
  const budget = KIT_PAGE_BYTES - 512;
  let used = 0;
  let last = from - 1;
  while (last < lines.length) {
    const n = bytesOf(lines[last] ?? "") + 1;
    if (used + n > budget) break;
    used += n;
    last++;
  }
  const body = lines.slice(from - 1, last).join("\n");
  const more = last < lines.length;
  const note = more
    ? `\n[lines ${last + 1}–${lines.length} not shown; call kit_read with fromLine ${last + 1}]`
    : "";
  return {
    text: `${head}, lines ${from}–${last}:\n${body}${note}`,
    ...(more ? { nextLine: last + 1 } : {}),
  };
}

/** The system-prompt text of `ids` (their `SKILL.md`s, in order). */
function coreText(skills: ReadonlyMap<string, Skill>, ids: readonly string[]): string {
  if (ids.length === 0) return "";
  const parts = ids.map((id) => {
    const text = skills.get(id)?.files.get("SKILL.md") ?? "";
    return `<skill id="${id}">\n${text.replace(/\n$/, "")}\n</skill>`;
  });
  return [
    "# Your core skills",
    "Each skill below is also readable with `kit_read`, with its reference files. `kit_list` shows the other skills you may read.",
    ...parts,
  ].join("\n\n");
}

/**
 * Loads and verifies the kit under `dir` (the folder holding `skills/`). `lock` and `roles` are the parsed JSON of
 * `skills-lock.json` and `roles.json` (the host bundles the lock, so it is trusted; the files on disk are not).
 * Throws `KitCorruptError` on any mismatch (see the module comment).
 */
export async function loadStudioKit(
  dir: string,
  lockJson: unknown,
  rolesJson: unknown,
): Promise<StudioKit> {
  const lockParsed = SkillsLock.safeParse(lockJson);
  if (!lockParsed.success) throw new KitCorruptError("the skills lock is malformed");
  const rolesParsed = RolesMap.safeParse(rolesJson);
  if (!rolesParsed.success) {
    const i = rolesParsed.error.issues[0];
    throw new KitCorruptError(`roles.json: ${i?.path.join(".") ?? ""}: ${i?.message ?? "invalid"}`);
  }
  const lock = lockParsed.data.skills;
  const roles = rolesParsed.data.roles;
  const locked = (id: string) => Object.hasOwn(lock, `skills/${id}`);
  const skillsDir = path.join(dir, "skills");

  // Trailing `/*`: the direct child folders on disk, each of which must be locked.
  const childCache = new Map<string, string[]>();
  const listChildren = async (prefix: string): Promise<string[]> => {
    let entries: string[];
    try {
      entries = (await readdir(path.join(skillsDir, prefix), { withFileTypes: true }))
        .filter((e) => e.isDirectory())
        .map((e) => `${prefix}/${e.name}`)
        .sort();
    } catch {
      entries = [];
    }
    if (entries.length === 0) throw new KitCorruptError(`${prefix}/* matches no skill folder`);
    return entries;
  };
  for (const role of Object.values(roles)) {
    for (const ref of Object.values(role).flatMap(allRefs)) {
      if (!ref.endsWith("/*")) continue;
      const contexts = ref.includes("{engine}")
        ? resolveContexts(role).flatMap((c) => (c.engine ? [c.engine] : []))
        : [undefined];
      for (const engine of new Set(contexts)) {
        const prefix = ref.slice(0, -2).replaceAll("{engine}", engine ?? "");
        if (!childCache.has(prefix)) childCache.set(prefix, await listChildren(prefix));
      }
    }
  }
  const children = (prefix: string): string[] => childCache.get(prefix) ?? [];

  // Every id the map can reach, under every engine and persona.
  const reached = new Set<string>();
  const resolutions: { role: string; o: ResolveOptions; r: ResolvedSkills }[] = [];
  for (const [name, role] of Object.entries(roles)) {
    for (const o of resolveContexts(role)) {
      const r = resolveSkills(role, o, children);
      resolutions.push({ role: name, o, r });
      for (const id of [...r.core, ...r.onDemand]) reached.add(id);
    }
  }

  const skills = new Map<string, Skill>();
  for (const id of [...reached].sort()) {
    if (!locked(id)) throw new KitCorruptError(`${id} is not in the skills lock`);
    const entry = lock[`skills/${id}`];
    const want = new Map(Object.entries(entry?.files ?? {}).map(([f, v]) => [f, v.sha256]));
    if (!want.has("SKILL.md")) throw new KitCorruptError(`${id} has no SKILL.md in the lock`);
    const root = path.join(skillsDir, id);
    let onDisk: string[];
    try {
      onDisk = await walk(root, "", (rel) => locked(`${id}/${rel}`));
    } catch {
      throw new KitCorruptError(`${id}: the skill folder is missing`);
    }
    const extra = onDisk.filter((f) => !want.has(f));
    if (extra.length > 0) {
      throw new KitCorruptError(`${id}: files not in the lock: ${extra.slice(0, 3).join(", ")}`);
    }
    const files = new Map<string, string>();
    for (const [file, hash] of [...want].sort(([a], [b]) => (a < b ? -1 : 1))) {
      let bytes: Uint8Array;
      try {
        bytes = await readFile(path.join(root, ...file.split("/")));
      } catch {
        throw new KitCorruptError(`${id}: ${file} is missing`);
      }
      if (sha256(bytes) !== hash)
        throw new KitCorruptError(`${id}: ${file} does not match the lock`);
      let text: string;
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      } catch {
        throw new KitCorruptError(`${id}: ${file} is not UTF-8 text`);
      }
      files.set(file, text);
    }
    const fm = frontmatter(files.get("SKILL.md") ?? "");
    const description = (fm.description ?? "").replace(/\s+/g, " ").trim();
    if (id.startsWith("ours/")) {
      if (fm.name !== id.slice("ours/".length)) {
        throw new KitCorruptError(`${id}: frontmatter name must be its folder name`);
      }
      if (description === "" || description.length > MAX_DESCRIPTION_CHARS) {
        throw new KitCorruptError(`${id}: needs a description of 1–${MAX_DESCRIPTION_CHARS} chars`);
      }
    }
    skills.set(id, {
      id,
      description:
        description.length > MAX_DESCRIPTION_CHARS
          ? `${description.slice(0, MAX_DESCRIPTION_CHARS - 1)}…`
          : description,
      files,
    });
  }

  for (const { role, o, r } of resolutions) {
    const bytes = bytesOf(coreText(skills, r.core));
    if (bytes > MAX_CORE_BYTES) {
      const at = [o.engine, o.persona].filter(Boolean).join("/");
      throw new KitCorruptError(
        `${role}${at ? ` (${at})` : ""}: core skills are ${bytes} bytes (at most ${MAX_CORE_BYTES})`,
      );
    }
  }

  return {
    forRole(role, o = {}) {
      const r = resolveSkills(roles[role], o, children);
      const visible = new Set([...r.core, ...r.onDemand]);
      const core = coreText(skills, r.core);
      const pages = new Map<string, string[]>();
      return {
        core: () => core,
        list: () => [
          ...r.core.map((id) => ({
            skill: id,
            description: skills.get(id)?.description ?? "",
            core: true,
          })),
          ...r.onDemand.map((id) => ({
            skill: id,
            description: skills.get(id)?.description ?? "",
            core: false,
          })),
        ],
        read(skill, file = "SKILL.md", fromLine = 1) {
          const s = visible.has(skill) ? skills.get(skill) : undefined;
          if (s === undefined) {
            throw new KitRequestError("not-found", `No skill "${clip(skill)}" for your role`);
          }
          const text = s.files.get(file);
          if (text === undefined) {
            const names = [...s.files.keys()].slice(0, 20).join(", ");
            throw new KitRequestError(
              "not-found",
              `${skill} has no file "${clip(file)}"; its files: ${names}`,
            );
          }
          if (!Number.isInteger(fromLine) || fromLine < 1) {
            throw new KitRequestError("invalid-input", "fromLine is a line number from 1");
          }
          const key = `${skill}\n${file}`;
          let lines = pages.get(key);
          if (lines === undefined) {
            lines = displayLines(text);
            pages.set(key, lines);
          }
          return page(skill, file, lines, fromLine);
        },
      };
    },
  };
}

const clip = (s: string): string => (s.length > 80 ? `${s.slice(0, 80)}…` : s);

function allRefs(v: unknown): string[] {
  if (typeof v === "string") return [v];
  if (Array.isArray(v)) return v.flatMap(allRefs);
  if (typeof v === "object" && v !== null) return Object.values(v).flatMap(allRefs);
  return [];
}
