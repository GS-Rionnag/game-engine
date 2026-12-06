import {
  type AccountCandidate,
  type ClaudeAccount,
  type ClaudeAccountInput,
  type EnvVarInput,
  EnvVarName,
  isDeniedAccountEnvName,
} from "@ce/contracts";

/**
 * Settings → Accounts add / edit / duplicate form (M10 WO10.4d), as pure data: a draft the form edits, its
 * validation in plain words (the contract's rules), and the `upsert` payload. Secret values live only in a draft
 * while the form is open; they are sent once and never read back.
 */

export type FormMode = "add" | "edit" | "duplicate";

/** Where the account's Claude folder is: made by the app, one the user picked, or Claude's default (kept on edit). */
export type FolderChoice =
  | { kind: "managed" }
  | { kind: "existing"; path?: string }
  | { kind: "inherited" };

/** `path` is kept while "Automatic" is picked, so switching back and forth loses nothing. */
export interface CliChoice {
  kind: "auto" | "custom";
  path: string;
}

/**
 * One environment variable row. `value` is the plain value, or for a secret the new value being typed. A secret row
 * with `saved` has a value in main the form never sees: `keep` it, `replace` it with `value`, or `clear` it.
 */
export interface EnvRow {
  /** Stable React key; never sent. */
  key: string;
  name: string;
  sensitive: boolean;
  value: string;
  saved: boolean;
  secret: "keep" | "replace" | "clear";
  /**
   * The name a secret was saved under (edit only). Main keeps secrets by name, so a row renamed away from it has no
   * saved value any more and needs the value typed again.
   */
  savedName?: string;
}

export interface AccountDraft {
  displayName: string;
  folder: FolderChoice;
  cli: CliChoice;
  env: EnvRow[];
}

export interface DraftErrors {
  displayName?: string;
  folder?: string;
  cli?: string;
  /** Too many variables. */
  envCount?: string;
  /** By row key. */
  env: Record<string, { name?: string; value?: string }>;
}

export const MAX_ENV_VARS = 64;
const MAX_NAME = 60;
const MAX_PATH = 1024;
const MAX_VALUE = 8192;

let rowSeq = 0;

export function newEnvRow(over: Partial<Omit<EnvRow, "key">> = {}): EnvRow {
  rowSeq += 1;
  return {
    key: `env-${rowSeq}`,
    name: "",
    sensitive: false,
    value: "",
    saved: false,
    secret: "replace",
    ...over,
  };
}

/**
 * A slug valid as an `AccountId` and not in `taken`. The same rule as main's `accountIdFor`
 * (`src/main/account-discovery.ts`), copied because the renderer never imports main code.
 */
export function accountIdFor(displayName: string, taken: Set<string>): string {
  // Windows device names can't name the account's folder or secret files: treat them as taken.
  const isTaken = (id: string): boolean => taken.has(id) || RESERVED_ID.test(id);
  const trim = (s: string): string => s.replace(/^-+|-+$/g, "");
  const slug =
    trim(
      displayName
        .normalize("NFKD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-"),
    ).slice(0, 64) || "account";
  const base = trim(slug);
  if (!isTaken(base)) return base;
  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const candidate = `${trim(base.slice(0, 64 - suffix.length))}${suffix}`;
    if (!isTaken(candidate)) return candidate;
  }
}

const RESERVED_ID = /^(con|prn|aux|nul|com\d|lpt\d)$/;

function folderOf(account: ClaudeAccount): FolderChoice {
  if (account.managedConfigDir) return { kind: "managed" };
  if (account.configDir !== undefined) return { kind: "existing", path: account.configDir };
  return { kind: "inherited" };
}

/**
 * The form's starting draft. A duplicate copies everything except secret values, which must be typed again, and its
 * folder: it gets one made by the app, because two accounts on one folder share one sign-in.
 */
export function draftFor(mode: FormMode, account?: ClaudeAccount): AccountDraft {
  if (mode === "add" || !account) {
    return {
      displayName: "",
      folder: { kind: "managed" },
      cli: { kind: "auto", path: "" },
      env: [],
    };
  }
  const copy = mode === "duplicate";
  return {
    displayName: copy ? `${account.displayName} copy`.slice(0, MAX_NAME) : account.displayName,
    folder: copy ? { kind: "managed" } : folderOf(account),
    cli: account.binaryPath
      ? { kind: "custom", path: account.binaryPath }
      : { kind: "auto", path: "" },
    env: account.env.map((v) => {
      if (!v.sensitive) return newEnvRow({ name: v.name, value: v.value ?? "" });
      const saved = !copy && v.hasSecret === true;
      return newEnvRow({
        name: v.name,
        sensitive: true,
        saved,
        secret: saved ? "keep" : "replace",
        ...(saved ? { savedName: v.name } : {}),
      });
    }),
  };
}

/**
 * A row with a new name. A saved secret renamed away from its saved name loses that value (main finds secrets by
 * name), so it becomes a secret to type again; renamed back, the saved value is kept again.
 */
export function renameEnvRow(row: EnvRow, name: string): EnvRow {
  if (row.savedName === undefined) return { ...row, name };
  if (name === row.savedName) {
    return row.sensitive
      ? { ...row, name, saved: true, secret: "keep", value: "" }
      : { ...row, name, saved: true };
  }
  return {
    ...row,
    name,
    saved: false,
    secret: "replace",
    value: row.saved && row.secret !== "replace" ? "" : row.value,
  };
}

/** The row's saved secret was left behind by a rename. */
export function isRenamedSecret(row: EnvRow): boolean {
  return row.sensitive && row.savedName !== undefined && row.name !== row.savedName;
}

