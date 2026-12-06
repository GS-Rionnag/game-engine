import { stat } from "node:fs/promises";
import path from "node:path";
import { GetDatasetRequest, type GetDatasetResponse } from "@ce/contracts";
import { type DatasetIssue, type LoadedDataset, loadDataset } from "@ce/world";

/** A requested world that is not on disk; the message is safe to show the renderer. */
export class DatasetNotFoundError extends Error {
  constructor(worldId: string) {
    super(`World "${worldId}" has no dataset`);
    this.name = "DatasetNotFoundError";
  }
}

export type DatasetServiceDeps = {
  load?: (dir: string) => Promise<LoadedDataset>;
  /** Receives load issues; they stay in main and never reach the renderer. */
  logIssues?: (worldId: string, issues: DatasetIssue[]) => void;
};

export type DatasetService = { get(worldId: unknown): Promise<GetDatasetResponse> };

/** Loads `<worldsDir>/<worldId>/data` on first request, shares in-flight loads, caches per world. */
export function createDatasetService(
  worldsDir: string,
  deps: DatasetServiceDeps = {},
): DatasetService {
  const load = deps.load ?? loadDataset;
  const logIssues =
    deps.logIssues ??
    ((worldId, issues) => {
      if (issues.length > 0)
        console.warn(`[dataset] ${worldId}: ${issues.length} issue(s)`, issues);
    });
  const root = path.resolve(worldsDir);
  const cache = new Map<string, Promise<GetDatasetResponse>>();

  async function read(worldId: string): Promise<GetDatasetResponse> {
    const worldDir = path.resolve(root, worldId);
    const dataDir = path.join(worldDir, "data");
    if (path.dirname(worldDir) !== root) throw new DatasetNotFoundError(worldId);
    if (
      !(await stat(dataDir).then(
        (s) => s.isDirectory(),
        () => false,
      ))
    ) {
      throw new DatasetNotFoundError(worldId);
    }
    // loadDataset reads `<dir>/data/*.json`, so it takes the world directory.
    const loaded = await load(worldDir);
    logIssues(worldId, loaded.issues);
    return { world: loaded.world };
  }

  return {
    get(worldId) {
      // The slug check keeps separators, dots and drive letters out of the path.
      const { worldId: id } = GetDatasetRequest.parse({ worldId });
      let entry = cache.get(id);
      if (!entry) {
        entry = read(id);
        cache.set(id, entry);
        // A failed load is not cached, so a fixed dataset can be retried.
        entry.catch(() => cache.delete(id));
      }
      return entry;
    },
  };
}
