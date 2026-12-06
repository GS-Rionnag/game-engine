import { describe, expect, it } from "vitest";
import { isAllowedSignInUrl, originOf } from "../src/main/url-policy";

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
