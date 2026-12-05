import { readFile } from "node:fs/promises";
import path from "node:path";
import { GetWorldRequest, type GetWorldResponse } from "@ce/contracts";
import { loadWorldPack } from "@ce/world";
import { z } from "zod";

const Chapters = z.array(z.object({ chapter: z.number(), title: z.string() }));

/** Loads world packs from `worldsDir` on first request and keeps them for the app's lifetime. */
export function createWorldService(
  worldsDir: string,
): (payload: unknown) => Promise<GetWorldResponse> {
  const cache = new Map<string, Promise<GetWorldResponse>>();
  return (payload) => {
    // The slug check keeps separators, dots and drive letters out of the path.
    const { worldId } = GetWorldRequest.parse(payload);
    let entry = cache.get(worldId);
    if (!entry) {
      const dir = path.join(worldsDir, worldId);
      entry = (async () => ({
        pack: await loadWorldPack(dir),
        chapters: Chapters.parse(
          JSON.parse(await readFile(path.join(dir, "sources", "chapters.json"), "utf8")),
        ),
      }))();
      cache.set(worldId, entry);
      // A failed load is not cached, so a fixed pack can be retried.
      entry.catch(() => cache.delete(worldId));
    }
    return entry;
  };
}
