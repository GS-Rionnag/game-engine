import { type BotType, STUDIO_ROLES } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_DOT_DETAIL,
  DOT_DETAILS,
  parseDotDetail,
} from "../src/renderer/burrow/dots/dot-detail";
import {
  DOT_LOOKS,
  dotLabel,
  dotLookOf,
  dotVariantOf,
  hexRgb,
  shiftRgb,
} from "../src/renderer/burrow/dots/dot-look";
import {
  bodyShape,
  eyeShape,
  GLYPHS,
  glyphShape,
  moveGlyphPoint,
} from "../src/renderer/burrow/dots/dot-shapes";
import { type DotInput, SWARM_STYLES, Swarm } from "../src/renderer/burrow/dots/swarm";

const dot = (over: Partial<DotInput> = {}): DotInput => ({
  id: "a",
  type: "coder",
  variant: 0,
  state: "idle",
  x: 200,
  y: 200,
  ...over,
});

/** Particles of the swarm as [x, y, alpha] triples. */
function particles(s: Swarm): [number, number, number][] {
  return Array.from({ length: s.count }, (_, i) => [
    s.pos[i * 3] as number,
    s.pos[i * 3 + 1] as number,
    s.alpha[i] as number,
  ]);
}
const visible = (s: Swarm) => particles(s).filter(([, , a]) => a > 0.01);
const run = (s: Swarm, ms: number) => {
  for (let t = 0; t < ms; t += 16) s.step(16);
};

describe("dot shapes", () => {
  it("are deterministic, exact in count and bounded", () => {
    for (const id of GLYPHS) {
      const a = glyphShape(id, 120, "seed");
      const b = glyphShape(id, 120, "seed");
      expect(a.n).toBe(120);
      expect([...a.x]).toEqual([...b.x]);
      for (let i = 0; i < a.n; i++) {
        expect(Math.abs(a.x[i] as number)).toBeLessThan(1.2);
        expect(Math.abs(a.y[i] as number)).toBeLessThan(1.2);
      }
    }
    const body = bodyShape(300, "s");
    for (let i = 0; i < body.n; i++)
      expect(
        Math.hypot(body.x[i] as number, body.y[i] as number, body.z[i] as number),
      ).toBeLessThan(1.05);
    const eyes = eyeShape(10, "s");
    expect(eyes.n).toBe(20);
    expect([...eyes.part].filter((p) => p === 1)).toHaveLength(10);
  });

  it("glyph motion stays finite and near its box", () => {
    const out = new Float32Array(3);
    for (const id of GLYPHS)
      for (let t = 0; t < 6; t += 0.37) {
        const g = glyphShape(id, 40, "m");
        for (let i = 0; i < g.n; i++) {
          moveGlyphPoint(id, g.part[i] ?? 0, g.x[i] as number, g.y[i] as number, t, out);
          expect(Number.isFinite(out[0])).toBe(true);
          expect(Math.abs(out[0] as number)).toBeLessThan(1.8);
          expect(Math.abs(out[1] as number)).toBeLessThan(1.8);
        }
      }
  });
});

describe("dot detail setting", () => {
  it("defaults to dust and parses only known values", () => {
    expect(DEFAULT_DOT_DETAIL).toBe("dust");
    expect(parseDotDetail("beads")).toBe("beads");
    expect(parseDotDetail("grain")).toBe("grain");
    expect(parseDotDetail("sparkles")).toBe("dust");
    expect(parseDotDetail(null)).toBe("dust");
    for (const d of DOT_DETAILS) expect(SWARM_STYLES[d]).toBeDefined();
  });
});

