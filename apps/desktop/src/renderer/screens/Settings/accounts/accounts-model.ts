import type { AccountStatus, ClaudeAccount, ClaudeAccountInput } from "@ce/contracts";

/** The cue light's states (CueLight's `CueState`; kept here so this module stays free of .tsx for Node tests). */
type CueState = "off" | "standby" | "go" | "clear" | "error";

/** A card's live check: an answer, still checking, or not asked yet. */
export type AccountCheck = AccountStatus | "checking" | undefined;

export interface StatusView {
  cue: CueState;
  /** Short state word paired with the cue light (DESIGN.md 5: colour is never the only signal). */
  label: string;
  /** A sentence that explains a problem or the off state. */
  detail?: string;
}

type FolderKind = "managed" | "external" | "inherited";

export interface AccountCardView {
  id: string;
  name: string;
  isDefault: boolean;
  enabled: boolean;
  checking: boolean;
  /** Set as default: only on a turned-on account that isn't already the default. */
  canSetDefault: boolean;
  status: StatusView;
  plan?: string;
  org?: string;
  email?: string;
  emailMasked?: string;
  cliLabel: string;
  cliPath?: string;
  folder: { kind: FolderKind; label: string };
}

const MASK = "•••";

/** `owner@example.com` → `g•••@f•••.com`: one letter of the name and of the domain, then the last label. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf("@");
  if (at < 0) return email ? `${email[0]}${MASK}` : "";
  const name = email.slice(0, at);
  const domain = email.slice(at + 1);
  const dot = domain.lastIndexOf(".");
  const tld = dot > 0 ? domain.slice(dot) : "";
  return `${name[0] ?? ""}${MASK}@${domain[0] ?? ""}${MASK}${tld}`;
}

export function describeAccountStatus(enabled: boolean, check: AccountCheck): StatusView {
  if (!enabled) {
    return {
      cue: "off",
      label: "Off",
      detail: "Builds won't use this account until you turn it on.",
    };
  }
  if (check === undefined || check === "checking") return { cue: "standby", label: "Checking…" };
  if (!check.installed) {
    return {
      cue: "error",
      label: "CLI missing",
      detail: check.error ?? "Claude Code wasn't found on this computer.",
    };
  }
  if (check.error) return { cue: "error", label: "Couldn't check", detail: check.error };
  if (check.loggedIn) return { cue: "go", label: "Signed in" };
  return { cue: "off", label: "Signed out" };
}

/** The section's one live summary: "3 accounts · 1 signed in · 1 needs attention", or "· checking…" meanwhile. */
export function accountsSummary(
  accounts: ClaudeAccount[],
  checks: Record<string, AccountCheck>,
): string {
  const parts = [accounts.length === 1 ? "1 account" : `${accounts.length} accounts`];
  const on = accounts.filter((a) => a.enabled);
  const cues = on.map((a) => describeAccountStatus(true, checks[a.id]).cue);
  if (cues.includes("standby")) parts.push("checking…");
  else if (on.length > 0) {
    parts.push(`${cues.filter((c) => c === "go").length} signed in`);
    const problems = cues.filter((c) => c === "error").length;
    if (problems > 0)
      parts.push(problems === 1 ? "1 needs attention" : `${problems} need attention`);
  }
  const off = accounts.length - on.length;
  if (off > 0) parts.push(`${off} off`);
  return parts.join(" · ");
}

/** The CLI's plan id in words: `max` → "Max plan". */
export function planLabel(plan: string | undefined): string | undefined {
  const words = plan?.replace(/[_-]+/g, " ").trim();
  if (!words) return undefined;
  const sentence = words[0]?.toUpperCase() + words.slice(1);
  return /\bplan\b/i.test(sentence) ? sentence : `${sentence} plan`;
}

function folderOf(account: ClaudeAccount): AccountCardView["folder"] {
  if (account.configDir === undefined)
    return { kind: "inherited", label: "Claude's default folder" };
  return { kind: account.managedConfigDir ? "managed" : "external", label: account.configDir };
}

function cliOf(
  account: ClaudeAccount,
  check: AccountCheck,
): Pick<AccountCardView, "cliLabel" | "cliPath"> {
  const own = account.binaryPath;
  const at = (cliPath: string | undefined) => (cliPath !== undefined ? { cliPath } : {});
  if (!account.enabled) return { cliLabel: "Not checked while off", ...at(own) };
  if (check === undefined || check === "checking") return { cliLabel: "Checking…", ...at(own) };
  if (!check.installed) return { cliLabel: "Not found", ...at(check.path ?? own) };
  const cliLabel = check.version ? `Claude Code ${check.version}` : "Claude Code";
  return { cliLabel, ...at(check.path ?? own) };
}

export function accountCardView(
  account: ClaudeAccount,
  check: AccountCheck,
  isDefault: boolean,
): AccountCardView {
  const checking = account.enabled && (check === undefined || check === "checking");
  const answer = account.enabled && typeof check === "object" ? check : undefined;
  // Sign-in details only describe a signed-in account; a signed-out check may carry stale fields.
  const signedIn = answer?.installed && !answer.error && answer.loggedIn ? answer : undefined;
  const plan = planLabel(signedIn?.plan);
  return {
    id: account.id,
    name: account.displayName,
    isDefault,
    enabled: account.enabled,
    checking,
    canSetDefault: account.enabled && !isDefault,
    status: describeAccountStatus(account.enabled, check),
    ...(plan !== undefined ? { plan } : {}),
    ...(signedIn?.orgName ? { org: signedIn.orgName } : {}),
    ...(signedIn?.email ? { email: signedIn.email, emailMasked: maskEmail(signedIn.email) } : {}),
    ...cliOf(account, check),
    folder: folderOf(account),
  };
}

export interface RemoveCopy {
  title: string;
  body: string;
  /** Only a folder the app made may be deleted (an external one never is). */
  offerDelete: boolean;
  confirmLabel: string;
}

export function removeCopy(
  view: Pick<AccountCardView, "name" | "folder" | "isDefault">,
  deleteFolder: boolean,
): RemoveCopy {
  const managed = view.folder.kind === "managed";
  const remove = managed && deleteFolder;
  let body: string;
  if (managed) {
    body = remove
      ? "Its folder and the sign-in saved in it are deleted too."
      : "The app forgets it. Its folder stays on disk, so you can add it again later.";
  } else if (view.folder.kind === "inherited") {
    body = "The app forgets it. Claude's default folder stays on disk.";
  } else {
    body = "The app forgets it. The folder stays on disk and nothing in it is touched.";
  }
  if (view.isDefault) body += " Another turned-on account becomes the default.";
  return {
    title: `Remove ${view.name}?`,
    body,
    offerDelete: managed,
    confirmLabel: remove ? "Remove and delete folder" : "Remove account",
  };
}

const IPC_PREFIX = /^Error invoking remote method '[^']*': /;

/** A rejected IPC call in plain words, without Electron's wrapper. */
export function plainError(error: unknown): string {
  const raw = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  const text = raw
    .replace(IPC_PREFIX, "")
    .replace(/^(\w*Error): /, "")
    .trim();
  return text || "Something went wrong. Try again.";
}

/** The upsert payload for turning an account on or off. Secret values are never listed, so they are kept. */
export function withEnabled(account: ClaudeAccount, enabled: boolean): ClaudeAccountInput {
  return {
    ...account,
    enabled,
    env: account.env.map(({ name, sensitive, value }) =>
      value !== undefined && !sensitive ? { name, sensitive, value } : { name, sensitive },
    ),
  };
}
