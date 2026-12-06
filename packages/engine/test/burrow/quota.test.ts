import { describe, expect, it } from "vitest";
import {
  initialQuota,
  onRateEvent,
  QUOTA_CLEAN_MS,
  QUOTA_MAX_WAIT_MS,
  type QuotaState,
  tick,
} from "../../src/burrow";

const CAP = 8;
const T0 = 1_800_000_000_000;
const MIN = 60_000;
const high = { status: "allowed_warning", utilization: 0.85 };

describe("initialQuota", () => {
  it("starts unthrottled with no waits", () => {
    expect(initialQuota(CAP)).toEqual({ throttle: 8, cleanSince: 0, waits: 0 });
  });
});

describe("AIMD", () => {
  it("halves at utilization ≥ 0.8, never below 1, and starts the clean timer", () => {
    let q: QuotaState = initialQuota(CAP);
    q = onRateEvent(q, { status: "allowed", utilization: 0.8 }, T0, CAP).q;
    expect(q).toMatchObject({ throttle: 4, cleanSince: T0 });
    q = onRateEvent(q, high, T0 + 1, CAP).q;
    expect(q.throttle).toBe(2);
    q = onRateEvent(q, high, T0 + 2, CAP).q;
    q = onRateEvent(q, high, T0 + 3, CAP).q;
    expect(q.throttle).toBe(1);
  });

  it("leaves the throttle and the clean timer alone below 0.8 or with no utilization", () => {
    const q: QuotaState = { throttle: 4, cleanSince: T0, waits: 0 };
    expect(onRateEvent(q, { status: "allowed", utilization: 0.79 }, T0 + MIN, CAP).q).toEqual(q);
    expect(onRateEvent(q, { status: "allowed" }, T0 + MIN, CAP).q).toEqual(q);
  });

  it("clamps a throttle above a lowered cap before halving", () => {
    const q: QuotaState = { throttle: 8, cleanSince: 0, waits: 0 };
    expect(onRateEvent(q, high, T0, 4).q.throttle).toBe(2);
  });

  it("recovers +1 per full 2 clean minutes, capped", () => {
    let q: QuotaState = { throttle: 2, cleanSince: T0, waits: 0 };
    expect(tick(q, T0 + QUOTA_CLEAN_MS - 1, CAP)).toEqual(q);
    q = tick(q, T0 + QUOTA_CLEAN_MS, CAP);
    expect(q).toEqual({ throttle: 3, cleanSince: T0 + QUOTA_CLEAN_MS, waits: 0 });
    // 6.5 minutes later: three full periods, +3; the half minute carries.
    q = tick(q, T0 + 8 * MIN + 30_000, CAP);
    expect(q).toEqual({ throttle: 6, cleanSince: T0 + 8 * MIN, waits: 0 });
    q = tick(q, T0 + 60 * MIN, CAP);
    expect(q.throttle).toBe(CAP);
    expect(tick(q, T0 + 90 * MIN, CAP)).toBe(q);
  });

  it("a new high reading resets the clean timer", () => {
    let q: QuotaState = onRateEvent(initialQuota(CAP), high, T0, CAP).q; // 4
    q = tick(q, T0 + 3 * MIN, CAP);
    expect(q.throttle).toBe(5);
    q = onRateEvent(q, high, T0 + 3 * MIN, CAP).q; // 2, timer restarts at 3 min
    expect(q).toMatchObject({ throttle: 2, cleanSince: T0 + 3 * MIN });
    expect(tick(q, T0 + 4 * MIN, CAP).throttle).toBe(2);
    expect(tick(q, T0 + 5 * MIN, CAP).throttle).toBe(3);
  });

  it("pulls a throttle above a lowered cap down to it", () => {
    const q: QuotaState = { throttle: 8, cleanSince: T0, waits: 0 };
    expect(tick(q, T0, 4).throttle).toBe(4);
  });
});

describe("rejected", () => {
  const rejected = (resetsAt?: number) => ({
    status: "rejected",
    utilization: 1,
    ...(resetsAt === undefined ? {} : { resetsAt }),
  });

  it("pauses until resetsAt (epoch seconds from the CLI) and counts a wait", () => {
    const resetMs = T0 + 40 * MIN;
    const r = onRateEvent(initialQuota(CAP), rejected(resetMs / 1000), T0, CAP);
    expect(r.fail).toBeUndefined();
    expect(r.pauseUntil).toBe(resetMs);
    expect(r.q.waits).toBe(1);
    // The clean timer starts when the crew resumes, and utilization 1 halved the throttle.
    expect(r.q).toMatchObject({ throttle: 4, cleanSince: resetMs });
  });

  it("also takes epoch milliseconds", () => {
    const resetMs = T0 + 10 * MIN;
    expect(onRateEvent(initialQuota(CAP), rejected(resetMs), T0, CAP).pauseUntil).toBe(resetMs);
  });

  it("does not halve when the rejection carries no high utilization", () => {
    const r = onRateEvent(
      initialQuota(CAP),
      { status: "rejected", resetsAt: (T0 + MIN) / 1000 },
      T0,
      CAP,
    );
    expect(r.q.throttle).toBe(CAP);
    expect(r.pauseUntil).toBe(T0 + MIN);
  });

  it("allows two waits and fails the third", () => {
    let q = initialQuota(CAP);
    for (let i = 1; i <= 2; i++) {
      const r = onRateEvent(q, rejected((T0 + i * 30 * MIN) / 1000), T0 + i * 30 * MIN - MIN, CAP);
      expect(r.fail).toBeUndefined();
      expect(r.q.waits).toBe(i);
      q = r.q;
    }
    const third = onRateEvent(q, rejected((T0 + 200 * MIN) / 1000), T0 + 100 * MIN, CAP);
    expect(third.fail).toMatch(/usage limit/i);
    expect(third.pauseUntil).toBeUndefined();
  });

  it("fails when the reset is more than 24 h away, passes at exactly 24 h", () => {
    const far = onRateEvent(
      initialQuota(CAP),
      rejected((T0 + QUOTA_MAX_WAIT_MS + 1000) / 1000),
      T0,
      CAP,
    );
    expect(far.fail).toMatch(/more than a day/i);
    expect(far.pauseUntil).toBeUndefined();
    expect(far.q.waits).toBe(0);
    const edge = onRateEvent(initialQuota(CAP), rejected((T0 + QUOTA_MAX_WAIT_MS) / 1000), T0, CAP);
    expect(edge.fail).toBeUndefined();
    expect(edge.pauseUntil).toBe(T0 + QUOTA_MAX_WAIT_MS);
  });

  it("a rejection with no reset time pauses for a short default", () => {
    const r = onRateEvent(initialQuota(CAP), { status: "rejected" }, T0, CAP);
    expect(r.pauseUntil).toBe(T0 + 5 * MIN);
    expect(r.q.waits).toBe(1);
  });

  it("a reset already in the past pauses no further than now", () => {
    const r = onRateEvent(initialQuota(CAP), rejected((T0 - 5000) / 1000), T0, CAP);
    expect(r.pauseUntil).toBe(T0);
  });
});
