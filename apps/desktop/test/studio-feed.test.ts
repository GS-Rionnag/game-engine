/**
 * WO12.R5-bug1 regression: in `npm run dev` the round card never appeared. The Studio screen made its event feed per
 * mount and disposed it in an effect cleanup; React's StrictMode (development builds) runs every effect's setup,
 * cleanup and setup again on the same component instance, so the feed was dead before the first build started and the
 * Burrow never heard an event. The packaged app (production React) never double-mounts, so the e2e passed.
 */
import { readFileSync } from "node:fs";
import type { EngineEvent } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import { feedFor } from "../src/renderer/studio/studio-model";

const at = "2026-12-07T00:00:00.000Z";
const ev = (type: string, seq: number): EngineEvent =>
  ({ type, buildId: "b1", seq, at, prompt: "p" }) as EngineEvent;

function fakeCe() {
  const listeners = new Set<(e: EngineEvent) => void>();
  return {
    onEvent(cb: (e: EngineEvent) => void) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    emit(e: EngineEvent) {
      for (const l of [...listeners]) l(e);
    },
    listeners,
  };
}

describe("the Studio's event feed survives StrictMode's double mount", () => {
  it("one feed per event source for the renderer's life; a late subscriber replays the whole build", () => {
    const ce = fakeCe();
    // StrictMode: render → effects → cleanup → effects again, all on the same instance. Each render asks for the feed.
    const first = feedFor(ce);
    const second = feedFor(ce);
    expect(second).toBe(first);
    expect(ce.listeners.size).toBe(1);
    // The start: the host emits the build's first events before the start is answered.
    first.capture();
    ce.emit(ev("build.started", 0));
    ce.emit(ev("questions.asked", 1));
    // The Burrow subscribes once the reply names the build (and again, under StrictMode).
    const seen: string[] = [];
    const off = second.source("b1")((e) => seen.push(e.type));
    off();
    const again: string[] = [];
    second.source("b1")((e) => again.push(e.type));
    ce.emit(ev("brief.proposed", 2));
    expect(seen).toEqual(["build.started", "questions.asked"]);
    expect(again).toEqual(["build.started", "questions.asked", "brief.proposed"]);
  });

  it("the Studio screen takes the app's feed and never disposes it on unmount", () => {
    const src = readFileSync(
      new URL("../src/renderer/screens/Studio.tsx", import.meta.url),
      "utf8",
    );
    expect(src).toContain("feedFor(window.ce)");
    expect(src).not.toMatch(/\.dispose\(\)/);
    expect(src).not.toContain("createBuildFeed(");
  });
});
