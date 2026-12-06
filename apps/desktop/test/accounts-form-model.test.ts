import { type AccountCandidate, type ClaudeAccount, ClaudeAccountInput } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import {
  type AccountDraft,
  accountIdFor,
  candidateInput,
  draftFor,
  draftToInput,
  envNameError,
  hasErrors,
  isCandidateAdded,
  MAX_ENV_VARS,
  newEnvRow,
  renameEnvRow,
  validateDraft,
} from "../src/renderer/screens/Settings/accounts/accounts-form-model";

const account = (over: Partial<ClaudeAccount> = {}): ClaudeAccount => ({
  id: "claude-work",
  driver: "claude",
  displayName: "Claude Work",
  enabled: true,
  configDir: "C:\\Users\\me\\.claude_work",
  managedConfigDir: false,
  env: [
    { name: "ANTHROPIC_BASE_URL", sensitive: false, value: "https://example.test" },
    { name: "ANTHROPIC_API_KEY", sensitive: true, hasSecret: true },
  ],
  ...over,
});

const add = (over: Partial<AccountDraft> = {}): AccountDraft => ({ ...draftFor("add"), ...over });

describe("accountIdFor (same rule as main's account discovery)", () => {
  it("slugs the display name", () => {
    expect(accountIdFor("Claude Work", new Set())).toBe("claude-work");
    expect(accountIdFor("  Café  Lab!! ", new Set())).toBe("cafe-lab");
  });
  it("falls back to 'account' when nothing is left", () => {
    expect(accountIdFor("—", new Set())).toBe("account");
  });
  it("adds the first free -n suffix", () => {
    expect(accountIdFor("Claude Work", new Set(["claude-work"]))).toBe("claude-work-2");
    expect(accountIdFor("Claude Work", new Set(["claude-work", "claude-work-2"]))).toBe(
      "claude-work-3",
    );
  });
  it("never yields a Windows device name", () => {
    expect(accountIdFor("Con", new Set())).toBe("con-2");
    expect(accountIdFor("NUL", new Set())).toBe("nul-2");
    expect(accountIdFor("Aux", new Set(["aux-2"]))).toBe("aux-3");
    expect(accountIdFor("COM1", new Set())).toBe("com1-2");
    expect(accountIdFor("lpt9", new Set())).toBe("lpt9-2");
    expect(accountIdFor("prn", new Set())).toBe("prn-2");
    expect(accountIdFor("Console", new Set())).toBe("console");
  });
  it("stays within 64 characters with a suffix", () => {
    const long = "a".repeat(80);
    const first = accountIdFor(long, new Set());
    expect(first).toHaveLength(64);
    const second = accountIdFor(long, new Set([first]));
    expect(second).toHaveLength(64);
    expect(second.endsWith("-2")).toBe(true);
  });
});

describe("draftFor", () => {
  it("starts an add with a managed folder, automatic CLI and no variables", () => {
    expect(draftFor("add")).toMatchObject({
      displayName: "",
      folder: { kind: "managed" },
      cli: { kind: "auto", path: "" },
      env: [],
    });
  });
  it("edits with everything kept and secrets marked as saved", () => {
    const d = draftFor("edit", account({ binaryPath: "D:\\claude.exe" }));
    expect(d.displayName).toBe("Claude Work");
    expect(d.folder).toEqual({ kind: "existing", path: "C:\\Users\\me\\.claude_work" });
    expect(d.cli).toEqual({ kind: "custom", path: "D:\\claude.exe" });
    expect(d.env.map(({ key: _k, ...r }) => r)).toEqual([
      {
        name: "ANTHROPIC_BASE_URL",
        sensitive: false,
        value: "https://example.test",
        saved: false,
        secret: "replace",
      },
      {
        name: "ANTHROPIC_API_KEY",
        sensitive: true,
        value: "",
        saved: true,
        secret: "keep",
        savedName: "ANTHROPIC_API_KEY",
      },
    ]);
  });
  it("keeps a managed or inherited folder kind", () => {
    expect(draftFor("edit", account({ managedConfigDir: true })).folder).toEqual({
      kind: "managed",
    });
    const { configDir: _c, ...inherited } = account();
    expect(draftFor("edit", inherited).folder).toEqual({ kind: "inherited" });
  });
  it("duplicates onto a folder made by the app, so the copy never shares a sign-in", () => {
    expect(draftFor("duplicate", account()).folder).toEqual({ kind: "managed" });
    const { configDir: _c, ...inherited } = account();
    expect(draftFor("duplicate", inherited).folder).toEqual({ kind: "managed" });
  });
  it("duplicates without any secret: the secret rows must be typed again", () => {
    const d = draftFor("duplicate", account());
    expect(d.displayName).toBe("Claude Work copy");
    const secret = d.env.find((r) => r.sensitive);
    expect(secret).toMatchObject({ saved: false, secret: "replace", value: "" });
    expect(d.env.find((r) => !r.sensitive)?.value).toBe("https://example.test");
  });
  it("keeps a duplicate's name within 60 characters", () => {
    expect(
      draftFor("duplicate", account({ displayName: "x".repeat(60) })).displayName,
    ).toHaveLength(60);
  });
});