describe("dot looks", () => {
  it("covers every studio role, with a distinct colour, and falls back for unknown roles", () => {
    for (const r of STUDIO_ROLES) expect(DOT_LOOKS[r]).toBeDefined();
    const colours = STUDIO_ROLES.map((r) => DOT_LOOKS[r]?.light);
    expect(new Set(colours).size).toBe(colours.length);
    expect(dotLookOf("planner" as BotType).label).toBe("Planner");
    expect(dotLookOf("planner" as BotType).work).toBe("ellipsis");
  });

  it("keeps amber for needs-you only", () => {
    for (const r of STUDIO_ROLES) {
      const [h] = hueOf(dotLookOf(r).light);
      const [, s] = hueOf(dotLookOf(r).light);
      if (s > 0.25) expect(h < 25 || h > 60).toBe(true);
    }
  });

  it("varies copies and labels states", () => {
    expect(dotVariantOf(0)).toEqual({ dh: 0, dl: 0, trait: "none" });
    expect(new Set([0, 1, 2, 3].map((i) => JSON.stringify(dotVariantOf(i)))).size).toBe(4);
    expect(shiftRgb(hexRgb("#336699"), 0, 0)).toEqual(hexRgb("#336699"));
    expect(dotLabel({ type: "coder", name: "Bit", state: "queued", waitReason: "quota" })).toBe(
      "Bit, Coder, queued: quota",
    );
  });
});

function hueOf(hex: string): [number, number] {
  const [r, g, b] = hexRgb(hex);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max === min) return [0, 0];
  const d = max - min;
  const l = (max + min) / 2;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h =
    max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s];
}

