import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import {
  Blueprint,
  GameIdSlug,
  GetGameRequest,
  type GetGameResponse,
  type ListGamesResponse,
  WorldIdSlug,
} from "@ce/contracts";

async function readBlueprint(file: string): Promise<Blueprint | null> {
  try {
    const parsed = Blueprint.safeParse(JSON.parse(await readFile(file, "utf8")));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

const names = (dir: string) => readdir(dir).catch(() => [] as string[]);

/** Lists and loads games saved under `<gamesDir>/<worldId>/<gameId>/blueprint.json`. */
export function createGamesService(gamesDir: string): {
  list: () => Promise<ListGamesResponse>;
  get: (payload: unknown) => Promise<GetGameResponse>;
} {
  return {
    async list() {
      const games: ListGamesResponse["games"] = [];
      for (const worldId of await names(gamesDir)) {
        if (!WorldIdSlug.safeParse(worldId).success) continue;
        for (const gameId of await names(path.join(gamesDir, worldId))) {
          // Slug check also skips ".tmp-*" staging directories.
          if (!GameIdSlug.safeParse(gameId).success) continue;
          const bp = await readBlueprint(path.join(gamesDir, worldId, gameId, "blueprint.json"));
          if (!bp) continue;
          const { title, logline, createdAt } = bp.meta;
          games.push({ gameId, worldId, title, logline, createdAt });
        }
      }
      games.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
      return { games };
    },
    get(payload) {
      // Throws synchronously on a bad slug, before any path is built.
      const { worldId, gameId } = GetGameRequest.parse(payload);
      return (async () => {
        const blueprint = await readBlueprint(
          path.join(gamesDir, worldId, gameId, "blueprint.json"),
        );
        if (!blueprint) throw new Error("Game not found");
        return { blueprint };
      })();
    },
  };
}
