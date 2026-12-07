import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { gameFrameCsp } from "@ce/engine";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  GAME_ORIGIN,
  gamePageUrl,
  gameSchemeHandler,
  pageScripts,
  resolveGameAsset,
  SHELL_CSP,
  SHELL_ORIGIN,
  SHELL_URL,
} from "../src/main/game-scheme";

const KEY = "c".repeat(64);
const OTHER = "d".repeat(64);
const DIST = { worldId: "synthetic", gameId: "toy-20261207-abc123", distKey: KEY };
const base = `${GAME_ORIGIN}/synthetic/toy-20261207-abc123`;
const PAGE =
  '<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>T</title>\n</head>\n<body>\n' +
  '<script src="ce-bridge.js"></script>\n<script src="game.js"></script>\n</body>\n</html>\n';

let root: string;
beforeAll(() => {
  root = mkdtempSync(path.join(tmpdir(), "ce-game-scheme-"));
  for (const key of [KEY, OTHER]) {
    const dir = path.join(root, "synthetic", "toy-20261207-abc123", "dist", key);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "index.html"), PAGE);
    writeFileSync(path.join(dir, "game.js"), "/* game */");
    writeFileSync(path.join(dir, "ce-bridge.js"), "/* bridge */");
    writeFileSync(path.join(dir, "secret.js"), "/* not listed */");
  }
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const get = (h: (r: Request) => Promise<Response>, url: string, method = "GET") =>
  h(new Request(url, { method }));

describe("resolveGameAsset", () => {
  it("maps a game URL to the dist file", () => {
    const r = resolveGameAsset(`${base}/${KEY}/game.js`, "GET", root);
    expect(r).toEqual({
      ok: true,
      dist: DIST,
      file: "game.js",
      path: path.join(root, "synthetic", "toy-20261207-abc123", "dist", KEY, "game.js"),
      contentType: "text/javascript; charset=utf-8",
    });
  });

  it.each([
    [`${base}/${KEY}/../../x/game.js`, 404],
    [`${base}/${KEY}/%2e%2e/game.js`, 404],
    [`${base}/${KEY}/sub/game.js`, 404],
    [`${base}/${KEY}/.hidden.js`, 404],
    [`${base}/${KEY}/game.json`, 404],
    [`${base}/${KEY.toUpperCase()}/game.js`, 404],
    [`${GAME_ORIGIN}/Bad_World/toy/${KEY}/game.js`, 404],
    [`${base}/${KEY}`, 404],
    [`ce-game://other/synthetic/toy-20261207-abc123/${KEY}/game.js`, 404],
    [`ce-game://game:8080/synthetic/toy-20261207-abc123/${KEY}/game.js`, 404],
    [`ce-player://game/synthetic/toy-20261207-abc123/${KEY}/game.js`, 404],
    ["not a url", 400],
  ])("refuses %s", (url, status) => {
    expect(resolveGameAsset(url, "GET", root)).toEqual({ ok: false, status });
  });

  it("allows GET and HEAD only", () => {
    expect(resolveGameAsset(`${base}/${KEY}/index.html`, "HEAD", root)).toMatchObject({ ok: true });
    expect(resolveGameAsset(`${base}/${KEY}/index.html`, "POST", root)).toEqual({
      ok: false,
      status: 405,
    });
  });

  it("reads the page's script list", () => {
    expect(pageScripts(PAGE)).toEqual(["ce-bridge.js", "game.js"]);
    expect(pageScripts('<script src="../x.js"></script><script src="a b.js"></script>')).toEqual(
      [],
    );
  });
});

describe("gameSchemeHandler", () => {
  const appCsp = gameFrameCsp(GAME_ORIGIN, "ce-app://app");

  it("serves the page and the scripts it lists, with the game-frame CSP", async () => {
    const h = gameSchemeHandler(root, { frameAncestors: "ce-app://app" });
    for (const f of ["index.html", "game.js", "ce-bridge.js"]) {
      const r = await get(h, `${base}/${KEY}/${f}`);
      expect(r.status).toBe(200);
      expect(r.headers.get("content-security-policy")).toBe(appCsp);
      expect(r.headers.get("x-content-type-options")).toBe("nosniff");
      expect(r.headers.get("cache-control")).toBe("no-store");
    }
    expect(await (await get(h, `${base}/${KEY}/game.js`)).text()).toBe("/* game */");
    const head = await get(h, `${base}/${KEY}/game.js`, "HEAD");
    expect(head.status).toBe(200);
  });

  it("refuses files the page does not list, missing dists, and errors without detail", async () => {
    const h = gameSchemeHandler(root, { frameAncestors: "ce-app://app" });
    const unlisted = await get(h, `${base}/${KEY}/secret.js`);
    expect(unlisted.status).toBe(404);
    expect(await unlisted.text()).toBe("");
    expect(unlisted.headers.get("content-security-policy")).toBe(appCsp);
    expect((await get(h, `${base}/${"e".repeat(64)}/index.html`)).status).toBe(404);
    expect((await get(h, `${base}/${KEY}/index.html`, "POST")).status).toBe(405);
  });

  it("a pool handler serves only its dist, and its shell page", async () => {
    const h = gameSchemeHandler(root, {
      frameAncestors: SHELL_ORIGIN,
      only: DIST,
      shell: { width: 640, height: 360 },
    });
    expect((await get(h, `${base}/${KEY}/index.html`)).status).toBe(200);
    expect((await get(h, `${base}/${OTHER}/index.html`)).status).toBe(404);
    const shell = await get(h, SHELL_URL);
    expect(shell.status).toBe(200);
    expect(shell.headers.get("content-security-policy")).toBe(SHELL_CSP);
    const html = await shell.text();
    expect(html).toContain(
      `<iframe sandbox="allow-scripts" allow="" width="640" height="360" src="${gamePageUrl(DIST)}"></iframe>`,
    );
    expect(html).not.toContain("<script");
    expect((await get(h, `${SHELL_ORIGIN}/other.html`)).status).toBe(404);
    const game = await get(h, `${base}/${KEY}/index.html`);
    expect(game.headers.get("content-security-policy")).toContain(
      `frame-ancestors ${SHELL_ORIGIN}`,
    );
    // Without `shell`, nothing is served on the shell host.
    const board = gameSchemeHandler(root, { frameAncestors: "ce-app://app" });
    expect((await get(board, SHELL_URL)).status).toBe(404);
  });
});
