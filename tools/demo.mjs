#!/usr/bin/env node
// `npm run demo`: the app in dev with the scripted studio (fake Claude CLI v2 + its default demo bots, Lantern Run),
// end to end through the question round, the brief and the starter live on the board, without touching the owner's
// real Claude config, settings or games. Everything lives in a fresh temp folder, removed when the app exits:
//   - a demo home with a signed-in `.claude_work` (first-run discovery makes it the default account),
//   - fresh bot run numbers, user data and games folders,
//   - the synthetic mystery world as the studio's world (never the bundled worlds/quillbarrow/data).
// The Canvas game kit (engine-free, built offline from the workspace in about a second) is built first, so games build
// without `npm run kit:install`. Extra env (e.g. CE_HIDDEN=1) passes through.
import { spawn, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
/** The one world the studio builds in (renderer `WORLD_ID`). */
const WORLD_ID = "quillbarrow";

const kit = spawnSync(
  process.execPath,
  [path.join(repo, "tools/game-kit/build.mjs"), "--flavor", "canvas"],
  {
    cwd: repo,
    stdio: "inherit",
  },
);
if (kit.status !== 0) process.exit(kit.status ?? 1);

const root = mkdtempSync(path.join(tmpdir(), "ce-demo-"));
const dir = (name) => {
  const d = path.join(root, name);
  mkdirSync(d, { recursive: true });
  return d;
};
const home = dir("home");
const account = path.join(home, ".claude_work");
mkdirSync(account);
writeFileSync(path.join(account, "settings.json"), "{}");
writeFileSync(path.join(account, ".fake-signed-in"), "");
const worlds = dir("worlds");
cpSync(
  path.join(repo, "packages/engine/test/fixtures/mystery-dataset/data"),
  path.join(worlds, WORLD_ID, "data"),
  { recursive: true },
);

const env = Object.fromEntries(
  Object.entries(process.env).filter(
    ([name]) =>
      !["CLAUDE_CONFIG_DIR", "FAKE_CLAUDE_BOT_DIR", "FAKE_CLAUDE_BOT_FAULTS"].includes(
        name.toUpperCase(),
      ),
  ),
);
Object.assign(env, {
  CE_KIT_FLAVOR: "canvas",
  CE_CLAUDE_PATH: path.join(repo, "packages/engine/test/fixtures/fake-claude.mjs"),
  FAKE_CLAUDE_STUDIO: "1",
  FAKE_CLAUDE_BOT_STATE: dir("bot-runs"),
  CE_DISCOVERY_HOME: home,
  CE_USER_DATA_DIR: dir("user-data"),
  CE_GAMES_DIR: dir("games"),
  CE_WORLDS_DIR: worlds,
});

console.log(`[demo] scripted studio; everything in ${root} (removed on exit)`);
const app = spawn("npm", ["run", "dev"], { cwd: repo, env, stdio: "inherit", shell: true });
const cleanup = () => {
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    // A file still held by a closing process: the OS temp cleaner takes it later.
  }
};
app.on("exit", (code) => {
  cleanup();
  process.exit(code ?? 0);
});
// Ctrl+C reaches the app too: stay until it has exited, so the temp folder is still removed.
process.on("SIGINT", () => {});
