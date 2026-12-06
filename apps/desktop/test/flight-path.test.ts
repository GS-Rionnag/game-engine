import { describe, expect, it } from "vitest";
import {
  angleAt,
  createFlightPath,
  defaultArc,
  FLIGHT_TIMING,
  flightPose,
  leanAt,
  MUTE_AT,
  pointAt,
  springStep,
  tangentAt,
  toSvgPath,
} from "../src/renderer/components/motion/flight-path";

const A = { x: 0, y: 100 };
const B = { x: 200, y: 100 };

describe("flight path", () => {
  it("starts at `from` and ends at `to`", () => {
    const path = createFlightPath(A, { x: 120, y: 40 }, { arc: 30 });
    expect(pointAt(path, 0)).toEqual(A);
    const end = pointAt(path, 1);
    expect(end.x).toBeCloseTo(120, 9);
    expect(end.y).toBeCloseTo(40, 9);
  });

  it("peaks exactly `arc` px off the chord at the middle, upward for a positive arc", () => {
    const path = createFlightPath(A, B, { arc: 40 });
    const mid = pointAt(path, 0.5);
    expect(mid.x).toBeCloseTo(100, 9);
    expect(mid.y).toBeCloseTo(60, 9);
  });

  it("bulges upward whichever way it flies, and downward for a negative arc", () => {
    expect(pointAt(createFlightPath(B, A, { arc: 40 }), 0.5).y).toBeCloseTo(60, 9);
    expect(pointAt(createFlightPath(A, B, { arc: -40 }), 0.5).y).toBeCloseTo(140, 9);
    // Straight down: the bulge goes sideways, not up.
    const down = createFlightPath({ x: 50, y: 0 }, { x: 50, y: 200 }, { arc: 30 });
    expect(pointAt(down, 0.5).x).not.toBeCloseTo(50, 3);
    expect(pointAt(down, 0.5).y).toBeCloseTo(100, 9);
  });

  it("has length equal to the chord for a zero arc and longer for a bulge", () => {
    expect(createFlightPath(A, B, { arc: 0 }).length).toBeCloseTo(200, 6);
    const bent = createFlightPath(A, B, { arc: 60 });
    expect(bent.length).toBeGreaterThan(200);
    // A shallow parabola-like arc: close to the analytic length estimate, and never wildly longer.
    expect(bent.length).toBeLessThan(200 + 8 * 60 * 60 * 0.5 * 0.01 + 40);
  });

  it("gives unit tangents that point along the travel direction", () => {
    const path = createFlightPath(A, B, { arc: 50 });
    for (const t of [0, 0.25, 0.5, 0.75, 1]) {
      const v = tangentAt(path, t);
      expect(Math.hypot(v.x, v.y)).toBeCloseTo(1, 9);
      expect(v.x).toBeGreaterThan(0);
    }
    expect(tangentAt(path, 0.5).y).toBeCloseTo(0, 6);
    expect(tangentAt(path, 0).y).toBeLessThan(0);
    expect(tangentAt(path, 1).y).toBeGreaterThan(0);
    expect(angleAt(createFlightPath(A, B, { arc: 0 }), 0.5)).toBeCloseTo(0, 6);
  });

  it("leans instead of turning upside down when flying left", () => {
    const left = createFlightPath(B, A, { arc: 40 });
    expect(Math.abs(angleAt(left, 0.5))).toBeCloseTo(180, 3);
    expect(Math.abs(leanAt(left, 0.5))).toBeLessThan(1e-6);
    expect(Math.abs(leanAt(left, 0.1))).toBeLessThan(90);
  });

  it("clamps t and survives a zero-length flight", () => {
    const path = createFlightPath(A, A, { arc: 20 });
    expect(createFlightPath(A, A, { arc: 0 }).length).toBeCloseTo(0, 6);
    // With an arc a zero-length flight is a hop up and back down.
    expect(path.length).toBeCloseTo(40, 0);
    expect(tangentAt(path, 0.5)).toEqual({ x: 1, y: 0 });
    expect(pointAt(createFlightPath(A, B), -1)).toEqual(A);
    expect(Number.isFinite(pointAt(path, 0.5).x)).toBe(true);
  });

  it("derives a sensible default arc and serialises to an SVG cubic", () => {
    expect(defaultArc(10)).toBe(14);
    expect(defaultArc(200)).toBe(50);
    expect(defaultArc(5000)).toBe(96);
    expect(toSvgPath(createFlightPath(A, B, { arc: 0 }))).toMatch(
      /^M0 100C[-\d. ]+ [-\d. ]+ [-\d. ]+ [-\d. ]+ 200 100$/,
    );
  });
});