describe("envNameError", () => {
  it("explains the folder variable in the form's own words", () => {
    expect(envNameError("CLAUDE_CONFIG_DIR")).toBe("CLAUDE_CONFIG_DIR is set by the Folder field.");
    expect(envNameError("claude_config_dir")).toBe("CLAUDE_CONFIG_DIR is set by the Folder field.");
  });
  it("uses the contract's reason for other denied names", () => {
    expect(envNameError("NODE_OPTIONS")).toBe("NODE_OPTIONS can't be set on an account.");
    expect(envNameError("ELECTRON_RUN_AS_NODE")).toBe(
      "ELECTRON_RUN_AS_NODE can't be set on an account.",
    );
  });
  it("says how to fix a bad shape", () => {
    expect(envNameError("")).toBe("Enter a name.");
    expect(envNameError("1ABC")).toMatch(/letters, digits and _/);
    expect(envNameError("A-B")).toMatch(/letters, digits and _/);
    expect(envNameError("A".repeat(129))).toMatch(/128/);
  });
  it("allows ANTHROPIC_* (the user's explicit choice)", () => {
    expect(envNameError("ANTHROPIC_API_KEY")).toBeUndefined();
  });
});

describe("validateDraft", () => {
  it("needs a display name of 1–60 characters", () => {
    expect(validateDraft(add({ displayName: "  " })).displayName).toBe("Give the account a name.");
    expect(validateDraft(add({ displayName: "x".repeat(61) })).displayName).toMatch(/60/);
    expect(hasErrors(validateDraft(add({ displayName: "Lab" })))).toBe(false);
  });
  it("needs a chosen folder for an existing-folder account", () => {
    expect(validateDraft(add({ displayName: "Lab", folder: { kind: "existing" } })).folder).toBe(
      "Choose a folder.",
    );
  });
  it("needs a full custom CLI path of at most 1024 characters", () => {
    const cli = (path: string) =>
      validateDraft(add({ displayName: "Lab", cli: { kind: "custom", path } })).cli;
    expect(cli("")).toMatch(/Automatic/);
    expect(cli("claude.exe")).toMatch(/full path/);
    expect(cli(`C:\\${"a".repeat(1030)}`)).toMatch(/1024/);
    expect(cli("C:\\tools\\claude.exe")).toBeUndefined();
    expect(cli("/usr/local/bin/claude")).toBeUndefined();
  });
  it("marks a name listed twice (any case) on the later row", () => {
    const rows = [newEnvRow({ name: "FOO" }), newEnvRow({ name: "foo" })];
    const errors = validateDraft(add({ displayName: "Lab", env: rows }));
    expect(errors.env[rows[0]?.key ?? ""]?.name).toBeUndefined();
    expect(errors.env[rows[1]?.key ?? ""]?.name).toBe("FOO is already listed above.");
  });
  it("needs a value for a new secret, but not for a kept or cleared one", () => {
    const fresh = newEnvRow({ name: "KEY", sensitive: true });
    expect(validateDraft(add({ displayName: "Lab", env: [fresh] })).env[fresh.key]?.value).toBe(
      "Enter the secret, or remove this row.",
    );
    const kept = newEnvRow({ name: "KEY", sensitive: true, saved: true, secret: "keep" });
    const cleared = newEnvRow({ name: "KEY2", sensitive: true, saved: true, secret: "clear" });
    expect(hasErrors(validateDraft(add({ displayName: "Lab", env: [kept, cleared] })))).toBe(false);
  });
  it("caps variables at 64", () => {
    const env = Array.from({ length: MAX_ENV_VARS + 1 }, (_, i) => newEnvRow({ name: `V${i}` }));
    expect(validateDraft(add({ displayName: "Lab", env })).envCount).toMatch(/64/);
  });
});

