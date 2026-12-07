/**
 * Q2 (R/Q plan C29): evidence verification on the REAL game-kit runtime, headless. A critic's session is recorded
 * (`recordingSession`), and each finding's evidence is replayed in a fresh window from the session's own inputs.
 */
import type { EvidenceRef, Finding } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import { verifyEvidence } from "../../src/play/evidence";
import { createPlaySessionLog, recordingSession } from "../../src/play/log";
import { openPlaySession } from "../../src/play/session";
import { KIT_DIST, KIT_GAME, kitPort, memoryBlobs } from "./kit-port";

const finding = (evidence: EvidenceRef[]): Finding => ({
  severity: "major",
  category: "controls",
  claim: "Something happens.",
  evidence,
  fixHint: "Fix it.",
  quip: "Hm.",
});

/** A critic's session: 30 frames right, a look, 30 more frames right; then a rewind to 20 and a different path. */
async function played() {
  const port = kitPort({ goal: 1e9 });
  const store = memoryBlobs();
  const s = recordingSession(
    await openPlaySession(port, KIT_DIST, KIT_GAME, store, { seed: 9, purpose: "critic" }),
    KIT_GAME.viewport,
  );
  await s.act({ actions: ["right"], frames: 30 });
  const look = await s.look();
  await s.act({ actions: ["right"], frames: 30 });
  const before = await s.log();
  await s.rewind(20);
  await s.act({ actions: ["left"], frames: 10 });
  const log = await s.log();
  s.close();
  return { port, log, before, shot: look.shotId };
}

const ctx = {
  game: KIT_GAME,
  fileLines: (p: string) => (p === "src/main.ts" ? 10 : undefined),
  slugExists: (slug: string) => slug === "lamp-keeper",
};