describe("springStep", () => {
  it("runs 0 → 1, overshoots when under-damped, and settles", () => {
    expect(springStep(0, 30, 0.4)).toBe(0);
    expect(springStep(-1, 30, 0.4)).toBe(0);
    const peak = Math.max(...Array.from({ length: 200 }, (_, i) => springStep(i / 200, 30, 0.4)));
    expect(peak).toBeGreaterThan(1.1);
    expect(springStep(2, 30, 0.4)).toBeCloseTo(1, 6);
  });
  it("does not overshoot when heavily damped", () => {
    const peak = Math.max(...Array.from({ length: 200 }, (_, i) => springStep(i / 100, 30, 0.999)));
    expect(peak).toBeLessThan(1.01);
  });
});

describe("flight poses", () => {
  const path = createFlightPath({ x: 40, y: 200 }, { x: 360, y: 120 });

  it("every kind is invisible before it starts and gone when finished", () => {
    for (const kind of ["note", "plane", "envelope"] as const) {
      expect(flightPose(kind, path, 0).opacity).toBe(0);
      expect(flightPose(kind, path, 1).opacity).toBeCloseTo(0, 6);
    }
  });

  it("a note arrives within 600 ms, folded in flight and open at both ends", () => {
    const { total, arriveAt } = FLIGHT_TIMING.note;
    expect(total * arriveAt).toBeLessThanOrEqual(0.6);
    expect(flightPose("note", path, 0.4).fold).toBeGreaterThan(0.9);
    expect(flightPose("note", path, 0.001).fold).toBeLessThan(0.1);
    const landed = flightPose("note", path, arriveAt);
    expect(landed.fold).toBeCloseTo(0, 6);
    expect(landed.x).toBeCloseTo(360, 6);
    expect(landed.y).toBeCloseTo(120, 6);
    expect(landed.opacity).toBeCloseTo(1, 6);
  });

  it("a plane draws its thread as it goes and fades it after landing", () => {
    const a = FLIGHT_TIMING.plane.arriveAt;
    expect(flightPose("plane", path, 0.2).thread).toBeLessThan(
      flightPose("plane", path, 0.5).thread,
    );
    const landed = flightPose("plane", path, a);
    expect(landed.thread).toBeCloseTo(1, 6);
    expect(landed.threadOpacity).toBeCloseTo(1, 6);
    expect(flightPose("plane", path, 0.99).threadOpacity).toBeLessThan(0.1);
  });

  it("a plane mirrors for a leftward flight instead of flipping upside down", () => {
    const back = createFlightPath({ x: 360, y: 120 }, { x: 40, y: 200 });
    expect(flightPose("plane", path, 0.5).scaleX).toBeGreaterThan(0);
    expect(flightPose("plane", back, 0.5).scaleX).toBeLessThan(0);
    expect(Math.abs(flightPose("plane", back, 0.5).rotate)).toBeLessThan(90);
  });

  it("an envelope lands at the destination, squashes on contact and bounces smaller each time", () => {
    const a = FLIGHT_TIMING.envelope.arriveAt;
    const landed = flightPose("envelope", path, a);
    expect(landed.x).toBeCloseTo(360, 6);
    expect(landed.scaleY).toBeLessThan(0.9);
    const first = flightPose("envelope", path, a + 0.08 * 0.32).y;
    const second = flightPose("envelope", path, a + 0.75 * 0.32).y;
    expect(first).toBeLessThan(120 - 3);
    expect(120 - second).toBeLessThan(120 - first);
  });

  it("a muted flight stalls halfway, puffs, drops and never reaches the destination", () => {
    for (const kind of ["note", "plane", "envelope"] as const) {
      const mid = pointAt(path, MUTE_AT);
      const stalled = flightPose(kind, path, 0.5, { muted: true });
      expect(stalled.x).toBeCloseTo(mid.x, 0);
      expect(stalled.puff).toBeGreaterThan(0);
      const gone = flightPose(kind, path, 1, { muted: true });
      expect(gone.opacity).toBeCloseTo(0, 6);
      expect(gone.y).toBeGreaterThan(mid.y + 30);
      for (let p = 0; p <= 1; p += 0.05) {
        expect(flightPose(kind, path, p, { muted: true }).x).toBeLessThan(360 - 20);
      }
    }
  });

  it("reduced motion crossfades at the destination with no travel", () => {
    for (const kind of ["note", "plane", "envelope"] as const) {
      const early = flightPose(kind, path, 0.05, { reduced: true });
      const peak = flightPose(kind, path, 0.5, { reduced: true });
      expect(peak.x).toBe(360);
      expect(peak.y).toBe(120);
      expect(peak.rotate).toBe(0);
      expect(peak.opacity).toBeGreaterThan(early.opacity);
      expect(peak.fold).toBe(0);
    }
    expect(flightPose("note", path, 0.5, { reduced: true, muted: true }).opacity).toBe(0);
  });
});
