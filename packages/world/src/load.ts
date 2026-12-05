import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { WorldPack } from "@ce/contracts";

const FILES = {
  meta: "world.json",
  characters: "characters.json",
  places: "places.json",
  objects: "objects.json",
  events: "events.json",
  rules: "rules.json",
} as const;

export async function loadWorldPack(dir: string): Promise<WorldPack> {
  const raw: Record<string, unknown> = {};
  for (const [key, file] of Object.entries(FILES)) {
    try {
      raw[key] = JSON.parse(await readFile(join(dir, file), "utf8"));
    } catch (error) {
      throw new Error(`world pack file ${file}: ${(error as Error).message}`, { cause: error });
    }
  }
  const parsed = WorldPack.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const path = issue?.path ?? [];
    const file = FILES[String(path[0]) as keyof typeof FILES] ?? "world pack";
    throw new Error(`world pack file ${file}: ${path.join(".")}: ${issue?.message}`, {
      cause: parsed.error,
    });
  }
  return parsed.data;
}
