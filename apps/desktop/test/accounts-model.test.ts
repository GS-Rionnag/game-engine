import type { AccountStatus, ClaudeAccount, SignInProgress } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import {
  accountCardView,
  accountsSummary,
  applySignInProgress,
  beginSignIn,
  beginSignInCancel,
  describeAccountStatus,
  isSignInPending,
  maskEmail,
  plainError,
  planLabel,
  removeCopy,
  type SignInState,
  safeSignInUrl,
  signInCopy,
  signOutCopy,
  withEnabled,
} from "../src/renderer/screens/Settings/accounts/accounts-model";

const account = (over: Partial<ClaudeAccount> = {}): ClaudeAccount => ({
  id: "claude-work",
  driver: "claude",
  displayName: "Claude Work",
  enabled: true,
  configDir: "C:\\Users\\me\\.claude_work",
  managedConfigDir: false,
  env: [],
  ...over,
});

const status = (over: Partial<AccountStatus> = {}): AccountStatus => ({
  installed: true,
  version: "2.1.330",
  path: "C:\\Tools\\claude.exe",
  loggedIn: true,
  email: "owner@example.com",
  orgName: "Example Labs",
  plan: "max",
  checkedAt: 1,
  ...over,
});

describe("maskEmail", () => {
  it("keeps the first letter of the name and the domain, and the last label", () => {
    expect(maskEmail("owner@example.com")).toBe("g•••@f•••.com");
    expect(maskEmail("a@b.co.uk")).toBe("a•••@b•••.uk");
  });
  it("never shows more than one letter when the shape is odd", () => {
    expect(maskEmail("noatsign")).toBe("n•••");
    expect(maskEmail("me@localhost")).toBe("m•••@l•••");
    expect(maskEmail("")).toBe("");
  });
});

describe("describeAccountStatus", () => {
  it("is off without a check when the account is turned off", () => {
    expect(describeAccountStatus(false, status())).toMatchObject({ cue: "off", label: "Off" });
  });
  it("is checking until an answer arrives", () => {
    expect(describeAccountStatus(true, "checking")).toMatchObject({
      cue: "standby",
      label: "Checking…",
    });
    expect(describeAccountStatus(true, undefined).label).toBe("Checking…");
  });
  it("names a missing CLI before anything else", () => {
    const v = describeAccountStatus(true, status({ installed: false, loggedIn: undefined }));
    expect(v).toMatchObject({ cue: "error", label: "CLI missing" });
    expect(v.detail).toMatch(/Claude Code/);
  });
  it("shows a check error in plain words", () => {
    const v = describeAccountStatus(true, status({ loggedIn: undefined, error: "Timed out" }));
    expect(v).toMatchObject({ cue: "error", label: "Couldn't check", detail: "Timed out" });
  });
  it("is go when signed in and off when signed out", () => {
    expect(describeAccountStatus(true, status())).toMatchObject({ cue: "go", label: "Signed in" });
    expect(describeAccountStatus(true, status({ loggedIn: false }))).toMatchObject({
      cue: "off",
      label: "Signed out",
    });
  });
});

describe("planLabel", () => {
  it("turns the CLI's plan id into words", () => {
    expect(planLabel("max")).toBe("Max plan");
    expect(planLabel("claude_pro")).toBe("Claude pro plan");
    expect(planLabel("Team plan")).toBe("Team plan");
    expect(planLabel(undefined)).toBeUndefined();
    expect(planLabel("  ")).toBeUndefined();
  });
});

describe("accountCardView", () => {
  it("builds a signed-in default card", () => {
    const v = accountCardView(account(), status(), true);
    expect(v).toMatchObject({
      id: "claude-work",
      name: "Claude Work",
      isDefault: true,
      enabled: true,
      checking: false,
      canSetDefault: false,
      plan: "Max plan",
      org: "Example Labs",
      email: "owner@example.com",
      emailMasked: "g•••@f•••.com",
      cliLabel: "Claude Code 2.1.330",
      cliPath: "C:\\Tools\\claude.exe",
      folder: { kind: "external", label: "C:\\Users\\me\\.claude_work" },
    });
  });
  it("says Claude's default folder when the account inherits it", () => {
    const v = accountCardView(account({ configDir: undefined }), status(), false);
    expect(v.folder).toEqual({ kind: "inherited", label: "Claude's default folder" });
    expect(v.canSetDefault).toBe(true);
  });
  it("marks an app-made folder as managed", () => {
    const v = accountCardView(account({ managedConfigDir: true }), status(), false);
    expect(v.folder.kind).toBe("managed");
  });
  it("hides account details while checking and never offers default on a disabled card", () => {
    const checking = accountCardView(account(), "checking", false);
    expect(checking).toMatchObject({ checking: true, cliLabel: "Checking…" });
    expect(checking.email).toBeUndefined();
    const off = accountCardView(account({ enabled: false }), undefined, false);
    expect(off).toMatchObject({ canSetDefault: false, checking: false });
    expect(off.status.label).toBe("Off");
  });
  it("reports a missing CLI and falls back to the account's own CLI path", () => {
    const v = accountCardView(
      account({ binaryPath: "D:\\claude.exe" }),
      status({ installed: false, path: undefined, version: undefined, loggedIn: undefined }),
      false,
    );
    expect(v).toMatchObject({ cliLabel: "Not found", cliPath: "D:\\claude.exe" });
  });
  it("drops sign-in details when signed out", () => {
    const v = accountCardView(account(), status({ loggedIn: false }), false);
    expect(v.email).toBeUndefined();
    expect(v.plan).toBeUndefined();
  });
});

