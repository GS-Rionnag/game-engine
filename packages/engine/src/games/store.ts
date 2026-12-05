import { randomUUID } from "node:crypto";
import { access, mkdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Blueprint, EngineEvent } from "@ce/contracts";

/** Ids become directory names, so they are restricted to a safe slug (no separators or dots). */
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

const exists = (p: string) =>
  access(p).then(
    () => true,
    () => false,
  );

/**
 * Saves a finished game to `<gamesDir>/<worldId>/<gameId>/{blueprint.json,build-log.jsonl,report.json}`
 * and returns that directory. The files are written to a temporary sibling first and moved into
 * place with one rename, so a game directory is either complete or absent.
 */
export async function saveGame(
  gamesDir: string,
  worldId: string,
  blueprint: Blueprint,
  buildLog: EngineEvent[],
  report: object,
): Promise<string> {
  const gameId = blueprint.meta.id;
  if (!SAFE_ID.test(worldId)) throw new Error(`Unsafe world id for a game path: "${worldId}"`);
  if (!SAFE_ID.test(gameId)) throw new Error(`Unsafe game id for a game path: "${gameId}"`);

  const worldDir = path.join(gamesDir, worldId);
  const target = path.join(worldDir, gameId);
  const staging = path.join(worldDir, `.tmp-${gameId}-${randomUUID().slice(0, 8)}`);
  await mkdir(worldDir, { recursive: true });
  if (await exists(target)) throw new Error(`Game ${gameId} already exists in ${worldDir}`);

  try {
    await mkdir(staging);
    await writeFile(
      path.join(staging, "blueprint.json"),
      `${JSON.stringify(blueprint, null, 2)}\n`,
    );
    await writeFile(
      path.join(staging, "build-log.jsonl"),
      buildLog.map((e) => `${JSON.stringify(e)}\n`).join(""),
    );
    await writeFile(path.join(staging, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
    await rename(staging, target);
  } catch (e) {
    await rm(staging, { recursive: true, force: true });
    throw e;
  }
  return target;
}
