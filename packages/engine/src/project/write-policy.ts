/**
 * The bot write policy (WO12.W6, Phase W §1.15), checked by the fs tools at stage time for early, readable refusals;
 * the reducer checks again at commit and is authoritative. Pure: no I/O. Refusals are values with short bot-facing
 * messages. All path comparisons are case-folded.
 */
import {
  FILE_LIMITS,
  foldKey,
  globCovers,
  type PathGlob,
  type PathRefusalCode,
  ProjectPath,
  READ_ONLY_FOR_BOTS,
  ROLE_WRITE_ROOTS,
  refusePath,
  type StudioRole,
} from "@ce/contracts";
import { isBinaryPath, MAX_WRITES } from "../burrow/files";

/** `.json` files nest at most this deep. */
const MAX_JSON_DEPTH = 64;

/** Why the write policy refused a change (Phase W §2). @public */
export type FsRefusalCode =
  | PathRefusalCode
  | "read-only"
  | "outside-role"
  | "not-leased"
  | "binary"
  | "invalid-text"
  | "invalid-json"
  | "svg-unsafe"
  | "too-large"
  | "project-full"
  | "too-many-files"
  | "too-many-writes"
  | "read-set-full"
  | "edit-no-match"
  | "edit-ambiguous";

/** A refusal from the policy. @public */
export interface WriteRefusal {
  code: FsRefusalCode;
  message: string;
}

/** What the policy needs to know about the project as the order sees it (committed ∪ staged). @public */
export interface WriteContext {
  role: StudioRole;
  leases: readonly PathGlob[];
  /** Builder only: the exact paths named in an error diagnostic of the current failing test build. */
  builderPaths: readonly string[];
  /** Folded key → spelling of every live file. */
  existingFolded: ReadonlyMap<string, string>;
  /** Bytes of the live file at a folded key, or undefined when there is none. */
  sizeOf(key: string): number | undefined;
  /** Folded keys the order has already staged (changing one again is not a new write). */
  staged: ReadonlySet<string>;
  /** Live bytes and file count. */
  projectBytes: number;
  files: number;
}

/**
 * Why a bot may not make this change, or null. In order: path shape (`invalid-path`); READ_ONLY_FOR_BOTS
 * (`read-only`); the role's write roots, and for the Builder the failing build's diagnostic paths (`outside-role`);
 * the order's leases (`not-leased`); then, for writes, `refusePath` against live files, text only (`binary`), content
 * (`invalid-text`, `invalid-json`, `svg-unsafe`) and size (`too-large`); last the limits (`too-many-writes`,
 * `project-full`, `too-many-files`). Existence (deleting nothing) is the store's check.
 */
export function checkBotWrite(
  path: string,
  op: "write" | "delete",
  content: string | null,
  c: WriteContext,
): WriteRefusal | null {
  const owned = invalidPath(path) ?? checkOwnership(path, c);
  if (owned) return owned;
  if (op === "delete") return checkLimits(foldKey(path), null, c);
  const text = content ?? "";
  // The file's own entry is no clash when spelled the same; `src/Foo.ts` over `src/foo.ts` is a case collision.
  return (
    refusePath(path, c.existingFolded) ??
    checkText(path, text) ??
    checkLimits(foldKey(path), utf8Length(text), c)
  );
}

/** `invalid-path` when `path` is not a project path (B1a's reads don't check). */
export function invalidPath(path: string): WriteRefusal | null {
  const parsed = ProjectPath.safeParse(path);
  if (parsed.success) return null;
  const why = parsed.error.issues[0]?.message ?? "Not a project path";
  return { code: "invalid-path", message: `"${short(path)}": ${why}` };
}

/** Read-only, role roots (+ the Builder's diagnostic paths) and leases, for a valid path. */
export function checkOwnership(path: string, c: WriteContext): WriteRefusal | null {
  if (READ_ONLY_FOR_BOTS.some((g) => globCovers(g, path))) {
    return {
      code: "read-only",
      message: `"${path}" belongs to the engine; bots may not change it`,
    };
  }
  const roots: readonly PathGlob[] = ROLE_WRITE_ROOTS[c.role] ?? [];
  if (!roots.some((g) => globCovers(g, path))) {
    return { code: "outside-role", message: `A ${c.role} may not change "${path}"` };
  }
  if (c.role === "builder") {
    const key = foldKey(path);
    if (!c.builderPaths.some((p) => foldKey(p) === key)) {
      return {
        code: "outside-role",
        message: `The builder may change only files named in the failing build's errors; "${path}" is not one`,
      };
    }
  }
  if (!c.leases.some((g) => covers(g, path))) {
    return { code: "not-leased", message: `"${path}" is outside the files this order may change` };
  }
  return null;
}

