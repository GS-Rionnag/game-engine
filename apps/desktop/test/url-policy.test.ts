import { describe, expect, it } from "vitest";
import { frameNavigationAllowed, isAllowedSignInUrl, originOf } from "../src/main/url-policy";

describe("originOf", () => {
  it.each([
    ["ce-app://main/index.html", "ce-app://main"],
    ["ce-app://main", "ce-app://main"],
    ["ce-player://player/index.html?x#y", "ce-player://player"],
    ["http://localhost:5173/src/main.tsx", "http://localhost:5173"],
    ["https://example.com:443/", "https://example.com"],
  ])("%s -> %s", (url, origin) => {
    expect(originOf(url)).toBe(origin);
  });

  it.each(["garbage", "", "about:blank", "data:text/html,x", "file:///C:/x"])(
    "returns null for %j",
    (url) => {
      expect(originOf(url)).toBeNull();
    },
  );
});

describe("isAllowedSignInUrl", () => {
  it.each([
    "https://claude.ai/oauth/authorize?code=true&client_id=x",
    "https://claude.com/cai/oauth/authorize",
    "https://platform.claude.com/oauth/authorize?state=abc",
    "https://console.anthropic.com/oauth/authorize",
    "https://sso.login.anthropic.com/start",
  ])("allows %s", (url) => {
    expect(isAllowedSignInUrl(url)).toBe(true);
  });

  it.each([
    "http://claude.ai/login",
    "https://claude.ai.evil.com/login",
    "https://evilclaude.ai/login",
    "https://notanthropic.com/login",
    "https://anthropic.com.evil.net/login",
    "https://user:pass@claude.ai/login",
    "https://user@claude.ai/login",
    "https://claude.ai:8443/login",
    "https://www.claude.ai/login",
    "javascript:alert(1)",
    "ce-app://main/index.html",
    "file:///C:/x",
    "garbage",
    "",
  ])("refuses %j", (url) => {
    expect(isAllowedSignInUrl(url)).toBe(false);
  });
});

describe("frameNavigationAllowed (main's will-frame-navigate)", () => {
  const app = "ce-app://main";
  const policy = {
    isAppUrl: (u: string) => u.startsWith(`${app}/`),
    playerUrl: "ce-player://frame/index.html",
    gameOrigin: "ce-game://game",
    shellUrl: "ce-game://shell/index.html",
  };
  const game = "ce-game://game/quillbarrow/lantern/abc/index.html";
  const sub = (url: string, parentUrl: string, isTop = true) =>
    frameNavigationAllowed({ isMainFrame: false, url, parent: { url: parentUrl, isTop } }, policy);

  it("lets the app frame a game page and the player page, and a pool shell frame a game page", () => {
    expect(sub(game, `${app}/index.html`)).toBe(true);
    expect(sub(policy.playerUrl, `${app}/index.html`)).toBe(true);
    expect(sub(game, policy.shellUrl)).toBe(true);
    expect(
      frameNavigationAllowed({ isMainFrame: true, url: `${app}/index.html`, parent: null }, policy),
    ).toBe(true);
  });

  it("refuses the shell as a subframe, a nested game frame, other sites and a main-frame escape", () => {
    expect(sub(policy.shellUrl, `${app}/index.html`)).toBe(false);
    expect(sub("ce-game://shell/other.html", `${app}/index.html`)).toBe(false);
    // A game page inside a game page (the parent is not the window's main frame), or framed by a game page.
    expect(sub(game, game, false)).toBe(false);
    expect(sub(game, game, true)).toBe(false);
    expect(sub(game, `${app}/index.html`, false)).toBe(false);
    expect(sub("https://example.com/", `${app}/index.html`)).toBe(false);
    expect(sub("ce-game://gamex/quillbarrow/x/abc/index.html", `${app}/index.html`)).toBe(false);
    expect(sub(policy.playerUrl, policy.shellUrl)).toBe(false);
    expect(frameNavigationAllowed({ isMainFrame: true, url: game, parent: null }, policy)).toBe(
      false,
    );
    expect(frameNavigationAllowed({ isMainFrame: false, url: game, parent: null }, policy)).toBe(
      false,
    );
  });
});
