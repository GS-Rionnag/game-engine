import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDismissTimer } from "./toast-timer";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("createDismissTimer", () => {
  it("fires once after the duration", () => {
    const done = vi.fn();
    createDismissTimer(1000, done);
    vi.advanceTimersByTime(999);
    expect(done).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(done).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(5000);
    expect(done).toHaveBeenCalledTimes(1);
  });

  it("pauses and resumes with the time that was left", () => {
    const done = vi.fn();
    const t = createDismissTimer(1000, done);
    vi.advanceTimersByTime(400);
    t.pause();
    vi.advanceTimersByTime(10_000);
    expect(done).not.toHaveBeenCalled();
    t.resume();
    vi.advanceTimersByTime(599);
    expect(done).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(done).toHaveBeenCalledTimes(1);
  });

  it("ignores repeated pause and resume calls", () => {
    const done = vi.fn();
    const t = createDismissTimer(1000, done);
    t.resume();
    vi.advanceTimersByTime(300);
    t.pause();
    t.pause();
    vi.advanceTimersByTime(300);
    t.resume();
    t.resume();
    vi.advanceTimersByTime(700);
    expect(done).toHaveBeenCalledTimes(1);
  });

  it("never fires once cancelled, even after resume", () => {
    const done = vi.fn();
    const t = createDismissTimer(1000, done);
    t.cancel();
    t.resume();
    vi.advanceTimersByTime(5000);
    expect(done).not.toHaveBeenCalled();
  });
});
