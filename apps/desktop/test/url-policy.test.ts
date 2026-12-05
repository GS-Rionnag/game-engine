import { describe, expect, it } from "vitest";
import { originOf } from "../src/main/url-policy";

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