describe("evidence verification (C29)", () => {
  it("keeps each timeline the session played, its shots, and borrows the current one only for the snapshot", async () => {
    const { before, log, shot } = await played();
    expect(before.timelines.map((t) => t.endFrame)).toEqual([60]);
    // The pre-rewind timeline, then the current one (rewound to 20 + 10 frames left).
    expect(log.timelines.map((t) => t.endFrame)).toEqual([60, 30]);
    expect(log.seed).toBe(9);
    expect([...log.shots]).toEqual([shot]);
  });

  it("a state diff that the replay reproduces is verified; one that doesn't is unconfirmed", async () => {
    const { port, log } = await played();
    const diff = (paths: string[]): EvidenceRef => ({
      kind: "state-diff",
      fromFrame: 10,
      toFrame: 50,
      paths,
    });
    expect(
      await verifyEvidence(port, KIT_DIST, log, finding([diff(["sim.x", "player.x"])]), ctx),
    ).toBe("verified");
    expect(
      await verifyEvidence(port, KIT_DIST, log, finding([diff(["entities.gate.x"])]), ctx),
    ).toBe("unconfirmed");
    expect(await verifyEvidence(port, KIT_DIST, log, finding([diff(["sim.nothing"])]), ctx)).toBe(
      "unconfirmed",
    );
    // Each finding gets its own fresh window, closed after.
    expect(port.windows.slice(-3).every((w) => w.purpose === "critic" && w.closed)).toBe(true);
  });

  it("a frame on the rewound-away timeline still reproduces (each timeline is tried)", async () => {
    const { port, log } = await played();
    const r = await verifyEvidence(
      port,
      KIT_DIST,
      log,
      finding([{ kind: "state-diff", fromFrame: 25, toFrame: 55, paths: ["sim.x"] }]),
      ctx,
    );
    expect(r).toBe("verified");
  });

  it("text on screen at a frame: the capture replay renders it, or not", async () => {
    const { port, log } = await played();
    const text = (t: string, frame = 5): EvidenceRef => ({ kind: "text", frame, text: t });
    expect(await verifyEvidence(port, KIT_DIST, log, finding([text("reach the GATE")]), ctx)).toBe(
      "verified",
    );
    // x reaches 60 at frame 30 on the first timeline; "Halfway there" is drawn from then on.
    expect(
      await verifyEvidence(port, KIT_DIST, log, finding([text("Halfway there", 40)]), ctx),
    ).toBe("verified");
    expect(await verifyEvidence(port, KIT_DIST, log, finding([text("Game over")]), ctx)).toBe(
      "unconfirmed",
    );
  });

  it("shots, regions, files, slugs, frames and routes resolve only when what they name exists", async () => {
    const { port, log, shot } = await played();
    const v = (e: EvidenceRef[]) => verifyEvidence(port, KIT_DIST, log, finding(e), ctx);
    expect(await v([{ kind: "shot", shotId: shot }])).toBe("verified");
    expect(
      await v([{ kind: "region", shotId: shot, frame: 30, region: { x: 0, y: 0, w: 10, h: 10 } }]),
    ).toBe("verified");
    expect(
      await v([
        { kind: "region", shotId: shot, frame: 30, region: { x: 600, y: 0, w: 100, h: 10 } },
      ]),
    ).toBe("unconfirmed");
    expect(await v([{ kind: "shot", shotId: "f".repeat(64) }])).toBe("dropped");
    expect(await v([{ kind: "file", path: "src/main.ts", line: 3 }])).toBe("verified");
    expect(await v([{ kind: "file", path: "src/main.ts", line: 99 }])).toBe("unconfirmed");
    expect(await v([{ kind: "file", path: "src/none.ts" }])).toBe("dropped");
    expect(await v([{ kind: "slug", slug: "lamp-keeper" }])).toBe("verified");
    expect(await v([{ kind: "slug", slug: "nobody" }])).toBe("dropped");
    expect(await v([{ kind: "frame", frame: 45 }])).toBe("verified");
    expect(await v([{ kind: "frame", frame: 5000 }])).toBe("dropped");
    expect(await v([{ kind: "route", routeId: "r-9" }])).toBe("dropped");
    // One resolvable ref that reproduces and one that resolves nothing: verified (the other is ignored).
    expect(
      await v([
        { kind: "frame", frame: 45 },
        { kind: "slug", slug: "nobody" },
      ]),
    ).toBe("verified");
  });

  it("a window that won't open is retried once, then the finding is unverified-infra (never a downgrade)", async () => {
    const { port, log } = await played();
    const { PlayWindowError } = await import("../../src/play/port");
    const frame = finding([{ kind: "frame", frame: 45 }]);
    port.failOpen(new PlayWindowError("crashed", "gone"), 1);
    expect(await verifyEvidence(port, KIT_DIST, log, frame, ctx)).toBe("verified");
    port.failOpen(new PlayWindowError("crashed", "gone"), 2);
    expect(await verifyEvidence(port, KIT_DIST, log, frame, ctx)).toBe("unverified-infra");
    // A static ref that fails is still the finding's own fault.
    port.failOpen(new PlayWindowError("crashed", "gone"), 2);
    expect(
      await verifyEvidence(
        port,
        KIT_DIST,
        log,
        finding([
          { kind: "frame", frame: 45 },
          { kind: "file", path: "src/main.ts", line: 99 },
        ]),
        ctx,
      ),
    ).toBe("unconfirmed");
  });
});

describe("play session log", () => {
  it("issues route ids past every id it or the workbench knows", () => {
    const log = createPlaySessionLog();
    expect(log.nextRouteId(["r-4", undefined])).toBe("r-5");
    expect(log.nextRouteId([])).toBe("r-6");
    log.record({
      orderId: "t-1",
      dist: "a".repeat(64),
      seed: 1,
      route: {
        id: "r-20",
        hash: "a".repeat(64),
        route: { v: 1, seed: 1, endFrame: 1, won: true, events: [], checkpoints: [] },
      },
    });
    expect(log.nextRouteId()).toBe("r-21");
    expect(log.tester("t-1")?.seed).toBe(1);
  });
});
