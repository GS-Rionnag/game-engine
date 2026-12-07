/**
 * R2 fix: a dist is published under its key robustly on Windows — the rename is retried on EPERM/EBUSY/EACCES, then a
 * copy is verified byte for byte; the staging folder never survives; an existing dist of the same key is kept.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import * as realFs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { type DistFs, publishDist } from "../../src/studio/publish-dist";

const roots: string[] = [];
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

const enc = (s: string) => new TextEncoder().encode(s);
const FILES = new Map([
  ["index.html", enc("<!doctype html>\n")],
  ["game.js", enc("void 0;\n")],
]);

function dirs() {
  const root = mkdtempSync(join(tmpdir(), "ce-publish-"));
  roots.push(root);
  return { tmpDir: join(root, "tmp"), distDir: join(root, "dist"), key: "d".repeat(64) };
}

const eperm = () => Object.assign(new Error("operation not permitted"), { code: "EPERM" });

/** The real fs with `rename` failing (`fails` times, or always) and an optional copy that corrupts a file. */
function flaky(fails: number, o: { corrupt?: boolean } = {}): DistFs & { renames: number } {
  const fs = {
    renames: 0,
    mkdir: realFs.mkdir,
    writeFile: realFs.writeFile,
    readFile: realFs.readFile,
    rm: realFs.rm,
    stat: realFs.stat,
    async rename(from: string, to: string) {
      fs.renames += 1;
      if (fs.renames <= fails) throw eperm();
      await realFs.rename(from, to);
    },
    async cp(from: string, to: string, opts: { recursive: true }) {
      await realFs.cp(from, to, opts);
      if (o.corrupt) await realFs.writeFile(join(to, "game.js"), "tampered");
    },
  };
  return fs;
}

const noSleep = async () => {};

describe("publishDist", () => {
  it("retries a rename blocked by EPERM, then renames", async () => {
    const d = dirs();
    const fs = flaky(2);
    expect(await publishDist({ ...d, files: FILES, fs, sleep: noSleep })).toBe("rename");
    expect(fs.renames).toBe(3);
    expect(readFileSync(join(d.distDir, d.key, "index.html"), "utf8")).toBe("<!doctype html>\n");
    expect(readdirSync(d.tmpDir)).toEqual([]);
  });

  it("falls back to a verified copy when the rename stays blocked", async () => {
    const d = dirs();
    const fs = flaky(Number.POSITIVE_INFINITY);
    expect(await publishDist({ ...d, files: FILES, fs, sleep: noSleep })).toBe("copy");
    expect(fs.renames).toBe(8);
    expect(readFileSync(join(d.distDir, d.key, "game.js"), "utf8")).toBe("void 0;\n");
    expect(readdirSync(d.tmpDir)).toEqual([]);
  });

  it("removes a copy that differs and fails; never leaves the staging folder", async () => {
    const d = dirs();
    const fs = flaky(Number.POSITIVE_INFINITY, { corrupt: true });
    await expect(publishDist({ ...d, files: FILES, fs, sleep: noSleep })).rejects.toThrow(
      /rename failed \(EPERM\), copy failed \(game\.js differs/,
    );
    expect(existsSync(join(d.distDir, d.key))).toBe(false);
    expect(readdirSync(d.tmpDir)).toEqual([]);
  });

  it("does not retry other errors, and keeps an existing dist of the same key", async () => {
    const d = dirs();
    const fs = flaky(0);
    fs.rename = async () => {
      throw Object.assign(new Error("no space"), { code: "ENOSPC" });
    };
    await expect(publishDist({ ...d, files: FILES, fs, sleep: noSleep })).rejects.toThrow(
      /no space/,
    );
    expect(readdirSync(d.tmpDir)).toEqual([]);
    const ok = dirs();
    expect(await publishDist({ ...ok, files: FILES })).toBe("rename");
    expect(await publishDist({ ...ok, files: FILES })).toBe("exists");
  });
});
