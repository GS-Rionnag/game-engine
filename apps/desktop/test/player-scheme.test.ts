import { describe, expect, it } from "vitest";
import { PLAYER_FILES, playerCsp, resolvePlayerAsset } from "../src/main/player-scheme";

describe("resolvePlayerAsset", () => {
  it("serves index.html with an HTML content type", () => {
    expect(resolvePlayerAsset("ce-player://player/index.html", "GET")).toEqual({
      ok: true,
      file: "index.html",
      contentType: "text/html; charset=utf-8",
    });
  });

  it("serves the player bundle as JavaScript", () => {
    expect(resolvePlayerAsset("ce-player://player/player.js", "GET")).toEqual({
      ok: true,
      file: "player.js",
      contentType: "text/javascript; charset=utf-8",
    });
  });

  it("ignores query strings and fragments", () => {
    const r = resolvePlayerAsset("ce-player://player/index.html?v=1#x", "GET");
    expect(r).toMatchObject({ ok: true, file: "index.html" });
  });

  it("allows HEAD", () => {
    expect(resolvePlayerAsset("ce-player://player/index.html", "HEAD")).toMatchObject({ ok: true });
  });

  it.each([
    ["the root", "ce-player://player/"],
    ["an unlisted file", "ce-player://player/secret.js"],
    ["a directory traversal", "ce-player://player/../main/index.cjs"],
    ["an encoded traversal", "ce-player://player/%2e%2e/main/index.cjs"],
    ["an encoded separator", "ce-player://player/..%2fmain.cjs"],
    ["a backslash traversal", "ce-player://player/..\\..\\main.cjs"],
    ["a nested path", "ce-player://player/assets/index.html"],
    ["a case variant", "ce-player://player/INDEX.HTML"],
    ["a prototype key", "ce-player://player/__proto__"],
    ["another host", "ce-player://frame/index.html"],
    ["a port", "ce-player://player:8080/index.html"],
    ["credentials", "ce-player://user:pw@player/index.html"],
    ["another scheme", "ce-app://player/index.html"],
  ])("returns 404 for %s", (_name, url) => {
    expect(resolvePlayerAsset(url, "GET")).toEqual({ ok: false, status: 404 });
  });

  it.each([["garbage"], [""], ["ce-player://player:99999/index.html"]])(
    "returns 400 for an unparseable URL %j",
    (url) => {
      expect(resolvePlayerAsset(url, "GET")).toEqual({ ok: false, status: 400 });
    },
  );

  it.each(["POST", "PUT", "DELETE", "OPTIONS"])("returns 405 for %s", (method) => {
    expect(resolvePlayerAsset("ce-player://player/index.html", method)).toEqual({
      ok: false,
      status: 405,
    });
  });

  it("has a fixed allowlist of exactly the built frame files", () => {
    expect(Object.keys(PLAYER_FILES).sort()).toEqual(["index.html", "player.js"]);
  });
});

describe("playerCsp", () => {
  it("is exactly the specified policy for the app origin", () => {
    expect(playerCsp("ce-app://main")).toBe(
      "default-src 'none'; script-src ce-player://player 'wasm-unsafe-eval'; worker-src blob:; " +
        "img-src blob: data:; media-src blob: data:; font-src blob: data:; connect-src blob: data:; " +
        "base-uri 'none'; form-action 'none'; frame-ancestors ce-app://main",
    );
  });

  it("uses the dev server origin as the frame ancestor in dev", () => {
    expect(playerCsp("http://localhost:5173")).toMatch(/frame-ancestors http:\/\/localhost:5173$/);
  });

  it.each(["ce-app://main/x", "*", "'self'", "http://a b", "ce-app://main; script-src *"])(
    "rejects a non-origin ancestor %j",
    (origin) => {
      expect(() => playerCsp(origin)).toThrow();
    },
  );
});