/** `binary` for a path the fs tools may not read or write as text. */
export function binaryRefusal(path: string): WriteRefusal | null {
  return isBinaryPath(path)
    ? { code: "binary", message: `"${path}" is a binary file; use the asset tools for it` }
    : null;
}

/** `too-large` when a text file of `bytes` UTF-8 bytes is over the limit. */
export function textSizeRefusal(bytes: number): WriteRefusal | null {
  if (bytes <= FILE_LIMITS.textBytes) return null;
  return {
    code: "too-large",
    message: `A text file may be at most ${FILE_LIMITS.textBytes} bytes; this one would be ${bytes}`,
  };
}

function checkText(path: string, content: string): WriteRefusal | null {
  const binary = binaryRefusal(path);
  if (binary) return binary;
  if (content.includes("\u0000")) {
    return { code: "invalid-text", message: `"${path}" contains a NUL character` };
  }
  if (LONE_SURROGATE.test(content)) {
    return { code: "invalid-text", message: `"${path}" contains an unpaired UTF-16 surrogate` };
  }
  const key = foldKey(path);
  if (key.endsWith(".json")) {
    const why = jsonProblem(content);
    if (why) return { code: "invalid-json", message: `"${path}" is not valid JSON: ${why}` };
  }
  if (key.endsWith(".svg")) {
    const bad = SVG_UNSAFE.find(([re]) => re.test(content));
    if (bad) return { code: "svg-unsafe", message: `"${path}" may not use ${bad[1]}` };
  }
  return null;
}

function checkLimits(key: string, bytes: number | null, c: WriteContext): WriteRefusal | null {
  const size = bytes === null ? null : textSizeRefusal(bytes);
  if (size) return size;
  if (!c.staged.has(key) && c.staged.size >= MAX_WRITES) {
    return { code: "too-many-writes", message: `An order may change at most ${MAX_WRITES} files` };
  }
  if (bytes === null) return null;
  const before = c.sizeOf(key);
  if (c.projectBytes - (before ?? 0) + bytes > FILE_LIMITS.projectBytes) {
    return {
      code: "project-full",
      message: `The project would exceed ${FILE_LIMITS.projectBytes} bytes`,
    };
  }
  if (before === undefined && c.files + 1 > FILE_LIMITS.files) {
    return {
      code: "too-many-files",
      message: `The project may have at most ${FILE_LIMITS.files} files`,
    };
  }
  return null;
}

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/**
 * The SVG safe subset (§1.15.6): a plain deny-list, linear-time patterns only. It is defence in depth — the real
 * boundary is S1's CSP on the player frame plus B9-1's SVG sanitizer — so it aims to refuse the obvious, not to parse.
 * The namespace URI `xmlns="http://…"` is not a reference, so it passes.
 */
const SVG_UNSAFE: readonly (readonly [RegExp, string])[] = [
  [/<script/i, "<script>"],
  [/<foreignObject/i, "<foreignObject>"],
  [/<iframe/i, "<iframe>"],
  [/<!DOCTYPE/i, "<!DOCTYPE>"],
  [/<!ENTITY/i, "XML entities"],
  [/&#/, "character references (&#…)"],
  [/[\s/]on\w+\s*=/i, "event handler attributes (on…=)"],
  [/javascript:/i, "javascript: links"],
  [/(?:href|src)\s*=\s*["']?\s*(?:https?:|\/\/)/i, "links to other sites"],
  [/url\(\s*["']?\s*(?:https?:|\/\/)/i, "links to other sites"],
  [
    /data:\s*(?:image\/svg|text\/html|text\/xml|application\/xhtml|application\/xml)/i,
    "embedded SVG or HTML data: URLs",
  ],
  [/@import/i, "@import"],
];

/** Null when `s` parses as JSON nested at most 64 deep. Depth is measured before parsing. */
function jsonProblem(s: string): string | null {
  let depth = 0;
  let inString = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inString) {
      if (ch === "\\") i++;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === "[" || ch === "{") {
      if (++depth > MAX_JSON_DEPTH) return `nested more than ${MAX_JSON_DEPTH} levels deep`;
    } else if (ch === "]" || ch === "}") depth--;
  }
  try {
    JSON.parse(s);
    return null;
  } catch (e) {
    return short(e instanceof Error ? e.message : "parse error", 120);
  }
}

/** UTF-8 byte length without encoding. */
export function utf8Length(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      const d = s.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) {
        n += 4;
        i++;
      } else n += 3;
    } else n += 3;
  }
  return n;
}

/** `globCovers` that answers false instead of throwing on a malformed lease. */
function covers(glob: string, path: string): boolean {
  try {
    return globCovers(glob, path);
  } catch {
    return false;
  }
}

function short(s: string, n = 80): string {
  return s.length > n ? `${s.slice(0, n)}…` : s;
}
