import type {
  AccountStatus,
  ClaudeAccount,
  ClaudeAccountInput,
  SignInMethod,
  SignInProgress,
} from "@ce/contracts";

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
  auth: AccountAuthView;
  /** Why the on/off switch can't be used: a sign-in is running (turning off would strand the waiting CLI). */
  toggleBlocked?: string;
}

/** The card's sign-in area: one action (maybe blocked, with why), or the progress of a running sign-in. */
export interface AccountAuthView {
  action?: "sign-in" | "retry" | "sign-out";
  /** Why Sign in can't be used right now (shown next to the disabled button). */
  blocked?: string;
  /** The method of the failed attempt that Try again repeats. */
  method?: SignInMethod;
  /** The failed attempt, in plain words. */
  error?: string;
  progress?: { phase: SignInPendingPhase; url?: string };
}

/* ---------------------------------------------------------------- sign-in state machine (M10 WO10.4c) */

type SignInPendingPhase = "starting" | "waiting" | "canceling";

/**
 * One account's sign-in as this screen knows it. Pending phases show the progress panel; `failed` keeps the error
 * for Try again. Signed in and canceled leave no state. The URL lives only in `waiting` (it can carry sign-in
 * secrets): every other phase drops it.
 */
export interface SignInState {
  phase: SignInPendingPhase | "failed";
  method?: SignInMethod;
  url?: string;
  error?: string;
}

const SIGN_IN_HOSTS = new Set(["claude.ai", "claude.com", "platform.claude.com"]);

/** The CLI's manual sign-in link, only when it is https on a Claude or Anthropic host; anything else is dropped. */
export function safeSignInUrl(url: string | undefined): string | undefined {
  if (!url) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password) return undefined;
  const host = parsed.hostname.toLowerCase();
  return SIGN_IN_HOSTS.has(host) || host.endsWith(".anthropic.com") ? url : undefined;
}

export function isSignInPending(state: SignInState | undefined): boolean {
  return state !== undefined && state.phase !== "failed";
}

/** The state for a new sign-in, or `undefined` when one is already running (one per account at a time). */
export function beginSignIn(
  current: SignInState | undefined,
  method: SignInMethod,
): SignInState | undefined {
  return isSignInPending(current) ? undefined : { phase: "starting", method };
}

/** Cancel asked: wait for main's "canceled", without the link. Nothing pending → unchanged. */
export function beginSignInCancel(current: SignInState | undefined): SignInState | undefined {
  if (!current || !isSignInPending(current)) return current;
  return { phase: "canceling", ...(current.method ? { method: current.method } : {}) };
}

export interface SignInStep {
  next: SignInState | undefined;
  /** Ask main for the account's status now. */
  recheck: boolean;
  /** The sign-in just finished: the card plays its flip once the check lands. */
  signedIn: boolean;
}

/** Applies one progress message from main to an account's sign-in state. */
export function applySignInProgress(
  current: SignInState | undefined,
  progress: SignInProgress,
): SignInStep {
  const method = current?.method ? { method: current.method } : {};
  const step = (next: SignInState | undefined, recheck = false, signedIn = false) => ({
    next,
    recheck,
    signedIn,
  });
  if (progress.state === "signed-in") return step(undefined, true, true);
  if (progress.state === "canceled") return step(undefined);
  if (current?.phase === "canceling") {
    // The killed CLI exits 1, which may arrive as a failure: the user asked to stop, so it ends quietly.
    return step(progress.state === "failed" ? undefined : current);
  }
  if (progress.state === "failed") {
    return step({ phase: "failed", ...method, error: progress.error?.trim() || SIGN_IN_FAILED });
  }
  if (progress.state === "starting") return step({ phase: "starting", ...method });
  const url = safeSignInUrl(progress.url);
  return step({ phase: "waiting", ...method, ...(url ? { url } : {}) });
}

const SIGN_IN_FAILED = "Sign-in didn't finish.";

export function signInCopy(
  phase: SignInPendingPhase,
  hasUrl: boolean,
): { title: string; body?: string } {
  if (phase === "starting")
    return { title: "Starting…", body: "Opening Claude's sign-in page in your browser." };
  if (phase === "canceling") return { title: "Canceling…" };
  return {
    title: "Waiting for your browser…",
    body: hasUrl
      ? "Finish signing in there. If no browser window opened, copy this link into one."
      : "Finish signing in in the browser window that opened.",
  };
}

export const SIGN_IN_METHODS: Record<SignInMethod, string> = {
  claudeai: "Claude subscription",
  console: "Anthropic Console",
  sso: "Single sign-on (SSO)",
};

export function signOutCopy(name: string): { title: string; body: string } {
  return {
    title: `Sign out of ${name}?`,
    body: "You'll need to sign in again to use this account.",
  };
}

const MASK = "•••";

/** `owner@example.com` → `o•••@e•••.com`: one letter of the name and of the domain, then the last label. */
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

/** Which sign-in control the card shows, and the progress panel while a sign-in runs. */
function authOf(
  enabled: boolean,
  answer: AccountStatus | undefined,
  signIn: SignInState | undefined,
): AccountAuthView {
  // A running sign-in comes first, even on a turned-off account: its panel holds the only Cancel.
  if (signIn && signIn.phase !== "failed") {
    return { progress: { phase: signIn.phase, ...(signIn.url ? { url: signIn.url } : {}) } };
  }
  if (!enabled) return { action: "sign-in", blocked: "Turn this account on to sign in." };
  // No answer yet, the CLI missing or a failed check: Refresh (and the detail line) cover those.
  if (!answer?.installed || answer.error) return {};
  if (answer.loggedIn) return { action: "sign-out" };
  if (signIn?.phase === "failed") {
    return {
      action: "retry",
      ...(signIn.method ? { method: signIn.method } : {}),
      ...(signIn.error ? { error: signIn.error } : {}),
    };
  }
  return { action: "sign-in" };
}

export function accountCardView(
  account: ClaudeAccount,
  check: AccountCheck,
  isDefault: boolean,
  signIn?: SignInState,
): AccountCardView {
  const checking = account.enabled && (check === undefined || check === "checking");
  const answer = account.enabled && typeof check === "object" ? check : undefined;
  // Sign-in details only describe a signed-in account; a signed-out check may carry stale fields.
  const signedIn = answer?.installed && !answer.error && answer.loggedIn ? answer : undefined;
  const plan = planLabel(signedIn?.plan);
  const auth = authOf(account.enabled, answer, signIn);
  return {
    id: account.id,
    name: account.displayName,
    isDefault,
    enabled: account.enabled,
    checking,
    canSetDefault: account.enabled && !isDefault,
    status: auth.progress
      ? { cue: "standby", label: "Signing in…" }
      : describeAccountStatus(account.enabled, check),
    auth,
    ...(auth.progress ? { toggleBlocked: "Finish or cancel signing in first." } : {}),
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