/** A variable name's problem in plain words, or undefined when it may be set on an account. */
export function envNameError(name: string): string | undefined {
  if (name === "") return "Enter a name.";
  if (name.length > 128) return "Keep the name to 128 characters or fewer.";
  if (!EnvVarName.safeParse(name).success) {
    return "Use letters, digits and _ only, and don't start with a digit.";
  }
  const upper = name.toUpperCase();
  if (upper === "CLAUDE_CONFIG_DIR") return "CLAUDE_CONFIG_DIR is set by the Folder field.";
  const denied = isDeniedAccountEnvName(name);
  return denied ? `${denied}.` : undefined;
}

/** A full path: `C:\…`, `\\server\…` or `/…` (main refuses anything else). */
function isFullPath(p: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(p) || p.startsWith("\\\\") || p.startsWith("/");
}

export function validateDraft(draft: AccountDraft): DraftErrors {
  const errors: DraftErrors = { env: {} };
  const name = draft.displayName.trim();
  if (name.length === 0) errors.displayName = "Give the account a name.";
  else if (name.length > MAX_NAME) errors.displayName = "Keep the name to 60 characters or fewer.";

  if (draft.folder.kind === "existing" && !draft.folder.path) errors.folder = "Choose a folder.";

  if (draft.cli.kind === "custom") {
    const p = draft.cli.path.trim();
    if (p === "") errors.cli = "Enter the path to Claude Code, or pick Automatic.";
    else if (p.length > MAX_PATH) errors.cli = "Keep the path to 1024 characters or fewer.";
    else if (!isFullPath(p)) errors.cli = "Enter the full path, like C:\\tools\\claude.exe.";
  }

  if (draft.env.length > MAX_ENV_VARS) {
    errors.envCount = `An account can have up to ${MAX_ENV_VARS} variables. Remove ${draft.env.length - MAX_ENV_VARS}.`;
  }
  const seen = new Map<string, string>();
  for (const row of draft.env) {
    const rowErrors: { name?: string; value?: string } = {};
    const nameError = envNameError(row.name);
    const upper = row.name.toUpperCase();
    if (nameError) rowErrors.name = nameError;
    else if (seen.has(upper)) rowErrors.name = `${seen.get(upper)} is already listed above.`;
    else seen.set(upper, row.name);

    const typing = !row.sensitive || row.secret === "replace";
    if (typing && row.value.length > MAX_VALUE) {
      rowErrors.value = "Keep the value to 8,192 characters or fewer.";
    } else if (row.sensitive && row.secret === "replace" && row.value === "") {
      rowErrors.value = row.saved
        ? "Type the new secret, or keep the saved one."
        : isRenamedSecret(row)
          ? "Enter the value again for the new name."
          : "Enter the secret, or remove this row.";
    }
    if (rowErrors.name || rowErrors.value) errors.env[row.key] = rowErrors;
  }
  return errors;
}

export function hasErrors(errors: DraftErrors): boolean {
  return (
    errors.displayName !== undefined ||
    errors.folder !== undefined ||
    errors.cli !== undefined ||
    errors.envCount !== undefined ||
    Object.keys(errors.env).length > 0
  );
}

function envInput(row: EnvRow): EnvVarInput {
  if (!row.sensitive) return { name: row.name, sensitive: false, value: row.value };
  if (row.secret === "clear") return { name: row.name, sensitive: true, clear: true };
  if (row.secret === "replace" && row.value !== "") {
    return { name: row.name, sensitive: true, value: row.value };
  }
  return { name: row.name, sensitive: true };
}

export type SaveTarget =
  | { mode: "add" | "duplicate"; takenIds: string[] }
  | { mode: "edit"; id: string; enabled: boolean; takenIds: string[] };

/** The `upsert` payload. Add and duplicate get a new id from the name; edit keeps the id and on/off. */
export function draftToInput(draft: AccountDraft, target: SaveTarget): ClaudeAccountInput {
  const displayName = draft.displayName.trim();
  const id =
    target.mode === "edit" ? target.id : accountIdFor(displayName, new Set(target.takenIds));
  const binaryPath = draft.cli.kind === "custom" ? draft.cli.path.trim() : undefined;
  const configDir = draft.folder.kind === "existing" ? draft.folder.path : undefined;
  return {
    id,
    driver: "claude",
    displayName,
    enabled: target.mode === "edit" ? target.enabled : true,
    ...(binaryPath ? { binaryPath } : {}),
    ...(configDir ? { configDir } : {}),
    managedConfigDir: draft.folder.kind === "managed",
    env: draft.env.map(envInput),
  };
}

/* ------------------------------------------------------------------------------------- found folders */

function folderKey(p: string): string {
  const trimmed = p.replace(/[\\/]+$/, "");
  const windows = /^[A-Za-z]:[\\/]/.test(p) || p.startsWith("\\\\");
  return windows ? trimmed.replace(/\//g, "\\").toLowerCase() : trimmed;
}

/** Main's flag, or an account added since the scan already uses this folder. */
export function isCandidateAdded(candidate: AccountCandidate, accounts: ClaudeAccount[]): boolean {
  if (candidate.alreadyAdded) return true;
  const key = folderKey(candidate.configDir);
  return accounts.some((a) => a.configDir !== undefined && folderKey(a.configDir) === key);
}

/** A found folder as a new external account (the app never deletes it), named as discovery named it. */
export function candidateInput(
  candidate: AccountCandidate,
  takenIds: string[],
): ClaudeAccountInput {
  const displayName = candidate.displayName.trim().slice(0, MAX_NAME) || "Claude";
  return {
    id: accountIdFor(displayName, new Set(takenIds)),
    driver: "claude",
    displayName,
    enabled: true,
    configDir: candidate.configDir,
    managedConfigDir: false,
    env: [],
  };
}
