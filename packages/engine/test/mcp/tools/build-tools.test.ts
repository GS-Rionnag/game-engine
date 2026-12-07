/**
 * WO12.T17: `build_check` (advisory) and `strings_extract` build the session's view — committed files plus the
 * order's staged overlay — through the build worker client; nothing is committed, recorded or journaled.
 */
import type { BuildResult } from "@ce/contracts";
import { afterAll, describe, expect, it } from "vitest";
import { failedBuild } from "../../../src/build/build-check";
import { esbuildPin } from "../../../src/build/esbuild-service";
import {
  type BuildView,
  createBuildWorkerClient,
  inProcessWorkers,
} from "../../../src/build/worker-client";
import { ROLE_TOOLS } from "../../../src/mcp/registry";
import {
  type BuildToolDeps,
  buildText,
  buildTools,
  workerBuildToolDeps,
} from "../../../src/mcp/tools/build-tools";
import { FS_READ_TOOLS } from "../../../src/mcp/tools/fs-read";
import { FS_WRITE_TOOLS } from "../../../src/mcp/tools/fs-write";
import {
  canvasKit,
  devEsbuildBinary,
  fixtureManifest,
  game,
  STARTER_CONTROLS,
  starterFiles,
} from "../../build/helpers";
import { memoryProject } from "../../fixtures/memory-fs-port";
import { toolSession } from "./helpers";

const client = createBuildWorkerClient({
  spawn: inProcessWorkers(),
  pin: esbuildPin(fixtureManifest(), devEsbuildBinary()),
  kit: canvasKit,
});
afterAll(() => client.close());

/** Records every build the tools ask for (to prove each is advisory and returns no dist). */
function recording() {
  const calls: { purpose: string; mode: string; dist: boolean; paths: string[] }[] = [];
  const deps: BuildToolDeps = {
    async advisoryBuild(view, signal) {
      const out = await client.build(view, { mode: "test", purpose: "advisory", signal });
      calls.push({
        purpose: "advisory",
        mode: out.result.mode,
        dist: out.dist !== undefined || out.result.dist !== undefined,
        paths: view.files.map((f) => f.path),
      });
      return out.result;
    },
    strings: (view, signal) => client.strings(view, { signal }),
  };
  return { calls, deps };
}

async function starterProject() {
  const files = await starterFiles();
  const seed: Record<string, string | Uint8Array> = { ...files };
  seed["game.json"] = JSON.stringify(game({ controls: STARTER_CONTROLS }));
  return memoryProject(seed);
}

describe("build_check (advisory)", () => {
  it("builds the committed files plus the order's staged changes; commits and journals nothing", async () => {
    const project = await starterProject();
    const version = project.version();
    const port = project.port({ role: "coder" });
    const rec = recording();
    const { call } = toolSession(
      [...FS_READ_TOOLS, ...FS_WRITE_TOOLS, ...buildTools(rec.deps)],
      port,
    );

    const clean = await call("build_check");
    expect(clean.isError).toBe(false);
    expect(clean.text).toMatch(/^Build check passed/);

    await call("fs_write", {
      path: "src/game/extra.ts",
      content: 'export const speed: number = "fast";\n',
    });
    const broken = await call("build_check");
    expect(broken.isError).toBe(false);
    expect(broken.text).toMatch(/^Build check failed: 1 error/);
    expect(broken.text).toContain("error src/game/extra.ts:1:14 [tsc TS2322]");
    expect(broken.text).toContain("Advisory only");

    expect(rec.calls.map((c) => [c.purpose, c.mode, c.dist])).toEqual([
      ["advisory", "test", false],
      ["advisory", "test", false],
    ]);
    expect(rec.calls[1]?.paths).toContain("src/game/extra.ts"); // the staged file is in the view
    expect(project.version()).toBe(version); // nothing committed
    expect(project.files()["src/game/extra.ts"]).toBeUndefined();
    expect(port.outcome().reads).toEqual([]); // a build records no reads
  }, 60_000);

  it("allows 30 per session, then answers budget", async () => {
    const project = memoryProject({ "src/a.ts": "export const a = 1;\n" });
    let builds = 0;
    const ok = failedBuild({ files: [], mode: "test", purpose: "advisory" }, "stub");
    const deps: BuildToolDeps = {
      advisoryBuild: async () => {
        builds++;
        return ok;
      },
      strings: async () => ({ ok: false, message: "unused" }),
    };
    const { call } = toolSession(buildTools(deps), project.port({ role: "coder" }));
    for (let i = 0; i < 30; i++) expect((await call("build_check")).isError).toBe(false);
    const over = await call("build_check");
    expect(over.isError).toBe(true);
    expect(over.text).toMatch(/^budget: .*30 of its build checks/);
    expect(builds).toBe(30);
  });

  it("answers stale before building when the order's reads moved", async () => {
    const project = memoryProject({ "src/a.ts": "export const a = 1;\n" });
    const port = project.port({ role: "coder" });
    let builds = 0;
    const deps: BuildToolDeps = {
      advisoryBuild: async (_v: BuildView) => {
        builds++;
        return failedBuild({ files: [], mode: "test", purpose: "advisory" }, "stub");
      },
      strings: async () => ({ ok: false, message: "unused" }),
    };
    const { call } = toolSession([...FS_READ_TOOLS, ...buildTools(deps)], port);
    await call("fs_read", { path: "src/a.ts" });
    project.commit({ "src/a.ts": "export const a = 2;\n" });
    expect((await call("build_check")).text).toMatch(/^stale: /);
    expect(builds).toBe(0);
  });

  it("cuts long diagnostic lists under the result cap and says so", () => {
    const many = Array.from({ length: 200 }, (_, i) => ({
      source: "lint" as const,
      severity: "error" as const,
      file: "src/game/noise.ts",
      line: i + 1,
      col: 1,
      message: `Math.random breaks replays; ${"x".repeat(200)}`,
    }));
    const r: BuildResult = {
      mode: "test",
      key: "0".repeat(64),
      ok: false,
      diagnostics: many,
      counts: { errors: 450, warnings: 0 },
      truncated: true,
      durationMs: 1,
    };
    const text = buildText(r);
    expect(new TextEncoder().encode(text).length).toBeLessThan(24 * 1024);
    expect(text).toMatch(/… \d+ more not shown/);
    expect(text).toMatch(/^Build check failed: 450 error/);
  });
});

describe("strings_extract", () => {
  it("lists the view's player-facing strings with ids; only the inspector role is granted it", async () => {
    const project = await starterProject();
    const port = project.port({ role: "inspector" });
    const { call } = toolSession(buildTools(workerBuildToolDeps(client)), port);
    const r = await call("strings_extract");
    expect(r.isError).toBe(false);
    expect(r.text).toMatch(/^\d+ player-facing string\(s\)\./);
    expect(r.text).toMatch(/s-\d+ src\/text\/strings\.ts:\d+:\d+ "Goal reached!"/);
    expect(port.outcome().reads).toEqual([]);
    expect(ROLE_TOOLS.inspector).toContain("strings_extract");
    expect(ROLE_TOOLS.coder).toContain("build_check");
    expect(ROLE_TOOLS.inspector).not.toContain("build_check");
  }, 60_000);
});