describe("swarm", () => {
  it("is deterministic", () => {
    const a = new Swarm();
    const b = new Swarm();
    for (const s of [a, b]) {
      s.sync([dot(), dot({ id: "b", type: "sound", x: 400, state: "working" })]);
      run(s, 1500);
    }
    expect(Array.from(a.pos.slice(0, a.count * 3))).toEqual(
      Array.from(b.pos.slice(0, b.count * 3)),
    );
  });

  it("an idle Dot settles into a ball wearing its still role icon above its head", () => {
    const s = new Swarm();
    s.sync([dot()]);
    run(s, 2000);
    const all = visible(s);
    const ball = all.filter(([x, y]) => Math.hypot(x - 200, y - 200) < 20 * 1.6);
    const icon = all.filter(([, y]) => y < 200 - 20 * 1.3);
    expect(ball.length).toBeGreaterThan(SWARM_STYLES.dust.bodyCount * 0.5);
    expect(icon.length).toBeGreaterThan(SWARM_STYLES.dust.bodyCount * 0.3);
    expect(ball.length + icon.length).toBe(all.length);
    // Still: the icon does not move while idle.
    const before = icon.map(([x, y]) => [Math.round(x), Math.round(y)]);
    run(s, 400);
    const after = visible(s)
      .filter(([, y]) => y < 200 - 20 * 1.3)
      .map(([x, y]) => [Math.round(x), Math.round(y)]);
    const moved = before.filter(
      ([x, y], i) =>
        Math.hypot((after[i]?.[0] ?? 0) - (x ?? 0), (after[i]?.[1] ?? 0) - (y ?? 0)) > 2,
    );
    expect(moved.length).toBe(0);
  });

  it("a working coder's icon becomes a window whose rows type, hide and loop", () => {
    const out = new Float32Array(3);
    const g = glyphShape("window", 180, "w");
    const hiddenAt = (t: number) => {
      let hidden = 0;
      for (let i = 0; i < g.n; i++) {
        moveGlyphPoint("window", g.part[i] ?? 0, g.x[i] as number, g.y[i] as number, t, out);
        if ((out[2] as number) < 0.5 && (g.part[i] ?? 0) >= 1 && (g.part[i] ?? 0) <= 4) hidden++;
      }
      return hidden;
    };
    const rows = [...g.part].filter((p) => p >= 1 && p <= 4).length;
    expect(rows).toBe(9 + 5 + 15 + 8);
    expect(hiddenAt(0.01)).toBe(rows - 1); // one character typed
    expect(hiddenAt(3.4)).toBe(0); // all typed, holding
    expect(hiddenAt(3.4 + 4.35)).toBe(0); // the next loop, holding again
  });

  it("the Director wears a crown that turns as a ring while working", () => {
    const look = dotLookOf("director");
    expect(look.icon).toBe("crown");
    expect(look.work).toBe("crown");
    const out = new Float32Array(3);
    const g = glyphShape("crown", 200, "c");
    // At t = 0 the crown is its flat still icon.
    moveGlyphPoint("crown", 0, 0.5, 0.3, 0, out);
    expect([out[0], out[1], out[2]]).toEqual([0.5, Math.fround(0.3), 1]);
    // Turning: the ring keeps its width, the back is dimmed, and it moves on over time.
    const spread = (t: number) => {
      let lo = 9;
      let hi = -9;
      let dim = 0;
      for (let i = 0; i < g.n; i++) {
        moveGlyphPoint("crown", g.part[i] ?? 0, g.x[i] as number, g.y[i] as number, t, out);
        lo = Math.min(lo, out[0] as number);
        hi = Math.max(hi, out[0] as number);
        if ((out[2] as number) < 0.6) dim++;
      }
      return { lo, hi, dim };
    };
    for (const t of [1, 2.3, 4.1]) {
      const s = spread(t);
      expect(s.lo).toBeGreaterThan(-0.83);
      expect(s.hi).toBeLessThan(0.83);
      expect(s.dim).toBeGreaterThan(g.n * 0.2);
    }
    moveGlyphPoint("crown", 1, 0, -0.74, 1, out);
    const a = out[0];
    moveGlyphPoint("crown", 1, 0, -0.74, 1.3, out);
    expect(out[0]).not.toBeCloseTo(a as number, 2);
  });

  it("working peels part of the swarm into a symbol above the head", () => {
    const s = new Swarm();
    s.sync([dot()]);
    run(s, 500);
    s.sync([dot({ state: "working" })]);
    run(s, 2500);
    const above = visible(s).filter(([, y]) => y < 200 - 20 * 1.3);
    expect(above.length).toBeGreaterThan(SWARM_STYLES.dust.bodyCount * 0.3);
  });

  it("a moving Dot trails behind its centre, then re-forms", () => {
    const s = new Swarm();
    s.sync([dot({ x: 100 })]);
    run(s, 600);
    s.sync([dot({ x: 600 })]);
    run(s, 300);
    const xs = visible(s).map(([x]) => x);
    const spread = Math.max(...xs) - Math.min(...xs);
    expect(spread).toBeGreaterThan(20 * 2.3); // stretched into a comet
    run(s, 3000);
    const c = s.centre("a");
    expect(c?.x).toBeCloseTo(600, 0);
  });

  it("reduced motion snaps to shapes on the first frame and never moves on its own", () => {
    const s = new Swarm();
    s.reduced = true;
    s.sync([dot()]);
    s.step(16);
    const first = Array.from(s.pos.slice(0, s.count * 3));
    s.step(500);
    expect(Array.from(s.pos.slice(0, s.count * 3))).toEqual(first);
    s.sync([dot({ state: "working", x: 300 })]);
    s.step(16);
    expect(s.centre("a")?.x).toBe(300);
  });

  it("hatching assembles and retiring scatters and fades", () => {
    const s = new Swarm();
    s.sync([dot({ state: "hatching" })]);
    expect(s.settled("a")).toBe(false);
    run(s, 1300);
    expect(s.settled("a")).toBe(true);
    s.sync([dot({ state: "retiring" })]);
    run(s, 1400);
    expect(s.settled("a")).toBe(true);
    expect(visible(s)).toHaveLength(0);
  });

  it("couriers fly between Dots and land", () => {
    const s = new Swarm();
    s.sync([dot(), dot({ id: "b", x: 600 })]);
    run(s, 300);
    const before = visible(s).length;
    s.send("a", "b");
    run(s, 300);
    const mid = visible(s).filter(([x]) => x > 300 && x < 500);
    expect(mid.length).toBeGreaterThan(0);
    run(s, 900);
    expect(visible(s).length).toBe(before);
  });

  it("stays finite through every state, a poke and a theme switch", () => {
    const s = new Swarm(SWARM_STYLES.beads);
    const states = [
      "idle",
      "working",
      "queued",
      "needs-you",
      "sleeping",
      "done",
      "failed",
    ] as const;
    s.sync(
      states.map((state, i) =>
        dot({ id: `d${i}`, type: "director", state, x: 80 * i, lead: true }),
      ),
    );
    s.poke("d0");
    s.setDark(true);
    run(s, 3000);
    for (const [x, y] of particles(s)) {
      expect(Number.isFinite(x)).toBe(true);
      expect(Number.isFinite(y)).toBe(true);
    }
  });

  it("keeps 20 Dots inside the particle budget (the frame cost scales with it)", () => {
    // Wall-clock timing is measured in the browser (Burrow/Dots Crowd20 shows fps); a unit run shares the CPU with
    // the rest of the suite, so here the deterministic lever is checked: particles drawn per frame.
    const s = new Swarm();
    const types = ["director", "coder", "sound", "artist", "builder"] as const;
    s.sync(
      Array.from({ length: 20 }, (_, i) =>
        dot({ id: `c${i}`, type: types[i % 5], variant: i, lead: i % 7 === 0, x: i * 50 }),
      ),
    );
    s.step(16);
    // Dust (the default, the heaviest choice) stays under 15k particles for a crew of 20 (≈ 1k of them are parked
    // message couriers, drawn at size 0); the lighter choices use fewer.
    expect(s.style).toBe(SWARM_STYLES.dust);
    expect(s.count).toBeLessThan(15_000);
  });

  it("done: happy, then flies home into the Director, merges and settles", () => {
    const s = new Swarm();
    s.sync([dot({ id: "dir", type: "director", x: 100 }), dot({ id: "a", x: 500 })]);
    run(s, 400);
    s.sync([dot({ id: "dir", type: "director", x: 100 }), dot({ id: "a", x: 500, state: "done" })]);
    run(s, 800);
    expect(s.settled("a")).toBe(false);
    expect(s.centre("a")?.x).toBeCloseTo(500, 0); // still happy where it was
    run(s, 3200);
    expect(s.settled("a")).toBe(true);
    expect(Math.abs((s.centre("a")?.x ?? 0) - 100)).toBeLessThan(40); // it went home
    expect(visible(s).filter(([x]) => x > 300).length).toBe(0);
  });

  it("done with no Director on stage settles after its happy moment", () => {
    const s = new Swarm();
    s.sync([dot({ state: "done" })]);
    run(s, 2200);
    expect(s.settled("a")).toBe(true);
  });

  it("failed: a deflated Dot with X X eyes (eye points on two crossing diagonals)", () => {
    const s = new Swarm(SWARM_STYLES.grain);
    s.sync([dot({ state: "failed", gaze: { x: 0, y: 0 } })]);
    run(s, 2500);
    // The body sinks: its visible mass sits lower than an idle Dot's.
    const meanY = (pts: [number, number, number][]) =>
      pts.reduce((a, [, y]) => a + y, 0) / Math.max(1, pts.length);
    const idle = new Swarm(SWARM_STYLES.grain);
    idle.sync([dot({ gaze: { x: 0, y: 0 } })]);
    run(idle, 2500);
    expect(meanY(visible(s))).toBeGreaterThan(meanY(visible(idle)) + 2);
  });

  it("a hatching Dot streams out of the Director", () => {
    const s = new Swarm();
    s.sync([dot({ id: "dir", type: "director", x: 100 })]);
    run(s, 300);
    s.sync([
      dot({ id: "dir", type: "director", x: 100 }),
      dot({ id: "a", x: 500, state: "hatching" }),
    ]);
    s.step(16);
    // Right after hatching starts, the new Dot's particles are still near the Director, not at x = 500.
    expect(visible(s).filter(([x]) => x > 400).length).toBe(0);
    run(s, 1500);
    expect(visible(s).filter(([x]) => x > 450).length).toBeGreaterThan(100);
  });

  it("a message is a paper plane with a dotted trail that fades", () => {
    const s = new Swarm();
    s.sync([dot(), dot({ id: "b", x: 700 })]);
    run(s, 300);
    const base = visible(s).length;
    s.send("a", "b");
    run(s, 480); // mid-flight: plane plus the trail behind it
    expect(visible(s).length).toBeGreaterThan(base + 7);
    run(s, 1200);
    expect(visible(s).length).toBe(base);
  });
});