describe("removeCopy", () => {
  const view = (over: Partial<ClaudeAccount> = {}, isDefault = false) =>
    accountCardView(account(over), status(), isDefault);

  it("offers to delete a managed folder, off by default in the copy", () => {
    const keep = removeCopy(view({ managedConfigDir: true }), false);
    expect(keep.offerDelete).toBe(true);
    expect(keep.body).toMatch(/stays on disk/);
    expect(keep.confirmLabel).toBe("Remove account");
    const del = removeCopy(view({ managedConfigDir: true }), true);
    expect(del.body).toMatch(/deleted/);
    expect(del.confirmLabel).toBe("Remove and delete folder");
  });
  it("never offers to delete an external or inherited folder", () => {
    const ext = removeCopy(view(), true);
    expect(ext.offerDelete).toBe(false);
    expect(ext.body).toMatch(/folder stays on disk/);
    expect(ext.confirmLabel).toBe("Remove account");
    const inh = removeCopy(view({ configDir: undefined }), false);
    expect(inh.body).toMatch(/Claude's default folder stays on disk/);
  });
  it("says another account takes over when the default goes", () => {
    expect(removeCopy(view({}, true), false).body).toMatch(/becomes the default/);
    expect(removeCopy(view({}, false), false).body).not.toMatch(/default\./);
  });
});

describe("plainError", () => {
  it("strips Electron's IPC wrapper", () => {
    expect(
      plainError(
        new Error(
          "Error invoking remote method 'ce:accounts:set-default': Error: Turn Claude Work on before making it the default",
        ),
      ),
    ).toBe("Turn Claude Work on before making it the default");
  });
  it("falls back to a generic sentence", () => {
    expect(plainError(undefined)).toBe("Something went wrong. Try again.");
    expect(plainError(new Error(""))).toBe("Something went wrong. Try again.");
  });
});

describe("withEnabled", () => {
  it("turns a listed account into an upsert payload that keeps saved secrets", () => {
    const input = withEnabled(
      account({
        env: [
          { name: "FOO", sensitive: false, value: "bar" },
          { name: "ANTHROPIC_API_KEY", sensitive: true, hasSecret: true },
        ],
      }),
      false,
    );
    expect(input.enabled).toBe(false);
    expect(input.env).toEqual([
      { name: "FOO", sensitive: false, value: "bar" },
      { name: "ANTHROPIC_API_KEY", sensitive: true },
    ]);
  });
});

describe("accountsSummary", () => {
  const work = account();
  const lab = account({ id: "claude-lab", displayName: "Claude Lab" });
  const off = account({ id: "claude-off", enabled: false });

  it("says checking until every turned-on account has answered", () => {
    expect(accountsSummary([work, lab], { [work.id]: status(), [lab.id]: "checking" })).toBe(
      "2 accounts · checking…",
    );
  });
  it("counts signed in, problems and off accounts", () => {
    expect(
      accountsSummary([work, lab, off], {
        [work.id]: status(),
        [lab.id]: status({ installed: false }),
      }),
    ).toBe("3 accounts · 1 signed in · 1 needs attention · 1 off");
    expect(accountsSummary([work], { [work.id]: status({ loggedIn: false }) })).toBe(
      "1 account · 0 signed in",
    );
    expect(accountsSummary([off], {})).toBe("1 account · 1 off");
  });
});

describe("safeSignInUrl", () => {
  it("keeps https links on Claude's and Anthropic's sign-in hosts", () => {
    expect(safeSignInUrl("https://claude.ai/oauth/example?code=1")).toBe(
      "https://claude.ai/oauth/example?code=1",
    );
    expect(safeSignInUrl("https://claude.com/cai/oauth")).toBeDefined();
    expect(safeSignInUrl("https://platform.claude.com/oauth")).toBeDefined();
    expect(safeSignInUrl("https://console.anthropic.com/oauth")).toBeDefined();
  });
  it("drops anything else", () => {
    expect(safeSignInUrl(undefined)).toBeUndefined();
    expect(safeSignInUrl("http://claude.ai/oauth")).toBeUndefined();
    expect(safeSignInUrl("https://evil.example/claude.ai")).toBeUndefined();
    expect(safeSignInUrl("https://claude.ai.evil.example/")).toBeUndefined();
    expect(safeSignInUrl("https://notanthropic.com/")).toBeUndefined();
    expect(safeSignInUrl("https://anthropic.com.evil.example/")).toBeUndefined();
    expect(safeSignInUrl("javascript:alert(1)")).toBeUndefined();
    expect(safeSignInUrl("not a url")).toBeUndefined();
  });
});

describe("sign-in state machine", () => {
  const URL = "https://claude.ai/oauth/example";
  const p = (
    state: SignInProgress["state"],
    over: Partial<SignInProgress> = {},
  ): SignInProgress => ({ id: "claude-work", state, ...over });
  const waiting: SignInState = { phase: "waiting", method: "claudeai", url: URL };

  it("starts once: a second start while pending is refused", () => {
    const first = beginSignIn(undefined, "console");
    expect(first).toEqual({ phase: "starting", method: "console" });
    expect(first && beginSignIn(first, "claudeai")).toBeUndefined();
    expect(beginSignIn(waiting, "claudeai")).toBeUndefined();
    expect(beginSignIn({ phase: "canceling" }, "claudeai")).toBeUndefined();
    // a failed attempt can be tried again
    expect(beginSignIn({ phase: "failed", method: "sso", error: "x" }, "sso")).toEqual({
      phase: "starting",
      method: "sso",
    });
  });

  it("knows which phases are pending", () => {
    expect(isSignInPending(undefined)).toBe(false);
    expect(isSignInPending({ phase: "starting" })).toBe(true);
    expect(isSignInPending(waiting)).toBe(true);
    expect(isSignInPending({ phase: "canceling" })).toBe(true);
    expect(isSignInPending({ phase: "failed", error: "x" })).toBe(false);
  });

  it("starting → waiting keeps the method and shows a safe URL", () => {
    const step = applySignInProgress(
      { phase: "starting", method: "sso" },
      p("waiting-for-browser", { url: URL }),
    );
    expect(step).toEqual({
      next: { phase: "waiting", method: "sso", url: URL },
      recheck: false,
      signedIn: false,
    });
  });

  it("waiting without a URL, or with an unsafe one, shows none", () => {
    expect(applySignInProgress({ phase: "starting" }, p("waiting-for-browser")).next).toEqual({
      phase: "waiting",
    });
    const unsafe = p("waiting-for-browser", { url: "https://evil.example/" });
    expect(applySignInProgress({ phase: "starting" }, unsafe).next).toEqual({ phase: "waiting" });
  });

  it("adopts progress for a sign-in this screen didn't start (Settings reopened)", () => {
    expect(applySignInProgress(undefined, p("waiting-for-browser", { url: URL })).next).toEqual({
      phase: "waiting",
      url: URL,
    });
  });

  it("signed in: clears everything (the URL too) and asks for a re-check", () => {
    expect(applySignInProgress(waiting, p("signed-in"))).toEqual({
      next: undefined,
      recheck: true,
      signedIn: true,
    });
    expect(applySignInProgress(undefined, p("signed-in")).recheck).toBe(true);
  });

  it("failed: plain error, URL dropped, method kept for Try again", () => {
    const step = applySignInProgress(
      waiting,
      p("failed", { error: "The browser sign-in timed out." }),
    );
    expect(step.next).toEqual({
      phase: "failed",
      method: "claudeai",
      error: "The browser sign-in timed out.",
    });
    expect(step.recheck).toBe(false);
    expect(applySignInProgress(waiting, p("failed")).next?.error).toBe("Sign-in didn't finish.");
  });

  it("canceled: back to nothing, quietly", () => {
    expect(applySignInProgress(waiting, p("canceled"))).toEqual({
      next: undefined,
      recheck: false,
      signedIn: false,
    });
  });

  it("canceling: drops the URL, ignores late progress; the killed CLI's failure counts as canceled", () => {
    const canceling = beginSignInCancel(waiting);
    expect(canceling).toEqual({ phase: "canceling", method: "claudeai" });
    expect(beginSignInCancel(undefined)).toBeUndefined();
    expect(beginSignInCancel({ phase: "failed", error: "x" })).toEqual({
      phase: "failed",
      error: "x",
    });
    expect(applySignInProgress(canceling, p("waiting-for-browser", { url: URL })).next).toEqual(
      canceling,
    );
    expect(applySignInProgress(canceling, p("failed", { error: "exit 1" })).next).toBeUndefined();
    expect(applySignInProgress(canceling, p("signed-in")).signedIn).toBe(true);
  });

  it("never keeps a URL outside the waiting phase", () => {
    const states: SignInProgress["state"][] = ["starting", "signed-in", "failed", "canceled"];
    for (const state of states) {
      expect(applySignInProgress(waiting, p(state, { url: URL })).next?.url).toBeUndefined();
    }
  });
});

describe("accountCardView: sign-in and sign-out", () => {
  const work = account();
  it("offers Sign in on a signed-out account with the CLI installed", () => {
    expect(accountCardView(work, status({ loggedIn: false }), false).auth).toEqual({
      action: "sign-in",
    });
  });
  it("offers Sign out on a signed-in account", () => {
    expect(accountCardView(work, status(), false).auth).toEqual({ action: "sign-out" });
  });
  it("offers nothing while checking, with the CLI missing, or when the check failed", () => {
    expect(accountCardView(work, "checking", false).auth).toEqual({});
    expect(accountCardView(work, undefined, false).auth).toEqual({});
    expect(accountCardView(work, status({ installed: false }), false).auth).toEqual({});
    expect(accountCardView(work, status({ error: "timed out" }), false).auth).toEqual({});
  });
  it("says why a turned-off account can't sign in", () => {
    expect(accountCardView({ ...work, enabled: false }, undefined, false).auth).toEqual({
      action: "sign-in",
      blocked: "Turn this account on to sign in.",
    });
  });
  it("while pending: no actions, progress shown, status reads Signing in…", () => {
    const view = accountCardView(work, status({ loggedIn: false }), false, {
      phase: "waiting",
      url: "https://claude.ai/oauth/example",
    });
    expect(view.auth).toEqual({
      progress: { phase: "waiting", url: "https://claude.ai/oauth/example" },
    });
    expect(view.status).toEqual({ cue: "standby", label: "Signing in…" });
  });
  it("after a failure: Try again with the error", () => {
    const view = accountCardView(work, status({ loggedIn: false }), false, {
      phase: "failed",
      method: "sso",
      error: "SSO isn't set up for this organisation.",
    });
    expect(view.auth).toEqual({
      action: "retry",
      method: "sso",
      error: "SSO isn't set up for this organisation.",
    });
  });
  it("the on/off switch is blocked, with why, while a sign-in is pending (not after it failed)", () => {
    const signedOut = status({ loggedIn: false });
    for (const phase of ["starting", "waiting", "canceling"] as const) {
      expect(accountCardView(work, signedOut, false, { phase }).toggleBlocked).toBe(
        "Finish or cancel signing in first.",
      );
    }
    expect(accountCardView(work, signedOut, false).toggleBlocked).toBeUndefined();
    expect(
      accountCardView(work, signedOut, false, { phase: "failed", error: "x" }).toggleBlocked,
    ).toBeUndefined();
  });
  it("a pending sign-in on a turned-off account still shows its progress (and Cancel)", () => {
    const view = accountCardView({ ...work, enabled: false }, undefined, false, {
      phase: "waiting",
    });
    expect(view.auth).toEqual({ progress: { phase: "waiting" } });
    expect(view.toggleBlocked).toBe("Finish or cancel signing in first.");
  });
  it("a stale failure is dropped once the account is signed in", () => {
    expect(accountCardView(work, status(), false, { phase: "failed", error: "x" }).auth).toEqual({
      action: "sign-out",
    });
  });
});

describe("sign-in copy", () => {
  it("says what is happening in plain words", () => {
    expect(signInCopy("starting", false).title).toBe("Starting…");
    expect(signInCopy("waiting", true)).toEqual({
      title: "Waiting for your browser…",
      body: "Finish signing in there. If no browser window opened, copy this link into one.",
    });
    expect(signInCopy("waiting", false).body).toBe(
      "Finish signing in in the browser window that opened.",
    );
    expect(signInCopy("canceling", false).title).toBe("Canceling…");
  });
  it("the sign-out confirm says what it means", () => {
    expect(signOutCopy("Claude Work")).toEqual({
      title: "Sign out of Claude Work?",
      body: "You'll need to sign in again to use this account.",
    });
  });
});
