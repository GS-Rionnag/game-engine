import path from "node:path";

export interface WorldsDirInput {
  packaged: boolean;
  /** `app.getAppPath()`: the desktop package directory in dev. */
  appPath: string;
  /** `process.resourcesPath`: where Forge's `extraResource` files land when packaged. */
  resourcesPath: string;
  /** `CE_WORLDS_DIR`; honoured only in dev and tests, never in a packaged app. */
  override?: string | undefined;
}

/** Where the world packs live: `worlds/` in the repo in dev, `resources/worlds` when packaged. */
export function resolveWorldsDir({
  packaged,
  appPath,
  resourcesPath,
  override,
}: WorldsDirInput): string {
  if (packaged) return path.join(resourcesPath, "worlds");
  if (override) return path.resolve(override);
  return path.resolve(appPath, "..", "..", "worlds");
}
