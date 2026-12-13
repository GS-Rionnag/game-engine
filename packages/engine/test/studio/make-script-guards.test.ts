/**
 * R2 fix: a scripted run (`npm run studio:make`) never names the bundled world and never runs on the default
 * `~/.claude` account.
 */
import { describe, expect, it } from "vitest";
import { ScriptError, StudioMakeScript, scriptConfigDir } from "../../src/studio";

const SCRIPT = {
  v: 1,
  worldId: "mystery-dataset",
  prompt: "collect five stars",
  account: { configDir: "~/.claude_work" },
  hardCapUsd: 12,
  answers: [],
  approve: "first",
  out: "events.jsonl",
};
const parses = (over: Record<string, unknown>) =>
  StudioMakeScript.safeParse({ ...SCRIPT, ...over }).success;

describe("studio:make script guards", () => {
  it("refuses the bundled world", () => {
    expect(parses({})).toBe(true);
    expect(parses({ worldId: "quillbarrow" })).toBe(false);
  });

  it("refuses the default ~/.claude account, however it is spelled", () => {
    for (const configDir of ["~/.claude", "~\\.claude", "~/.claude/", "~/.CLAUDE", "~//.claude"]) {
      expect(parses({ account: { configDir } }), configDir).toBe(false);
    }
    expect(parses({ account: { configDir: "~/.claude_work" } })).toBe(true);
    expect(parses({ account: { configDir: "D:\\accounts\\scratch" } })).toBe(true);
  });

  it("expands ~ and refuses the home's .claude given as an absolute path", () => {
    const home = "C:\\Users\\me";
    const s = StudioMakeScript.parse(SCRIPT);
    expect(scriptConfigDir(s, home)).toBe("C:\\Users\\me/.claude_work");
    const abs = StudioMakeScript.parse({
      ...SCRIPT,
      account: { configDir: "C:\\Users\\me\\.claude" },
    });
    expect(() => scriptConfigDir(abs, home)).toThrow(ScriptError);
    const posix = StudioMakeScript.parse({
      ...SCRIPT,
      account: { configDir: "/home/me/.claude/" },
    });
    expect(() => scriptConfigDir(posix, "/home/me")).toThrow(/default ~\/\.claude/);
    const other = StudioMakeScript.parse({
      ...SCRIPT,
      account: { configDir: "/home/me/.claude-l1" },
    });
    expect(scriptConfigDir(other, "/home/me")).toBe("/home/me/.claude-l1");
  });
});
