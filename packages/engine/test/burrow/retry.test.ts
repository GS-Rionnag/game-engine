import { ProviderError, ProviderErrorKind } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import {
  backoffMs,
  classify,
  MAX_BACKOFF_RETRIES,
  MAX_WATCHDOG_RETRIES,
  type RetryDecision,
  WatchdogError,
} from "../../src/burrow";

/** The expected first-attempt action for every ProviderError kind. A new kind fails typecheck here. */
const FIRST_ATTEMPT: Record<ProviderErrorKind, RetryDecision["action"]> = {
  "not-installed": "fail",
  "not-signed-in": "pause",
  "rate-limited": "pause",
  "bad-output": "to-director",
  exited: "retry",
  cancelled: "fail",
  timeout: "retry",
  overloaded: "retry",
};

describe("classify: every ProviderError kind is mapped", () => {
  for (const kind of ProviderErrorKind.options) {
    it(`maps "${kind}"`, () => {
      expect(Object.keys(FIRST_ATTEMPT)).toContain(kind);
      const d = classify(new ProviderError(kind, "raw message"), 1);
      expect(d.action).toBe(FIRST_ATTEMPT[kind]);
    });
  }

  it("the expected table covers exactly the real kind list", () => {
    expect(Object.keys(FIRST_ATTEMPT).sort()).toEqual([...ProviderErrorKind.options].sort());
  });

  it("never leaks raw stderr into a reason", () => {
    for (const kind of ProviderErrorKind.options) {
      for (const attempt of [1, 2, 3, 4, 5]) {
        const d = classify(new ProviderError(kind, "SECRET-STDERR", "SECRET-DETAIL"), attempt);
        if ("reason" in d) expect(d.reason).not.toMatch(/SECRET/);
      }
    }
  });
});

describe("classify: retries with backoff", () => {
  it("overloaded retries with 10s, 20s, 40s then fails", () => {
    const err = new ProviderError("overloaded", "529");
    expect(classify(err, 1)).toEqual({ action: "retry", kind: "overloaded", delayMs: 10_000 });
    expect(classify(err, 2)).toEqual({ action: "retry", kind: "overloaded", delayMs: 20_000 });
    expect(classify(err, 3)).toEqual({ action: "retry", kind: "overloaded", delayMs: 40_000 });
    const d = classify(err, 4);
    expect(d.action).toBe("fail");
  });

  it("a crash (process exited) retries as `crash` with the same backoff", () => {
    const err = new ProviderError("exited", "Claude exited with code 1");
    expect(classify(err, 1)).toEqual({ action: "retry", kind: "crash", delayMs: 10_000 });
    expect(classify(err, 3)).toEqual({ action: "retry", kind: "crash", delayMs: 40_000 });
    expect(classify(err, MAX_BACKOFF_RETRIES + 1).action).toBe("fail");
  });

  it("backoffMs is min(10s·2^(n−1), 120s)", () => {
    expect([1, 2, 3, 4, 5].map(backoffMs)).toEqual([10_000, 20_000, 40_000, 80_000, 120_000]);
    expect(backoffMs(6)).toBe(120_000);
    expect(backoffMs(40)).toBe(120_000);
  });

  it("backoffMs treats attempt < 1 as the first attempt", () => {
    expect(backoffMs(0)).toBe(10_000);
    expect(backoffMs(-3)).toBe(10_000);
  });

  it("the retry limit is 3", () => {
    expect(MAX_BACKOFF_RETRIES).toBe(3);
  });
});

describe("classify: watchdog", () => {
  it("retries at most 2 times, then goes to the Director", () => {
    const err = new WatchdogError();
    expect(MAX_WATCHDOG_RETRIES).toBe(2);
    expect(classify(err, 1)).toEqual({ action: "retry", kind: "watchdog", delayMs: 0 });
    expect(classify(err, 2)).toEqual({ action: "retry", kind: "watchdog", delayMs: 0 });
    expect(classify(err, 3).action).toBe("to-director");
    expect(classify(err, 9).action).toBe("to-director");
  });

  it("a provider timeout is treated as a hung run (watchdog)", () => {
    const err = new ProviderError("timeout", "did not finish");
    expect(classify(err, 1)).toEqual({ action: "retry", kind: "watchdog", delayMs: 0 });
    expect(classify(err, 3).action).toBe("to-director");
  });
});

describe("classify: pauses", () => {
  it("rate-limited pauses for quota and carries resumesAt in ms (resetsAt is epoch seconds)", () => {
    const d = classify(new ProviderError("rate-limited", "limit", undefined, 1796507400), 1);
    expect(d).toEqual({ action: "pause", reason: "quota", resumesAt: 1796507400 * 1000 });
  });

  it("converts a real epoch-seconds reset to ms exactly once", () => {
    const d = classify(new ProviderError("rate-limited", "limit", undefined, 60), 1);
    expect(d).toEqual({ action: "pause", reason: "quota", resumesAt: 60_000 });
  });

  it("leaves resumesAt out when the error carries none", () => {
    const d = classify(new ProviderError("rate-limited", "limit"), 1);
    expect(d).toEqual({ action: "pause", reason: "quota" });
    expect("resumesAt" in d).toBe(false);
  });

  it("rate-limited pauses on every attempt (the quota module counts waits)", () => {
    expect(classify(new ProviderError("rate-limited", "limit"), 7).action).toBe("pause");
  });

  it("not signed in pauses the crew for auth", () => {
    expect(classify(new ProviderError("not-signed-in", "x"), 1)).toEqual({
      action: "pause",
      reason: "auth",
    });
  });

  it("not installed fails with a plain install reason, not an auth pause", () => {
    expect(classify(new ProviderError("not-installed", "x"), 1)).toEqual({
      action: "fail",
      reason: "Claude Code isn't installed. Install it, then try again.",
    });
    expect(classify(new ProviderError("not-installed", "x"), 3).action).toBe("fail");
  });
});

describe("classify: output and unknown errors", () => {
  it("bad-output goes to the Director (covers 'success without structured_output')", () => {
    const d = classify(
      new ProviderError("bad-output", "Claude result has no structured_output"),
      1,
    );
    expect(d.action).toBe("to-director");
    if (d.action === "to-director") expect(d.reason.length).toBeGreaterThan(0);
  });

  it("a cancelled run fails (the engine decides; no retry)", () => {
    expect(classify(new ProviderError("cancelled", "Run cancelled"), 1).action).toBe("fail");
  });

  it("an AbortError fails as cancelled", () => {
    const e = Object.assign(new Error("aborted"), { name: "AbortError" });
    expect(classify(e, 1)).toEqual({ action: "fail", reason: "The run was cancelled." });
  });

  it("unknown errors fail with a plain reason", () => {
    for (const e of [new Error("kaboom: stack trace here"), "string", 42, null, undefined, {}]) {
      const d = classify(e, 1);
      expect(d.action).toBe("fail");
      if (d.action === "fail") {
        expect(d.reason).toBe("The run failed for an unknown reason.");
      }
    }
  });

  it("recognises a ProviderError-shaped plain object (e.g. from toShape)", () => {
    const shape = new ProviderError("rate-limited", "x", undefined, 5).toShape();
    expect(classify(shape, 1)).toEqual({ action: "pause", reason: "quota", resumesAt: 5000 });
  });

  it("an unknown kind string fails rather than throwing", () => {
    expect(classify({ kind: "brand-new-kind", message: "x" }, 1).action).toBe("fail");
  });
});
