// publishDir (build.mjs's staging → final swap): Windows locks (EPERM) are retried, then the copy fallback verifies and
// cleans up, and stale `*.staging-*` folders never survive.

import * as nodeFs from "node:fs";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cleanStaging, publishDir } from "./publish-dir.mjs";

const dirs = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function layout() {
  const root = mkdtempSync(join(tmpdir(), "ce-publish-"));
  dirs.push(root);
  const out = join(root, "canvas", "game-kit");
  const staging = `${out}.staging-1`;
  mkdirSync(join(staging, "ce"), { recursive: true });
  writeFileSync(join(staging, "manifest.json"), "{}\n");
  writeFileSync(join(staging, "ce", "index.ts"), "export {};\n");
  return { root, out, staging };
}

const eperm = () => Object.assign(new Error("operation not permitted"), { code: "EPERM" });
const names = (dir) => readdirSync(dir).sort();

describe("publishDir", () => {
  it("renames, and removes stale staging folders from earlier runs", () => {
    const { out, staging } = layout();
    mkdirSync(`${out}.staging-999`, { recursive: true });
    writeFileSync(join(`${out}.staging-999`, "old"), "x");
    expect(publishDir(staging, out)).toBe("rename");
    expect(names(join(out, ".."))).toEqual(["game-kit"]);
    expect(readFileSync(join(out, "ce", "index.ts"), "utf8")).toBe("export {};\n");
  });

  it("retries EPERM/EBUSY/EACCES with backoff and then succeeds", () => {
    const { out, staging } = layout();
    let tries = 0;
    const pauses = [];
    const fs = {
      ...nodeFs,
      renameSync(a, b) {
        tries++;
        if (tries <= 3)
          throw Object.assign(new Error("locked"), {
            code: ["EPERM", "EBUSY", "EACCES"][tries - 1],
          });
        renameSync(a, b);
      },
    };
    expect(publishDir(staging, out, { fs, sleep: (ms) => pauses.push(ms) })).toBe("rename");
    expect(tries).toBe(4);
    expect(pauses).toEqual([50, 100, 200]);
    expect(existsSync(join(out, "manifest.json"))).toBe(true);
  });

  it("a rename that never works falls back to a verified copy and removes the staging folder", () => {
    const { out, staging } = layout();
    let pausedMs = 0;
    const fs = {
      ...nodeFs,
      renameSync() {
        throw eperm();
      },
    };
    expect(publishDir(staging, out, { fs, sleep: (ms) => (pausedMs += ms) })).toBe("copy");
    expect(pausedMs).toBeLessThan(5000); // bounded
    expect(names(join(out, ".."))).toEqual(["game-kit"]); // staging is gone
    expect(readFileSync(join(out, "manifest.json"), "utf8")).toBe("{}\n");
    expect(readFileSync(join(out, "ce", "index.ts"), "utf8")).toBe("export {};\n");
  });

  it("a copy that does not match is refused, and nothing half-written is left", () => {
    const { out, staging } = layout();
    const fs = {
      ...nodeFs,
      renameSync() {
        throw eperm();
      },
      cpSync(from, to, o) {
        cpSync(from, to, o);
        writeFileSync(join(to, "manifest.json"), "tampered");
      },
    };
    expect(() => publishDir(staging, out, { fs, sleep: () => {} })).toThrow(
      /differs from its staging/,
    );
    expect(existsSync(out)).toBe(false);
    expect(names(join(out, ".."))).toEqual([]);
  });

  it("an error that is not a lock is not retried", () => {
    const { out, staging } = layout();
    let tries = 0;
    const fs = {
      ...nodeFs,
      renameSync() {
        tries++;
        throw Object.assign(new Error("disk"), { code: "ENOSPC" });
      },
    };
    expect(() => publishDir(staging, out, { fs, sleep: () => {} })).toThrow(/disk/);
    expect(tries).toBe(1);
  });
});

describe("cleanStaging", () => {
  it("removes only `<name>.staging-*` siblings", () => {
    const { root, out } = layout();
    mkdirSync(join(root, "canvas", "other.staging-1"));
    cleanStaging(out);
    expect(names(join(root, "canvas"))).toEqual(["other.staging-1"]);
  });
});
