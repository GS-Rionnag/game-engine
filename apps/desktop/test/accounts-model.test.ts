import type { AccountStatus, ClaudeAccount } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import {
  accountCardView,
  accountsSummary,
  describeAccountStatus,
  maskEmail,
  plainError,
  planLabel,
  removeCopy,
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