describe("draftToInput", () => {
  it("adds a managed account with a fresh id and no folder path", () => {
    const input = draftToInput(add({ displayName: "Claude Work" }), {
      mode: "add",
      takenIds: ["claude-work"],
    });
    expect(input).toEqual({
      id: "claude-work-2",
      driver: "claude",
      displayName: "Claude Work",
      enabled: true,
      managedConfigDir: true,
      env: [],
    });
    expect(ClaudeAccountInput.safeParse(input).success).toBe(true);
  });
  it("edits in place: the id and on/off stay, secrets are kept, replaced or cleared", () => {
    const source = account({
      enabled: false,
      env: [
        { name: "KEEP", sensitive: true, hasSecret: true },
        { name: "SWAP", sensitive: true, hasSecret: true },
        { name: "DROP", sensitive: true, hasSecret: true },
      ],
    });
    const d = draftFor("edit", source);
    const [keep, swap, drop] = d.env;
    if (!keep || !swap || !drop) throw new Error("rows");
    const edited: AccountDraft = {
      ...d,
      env: [keep, { ...swap, secret: "replace", value: "new-value" }, { ...drop, secret: "clear" }],
    };
    const input = draftToInput(edited, {
      mode: "edit",
      id: source.id,
      enabled: false,
      takenIds: [],
    });
    expect(input.id).toBe("claude-work");
    expect(input.enabled).toBe(false);
    expect(input.configDir).toBe("C:\\Users\\me\\.claude_work");
    expect(input.managedConfigDir).toBe(false);
    expect(input.env).toEqual([
      { name: "KEEP", sensitive: true },
      { name: "SWAP", sensitive: true, value: "new-value" },
      { name: "DROP", sensitive: true, clear: true },
    ]);
    expect(ClaudeAccountInput.safeParse(input).success).toBe(true);
  });
  it("sends a trimmed custom CLI path and plain values as typed", () => {
    const input = draftToInput(
      add({
        displayName: " Lab ",
        cli: { kind: "custom", path: "  D:\\claude.exe " },
        env: [newEnvRow({ name: "MODE", value: " fast " })],
      }),
      { mode: "add", takenIds: [] },
    );
    expect(input.displayName).toBe("Lab");
    expect(input.binaryPath).toBe("D:\\claude.exe");
    expect(input.env).toEqual([{ name: "MODE", sensitive: false, value: " fast " }]);
  });
  it("keeps an inherited folder inherited", () => {
    const { configDir: _c, ...inherited } = account({ env: [] });
    const input = draftToInput(draftFor("edit", inherited), {
      mode: "edit",
      id: inherited.id,
      enabled: true,
      takenIds: [],
    });
    expect(input.configDir).toBeUndefined();
    expect(input.managedConfigDir).toBe(false);
  });
});

const candidate = (over: Partial<AccountCandidate> = {}): AccountCandidate => ({
  configDir: "C:\\Users\\me\\.claude_lab",
  displayName: "Claude Lab",
  source: "scan",
  alreadyAdded: false,
  ...over,
});

describe("found folders", () => {
  it("adds a candidate as an external account with its name", () => {
    const input = candidateInput(candidate(), ["claude-lab"]);
    expect(input).toEqual({
      id: "claude-lab-2",
      driver: "claude",
      displayName: "Claude Lab",
      enabled: true,
      configDir: "C:\\Users\\me\\.claude_lab",
      managedConfigDir: false,
      env: [],
    });
    expect(ClaudeAccountInput.safeParse(input).success).toBe(true);
  });
  it("counts a folder as added when main says so or an account already uses it", () => {
    expect(isCandidateAdded(candidate({ alreadyAdded: true }), [])).toBe(true);
    expect(
      isCandidateAdded(candidate(), [account({ configDir: "c:\\users\\me\\.claude_lab\\" })]),
    ).toBe(true);
    expect(isCandidateAdded(candidate(), [account()])).toBe(false);
  });
});

describe("renaming a saved secret", () => {
  const saved = () => {
    const row = draftFor("edit", account()).env[1];
    if (!row) throw new Error("row");
    return row;
  };
  it("drops the saved value: the secret must be typed again for the new name", () => {
    const renamed = renameEnvRow(saved(), "ANTHROPIC_AUTH_TOKEN");
    expect(renamed).toMatchObject({ saved: false, secret: "replace", value: "" });
    const errors = validateDraft(add({ displayName: "Lab", env: [renamed] }));
    expect(errors.env[renamed.key]?.value).toBe("Enter the value again for the new name.");
    const input = draftToInput(
      { ...add({ displayName: "Lab" }), env: [{ ...renamed, value: "v" }] },
      { mode: "edit", id: "claude-work", enabled: true, takenIds: [] },
    );
    expect(input.env).toEqual([{ name: "ANTHROPIC_AUTH_TOKEN", sensitive: true, value: "v" }]);
  });
  it("keeps the saved value again when renamed back", () => {
    const back = renameEnvRow(renameEnvRow(saved(), "OTHER"), "ANTHROPIC_API_KEY");
    expect(back).toMatchObject({ saved: true, secret: "keep", value: "" });
    expect(hasErrors(validateDraft(add({ displayName: "Lab", env: [back] })))).toBe(false);
  });
  it("keeps a new value already typed", () => {
    const typed = { ...saved(), secret: "replace" as const, value: "new" };
    expect(renameEnvRow(typed, "OTHER")).toMatchObject({ saved: false, value: "new" });
  });
  it("only renames a row that never had a saved secret", () => {
    const plain = newEnvRow({ name: "A", value: "x" });
    expect(renameEnvRow(plain, "B")).toEqual({ ...plain, name: "B" });
  });
});
