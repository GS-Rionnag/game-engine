import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  createEsbuildLoader,
  type EsbuildApi,
  EsbuildPinError,
  EsbuildPoisonedError,
  esbuildPin,
  isServiceDeath,
  type LoaderDeps,
} from "../../src/build/esbuild-service";
import { currentTarget } from "../../src/build/toolchain";
import { devEsbuildBinary, fixtureManifest, sha } from "./helpers";

const PIN = { binaryPath: "C:/res/esbuild-bin/esbuild.exe", sha256: "a".repeat(64) };

function fakes(over: Partial<LoaderDeps> & { api?: Partial<EsbuildApi> } = {}) {
  const api: EsbuildApi = {
    version: "0.28.2",
    build: vi.fn(async () => ({ errors: [], warnings: [] }) as never),
    stop: vi.fn(async () => {}),
    ...over.api,
  };
  const deps: LoaderDeps = {
    hashFile: vi.fn(async () => PIN.sha256),
    importEsbuild: vi.fn(async () => api),
    env: { ESBUILD_BINARY_PATH: "C:/hostile/esbuild.exe" },
    ...over,
  };
  return { api, deps, loader: createEsbuildLoader(deps) };
}

describe("esbuild pin (hash before import)", () => {
  it("refuses a mismatched binary without importing esbuild or touching the env", async () => {
    const { deps, loader } = fakes({ hashFile: vi.fn(async () => "b".repeat(64)) });
    await expect(loader.start(PIN)).rejects.toThrow(EsbuildPinError);
    await expect(loader.start(PIN)).rejects.toThrow(/hash mismatch: bbbbbbbbbbbb… != pinned aaaa/);
    expect(deps.importEsbuild).not.toHaveBeenCalled();
    expect(deps.env.ESBUILD_BINARY_PATH).toBe("C:/hostile/esbuild.exe");
  });

  it("hashes the real file through one handle: a tampered or missing binary is refused", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ce-esb-"));
    try {
      const bin = join(dir, "esbuild.exe");
      await writeFile(bin, "MZ fake binary");
      const real = createEsbuildLoader(); // production deps: the streaming hash, then (never here) the import
      await expect(real.start({ binaryPath: bin, sha256: sha("MZ fake binary!") })).rejects.toThrow(
        /hash mismatch/,
      );
      await expect(
        real.start({ binaryPath: join(dir, "missing.exe"), sha256: PIN.sha256 }),
      ).rejects.toThrow(/esbuild binary ENOENT; refusing to start it/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("sets the verified path over an inherited one, imports once, and re-hashes on every start", async () => {
    const { deps, loader } = fakes();
    await loader.start(PIN);
    expect(deps.env.ESBUILD_BINARY_PATH).toBe(PIN.binaryPath);
    await loader.start(PIN);
    expect(deps.hashFile).toHaveBeenCalledTimes(2);
    expect(deps.importEsbuild).toHaveBeenCalledTimes(1);
    await expect(loader.start({ ...PIN, binaryPath: "C:/other/esbuild.exe" })).rejects.toThrow(
      EsbuildPoisonedError,
    );
  });

  it("refuses an esbuild module of another version", async () => {
    const { loader } = fakes({ api: { version: "0.28.3" } });
    await expect(loader.start(PIN)).rejects.toThrow(
      /esbuild 0\.28\.3 is loaded; the pin is 0\.28\.2/,
    );
  });

  it("takes the pin for this host's target from the baked manifest", () => {
    const m = fixtureManifest();
    expect(esbuildPin(m, "x", "linux-x64").sha256).toBe(m.toolchain.esbuildSha256["linux-x64"]);
    expect(() => esbuildPin(m, "x", null)).toThrow(EsbuildPinError);
  });
});

describe("service death poisons the worker", () => {
  it("a stopped service: this build and every later build and start are refused", async () => {
    const build = vi.fn(async () => {
      throw new Error("The service was stopped: write EPIPE");
    });
    const { loader } = fakes({ api: { build } });
    const svc = await loader.start(PIN);
    await expect(svc.build({})).rejects.toThrow(EsbuildPoisonedError);
    expect(svc.poisoned).toBe(true);
    await expect(svc.build({})).rejects.toThrow(EsbuildPoisonedError);
    expect(build).toHaveBeenCalledTimes(1);
    await expect(loader.start(PIN)).rejects.toThrow(EsbuildPoisonedError);
  });

  it("ordinary build errors pass through; stop() poisons (esbuild would respawn unverified)", async () => {
    const failure = Object.assign(new Error("Build failed with 1 error"), {
      errors: [{ text: 'Could not resolve "x"' }],
    });
    const build = vi.fn(async () => {
      throw failure;
    });
    const { api, loader } = fakes({ api: { build } });
    const svc = await loader.start(PIN);
    await expect(svc.build({})).rejects.toBe(failure);
    expect(svc.poisoned).toBe(false);
    await svc.stop();
    expect(api.stop).toHaveBeenCalled();
    await expect(svc.build({})).rejects.toThrow(/was stopped/);
  });

  it("recognises esbuild's death messages, including inside a BuildFailure", () => {
    expect(isServiceDeath(new Error("The service is no longer running: EOF"))).toBe(true);
    expect(isServiceDeath(new Error("spawn C:\\x\\esbuild.exe ENOENT"))).toBe(true);
    const f = Object.assign(new Error("Build failed"), {
      errors: [{ text: "The service was stopped" }],
    });
    expect(isServiceDeath(f)).toBe(true);
    expect(isServiceDeath(new Error("Build failed with 2 errors"))).toBe(false);
    expect(isServiceDeath("The service was stopped")).toBe(false);
  });
});

/** esbuild.exe children of this process (Windows: CIM by parent pid; elsewhere: ps). */
function esbuildChildren(): number[] {
  const out =
    process.platform === "win32"
      ? execFileSync(
          "powershell.exe",
          [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            `Get-CimInstance Win32_Process -Filter "ParentProcessId=${process.pid} AND Name='esbuild.exe'" | ForEach-Object { $_.ProcessId }`,
          ],
          { encoding: "utf8", windowsHide: true },
        )
      : execFileSync("ps", ["-o", "pid=,comm=", "--ppid", String(process.pid)], {
          encoding: "utf8",
        })
          .split("\n")
          .filter((l) => l.includes("esbuild"))
          .join("\n");
  return out
    .split(/\s+/)
    .map(Number)
    .filter((n) => Number.isInteger(n) && n > 0);
}

describe.runIf(currentTarget() !== null)("the real pinned binary", () => {
  const started: number[] = [];
  afterAll(() => {
    for (const pid of started) {
      try {
        process.kill(pid);
      } catch {
        // already gone
      }
    }
  });

  it("builds after the pin check, and a killed child poisons the service", async () => {
    const loader = createEsbuildLoader();
    const bin = devEsbuildBinary();
    const svc = await loader.start(esbuildPin(fixtureManifest(), bin));
    expect(process.env.ESBUILD_BINARY_PATH).toBe(bin);
    const r = await svc.build({
      stdin: { contents: "export const a: number = 1;", loader: "ts" },
      write: false,
    });
    expect(r.outputFiles?.[0]?.text).toContain("a = 1");

    const kids = esbuildChildren();
    expect(kids.length).toBeGreaterThan(0);
    started.push(...kids);
    for (const pid of kids) process.kill(pid);
    await new Promise((res) => setTimeout(res, 300));
    await expect(svc.build({ stdin: { contents: "1" }, write: false })).rejects.toThrow(
      EsbuildPoisonedError,
    );
    expect(svc.poisoned).toBe(true);
  }, 30_000);
});
