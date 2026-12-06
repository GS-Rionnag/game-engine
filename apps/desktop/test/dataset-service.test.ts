import { cp, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { GetDatasetResponse } from "@ce/contracts";
import { loadDataset } from "@ce/world";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createDatasetService, DatasetNotFoundError } from "../src/main/dataset-service";

const fixture = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../packages/world/test/fixtures/mini-dataset",
);

let worlds: string;
beforeAll(async () => {
  worlds = await mkdtemp(path.join(os.tmpdir(), "ce-dataset-"));
  await cp(fixture, path.join(worlds, "mini"), { recursive: true });
});
afterAll(() => rm(worlds, { recursive: true, force: true }));

describe("dataset service", () => {
  it("loads, validates against the contract, and caches", async () => {
    const load = vi.fn(loadDataset);
    const service = createDatasetService(worlds, { load, logIssues: () => {} });
    const a = await service.get("mini");
    expect(GetDatasetResponse.safeParse(a).success).toBe(true);
    expect(await service.get("mini")).toBe(a);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("shares one in-flight load between concurrent calls", async () => {
    const load = vi.fn(loadDataset);
    const service = createDatasetService(worlds, { load, logIssues: () => {} });
    const [a, b] = await Promise.all([service.get("mini"), service.get("mini")]);
    expect(a).toBe(b);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("logs issues in main only", async () => {
    const logIssues = vi.fn();
    const issues = [{ kind: "x" }] as never;
    const real = await loadDataset(path.join(worlds, "mini"));
    const service = createDatasetService(worlds, {
      load: async () => ({ world: real.world, issues }),
      logIssues,
    });
    const res = await service.get("mini");
    expect(logIssues).toHaveBeenCalledWith("mini", issues);
    expect(Object.keys(res)).toEqual(["world"]);
  });

  it("rejects bad slugs before touching disk", () => {
    const load = vi.fn(loadDataset);
    const service = createDatasetService(worlds, { load });
    for (const bad of ["../x", "A", "", "a/b", 5]) expect(() => service.get(bad)).toThrow();
    expect(load).not.toHaveBeenCalled();
  });

  it("rejects a missing world with a plain error and retries later", async () => {
    const service = createDatasetService(worlds, { logIssues: () => {} });
    await expect(service.get("nope")).rejects.toBeInstanceOf(DatasetNotFoundError);
    await expect(service.get("nope")).rejects.toThrow('World "nope" has no dataset');
  });
});
