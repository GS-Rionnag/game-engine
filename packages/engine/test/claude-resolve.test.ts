import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resolveClaudeExecutable } from "../src/providers/claude/resolve";

const isWin = process.platform === "win32";
let root: string;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "ce resolve "));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

function touch(file: string, content = ""): string {
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, content);
  if (!isWin) chmodSync(file, 0o755);
  return file;
}

// Fallback locations (~/.local/bin, Homebrew, ...) are disabled so results depend only on the test env.
const opts = (env: Record<string, string | undefined>) => ({ env, fallbacks: false });

describe("resolveClaudeExecutable", () => {
  it("runs a .mjs override through node", async () => {
    const file = touch(join(root, "override", "fake claude.mjs"));
    expect(await resolveClaudeExecutable(opts({ CE_CLAUDE_PATH: file }))).toEqual({
      command: process.execPath,
      argsPrefix: [file],
    });
  });

  it("uses a non-script override as the command", async () => {
    const file = touch(join(root, "override", isWin ? "claude.exe" : "claude"));
    expect(await resolveClaudeExecutable(opts({ CE_CLAUDE_PATH: file }))).toEqual({
      command: file,
      argsPrefix: [],
    });
  });

  it("returns null for a missing override even if claude is on PATH", async () => {
    const dir = join(root, "onpath-a");
    touch(join(dir, isWin ? "claude.exe" : "claude"));
    expect(
      await resolveClaudeExecutable(opts({ CE_CLAUDE_PATH: join(root, "missing"), PATH: dir })),
    ).toBeNull();
  });

  it("returns null when claude is not on PATH", async () => {
    expect(await resolveClaudeExecutable(opts({ PATH: join(root, "empty") }))).toBeNull();
  });

  it.runIf(isWin)("resolves a standard npm .cmd shim to the real claude.exe", async () => {
    const npm = join(root, "npm prefix");
    touch(
      join(npm, "claude.cmd"),
      [
        "@ECHO off",
        "GOTO start",
        ":find_dp0",
        "SET dp0=%~dp0",
        "EXIT /b",
        ":start",
        "SETLOCAL",
        "CALL :find_dp0",
        '"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"   %*',
        "",
      ].join("\r\n"),
    );
    const exe = touch(
      join(npm, "node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe"),
    );
    expect(await resolveClaudeExecutable(opts({ Path: npm }))).toEqual({
      command: exe,
      argsPrefix: [],
    });
  });

  it.runIf(isWin)("resolves a .cmd shim with an absolute target elsewhere", async () => {
    const shimDir = join(root, "roaming npm");
    const exe = touch(
      join(
        root,
        "Program Files",
        "nodejs",
        "node_modules",
        "@anthropic-ai",
        "claude-code",
        "bin",
        "claude.exe",
      ),
    );
    touch(join(shimDir, "claude.cmd"), `@"${exe}" %*\r\n`);
    expect(await resolveClaudeExecutable(opts({ PATH: shimDir }))).toEqual({
      command: exe,
      argsPrefix: [],
    });
  });

  it.runIf(isWin)("runs a shim that targets cli.js through node", async () => {
    const npm = join(root, "npm old");
    touch(
      join(npm, "claude.cmd"),
      '@"%~dp0\\node.exe" "%~dp0\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*\r\n',
    );
    const cli = touch(join(npm, "node_modules", "@anthropic-ai", "claude-code", "cli.js"));
    expect(await resolveClaudeExecutable(opts({ PATH: npm }))).toEqual({
      command: process.execPath,
      argsPrefix: [cli],
    });
  });

  it("runs a script through the node that sits next to it", async () => {
    const dir = join(root, "with node");
    const node = touch(join(dir, isWin ? "node.exe" : "node"));
    const cli = touch(join(dir, "cli.js"));
    expect(await resolveClaudeExecutable(opts({ CE_CLAUDE_PATH: cli }))).toEqual({
      command: node,
      argsPrefix: [cli],
    });
  });

  it.runIf(isWin)("finds node next to the shim for a cli.js target", async () => {
    const npm = join(root, "npm with node");
    const node = touch(join(npm, "node.exe"));
    touch(
      join(npm, "claude.cmd"),
      '@"%~dp0\\node.exe" "%~dp0\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*\r\n',
    );
    const cli = touch(join(npm, "node_modules", "@anthropic-ai", "claude-code", "cli.js"));
    expect(await resolveClaudeExecutable(opts({ PATH: npm }))).toEqual({
      command: node,
      argsPrefix: [cli],
    });
  });

  it.runIf(isWin)("prefers claude.exe on PATH", async () => {
    const dir = join(root, "native");
    const exe = touch(join(dir, "claude.exe"));
    expect(
      await resolveClaudeExecutable(opts({ PATH: dir, PATHEXT: ".COM;.EXE;.BAT;.CMD" })),
    ).toEqual({ command: exe, argsPrefix: [] });
  });

  it.runIf(!isWin)("follows a symlinked claude on PATH", async () => {
    const target = touch(
      join(root, "lib", "node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe"),
    );
    const bin = join(root, "bin");
    mkdirSync(bin, { recursive: true });
    symlinkSync(target, join(bin, "claude"));
    expect(await resolveClaudeExecutable(opts({ PATH: bin }))).toEqual({
      command: realpathSync(target),
      argsPrefix: [],
    });
  });
});
