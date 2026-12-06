import path from "node:path";

/**
 * Resolves a path the user typed on the command line. `npm run` starts the script with the
 * package directory as cwd, but sets INIT_CWD to where the user ran npm, so that wins.
 */
export function resolveCliPath(p: string, env: NodeJS.ProcessEnv = process.env): string {
  return path.resolve(env.INIT_CWD || process.cwd(), p);
}
