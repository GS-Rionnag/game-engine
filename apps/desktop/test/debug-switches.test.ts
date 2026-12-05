import { describe, expect, it } from "vitest";
import { findForbiddenDebugSwitch } from "../src/main/debug-switches";

describe("findForbiddenDebugSwitch", () => {
  it("ignores a normal command line", () => {
    expect(findForbiddenDebugSwitch(["app.exe", "--no-sandbox"])).toBeUndefined();
  });
  it.each([
    "--remote-debugging-port=9222",
    "--remote-debugging-port",
    "--remote-debugging-pipe",
    "--inspect",
    "--inspect=5858",
    "--inspect-brk=0",
    "--inspect-publish-uid=http",
  ])("flags %s", (arg) => {
    expect(findForbiddenDebugSwitch(["app.exe", arg])).toBe(arg);
  });
  it("does not flag look-alikes", () => {
    expect(
      findForbiddenDebugSwitch(["--inspector-x", "--my-remote-debugging-port"]),
    ).toBeUndefined();
  });
});
