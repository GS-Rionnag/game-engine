import { BotType } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import {
  ALL_PROPS,
  BLINK_AT,
  BOT_STATES,
  blinkTiming,
  botLabel,
  faceInk,
  geometry,
  LOOKS,
  lookOf,
  luminance,
  MOOD,
  PERSONAS,
  personaOf,
  propKeyframes,
  REST_GAZE,
  SIGNAL,
  toHsl,
  unitPx,
  variantOf,
  variantParts,
} from "../src/renderer/burrow/bots/bot-look";

/** Types that have a hand-drawn look. Roles added to the contract later fall back to `lookOf`'s neutral look. */
const TYPES = BotType.options.filter((t) => LOOKS[t]);
const hueGap = (a: number, b: number) => {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
};

describe("bot looks", () => {
  it("keys looks only by contract BotTypes, each look carrying its own type", () => {
    for (const k of Object.keys(LOOKS)) expect(BotType.options).toContain(k);
    for (const t of TYPES) expect(lookOf(t)).toBe(LOOKS[t]);
    for (const t of TYPES) expect(lookOf(t).type).toBe(t);
  });

  it("keeps every existing look unchanged (role, colour, shape, scale, aspect, prop)", () => {
    const snap = Object.fromEntries(
      TYPES.map((t) => {
        const l = lookOf(t);
        return [t, [l.role, l.color, l.shape, l.scale, l.aspect, l.prop.id, l.accessory.length]];
      }),
    );
    expect(snap).toEqual({
      director: ["Director", "#efe4cc", "bean", 1.25, 0.86, "note", 3],
      archivist: ["Archivist", "#2f8f88", "round", 1, 1, "card", 2],
      scribe: ["Scribe", "#e0798a", "teardrop", 1, 0.92, "quill", 0],
      artist: ["Artist", "#8a64c8", "pear", 1, 0.98, "palette", 2],
      inspector: ["Inspector", "#3e9a5c", "round", 1, 1, "magnifier", 0],
      critic: ["Critic", "#3b404e", "capsule", 1, 0.82, "clipboard", 0],
    });
    expect(unitPx("director", 56)).toBeCloseTo(1.25);
    expect(unitPx("scribe", 112)).toBeCloseTo(2);
  });

  it("has no look for a role it doesn't know (an older journal): it falls back like any unknown role", () => {
    for (const t of ["planner", "tinker", "tuner"] as string[] as BotType[]) {
      expect(LOOKS[t]).toBeUndefined();
      expect(lookOf(t).role).toBe(t.charAt(0).toUpperCase() + t.slice(1));
    }
  });

  it("falls back to one neutral look for a type with no entry", () => {
    const unknown = "coder" as BotType;
    expect(LOOKS[unknown]).toBeUndefined();
    const l = lookOf(unknown);
    expect(l).toMatchObject({ type: "coder", role: "Coder", shape: "round", scale: 1 });
    expect(lookOf(unknown)).toBe(l);
    expect(lookOf("sound-check" as BotType).role).toBe("Sound Check");
    expect(l.scale).toBeLessThan(lookOf("director").scale);
    expect(faceInk(l.color)).toBeUndefined();
    expect(unitPx(unknown, 56)).toBe(1);
    expect(unitPx(unknown, 112)).toBe(2);
  });

  it("renders an unknown type everywhere a look is read", () => {
    const unknown = "coder" as BotType;
    const g = geometry(unknown);
    expect(geometry(unknown)).toBe(g);
    expect(new Set(g.lines).size).toBe(3);
    expect(variantOf(unknown, 0).color).toBe(lookOf(unknown).color);
    expect(variantParts(unknown, variantOf(unknown, 1))).toBeDefined();
    expect(botLabel({ type: unknown, name: "Pip", state: "idle" })).toBe("Pip, Coder, idle");
    expect(personaOf(unknown)).toBeUndefined();
  });

  it("gives each type its own colour and prop", () => {
    const colors = new Set(TYPES.map((t) => lookOf(t).color));
    const props = new Set(TYPES.map((t) => lookOf(t).prop.id));
    expect(colors.size).toBe(TYPES.length);
    expect(props.size).toBe(TYPES.length);
  });

  it("draws the Director larger than everyone else", () => {
    for (const t of TYPES)
      if (t !== "director") expect(lookOf(t).scale).toBeLessThan(lookOf("director").scale);
  });

  it("caches geometry: three distinct boil takes and one hatching path", () => {
    for (const t of TYPES) {
      const g = geometry(t);
      expect(geometry(t)).toBe(g);
      expect(new Set(g.lines).size).toBe(3);
      expect(g.hatch.match(/M/g)).toHaveLength(9);
    }
  });
});

describe("same-type variants", () => {
  it("copy 0 is the base look", () => {
    for (const t of TYPES) {
      const v = variantOf(t, 0);
      expect(v).toMatchObject({ color: lookOf(t).color, accessory: "none", pattern: "none" });
    }
  });

  it("the first four copies differ in both tone and head accessory", () => {
    for (const t of TYPES) {
      const vs = [0, 1, 2, 3].map((i) => variantOf(t, i));
      expect(new Set(vs.map((v) => v.color)).size).toBe(4);
      expect(new Set(vs.map((v) => v.accessory)).size).toBe(4);
    }
  });

  it("twelve copies before any repeat", () => {
    for (const t of TYPES) {
      const keys = Array.from({ length: 12 }, (_, i) => {
        const v = variantOf(t, i);
        return `${v.color}/${v.accessory}/${v.pattern}`;
      });
      expect(new Set(keys).size).toBe(12);
      const v12 = variantOf(t, 12);
      expect(`${v12.color}/${v12.accessory}/${v12.pattern}`).toBe(keys[0]);
    }
  });

  it("stays the same type at a glance: hue moves at most 14° (±hex rounding)", () => {
    for (const t of TYPES) {
      const [h0, s0] = toHsl(lookOf(t).color);
      for (let i = 1; i < 4; i++) {
        const [h] = toHsl(variantOf(t, i).color);
        if (s0 > 0.1) expect(hueGap(h, h0)).toBeLessThanOrEqual(15); // 14° plus hex rounding
      }
    }
  });

  it("critics wear a beanie where others wear a bow", () => {
    expect(variantOf("critic", 2).accessory).toBe("beanie");
    expect(variantOf("scribe", 2).accessory).toBe("bow");
    expect(variantParts("critic", variantOf("critic", 2)).head.length).toBeGreaterThan(0);
  });

  it("tolerates odd indices", () => {
    expect(variantOf("scribe", -3)).toEqual(variantOf("scribe", 0));
    expect(variantOf("scribe", Number.NaN)).toEqual(variantOf("scribe", 0));
    expect(variantOf("scribe", 5.7).index).toBe(5);
  });
});

describe("critic personas", () => {
  it("maps every spec persona from its role label", () => {
    const cases: [string, string][] = [
      ["Speedrunner", "speedrunner"],
      ["Completionist", "completionist"],
      ["Chaos Gremlin", "gremlin"],
      ["Confused Newcomer", "newcomer"],
      ["Lore Pedant", "pedant"],
      ["Grumpy Art Critic", "art"],
      ["Accessibility Advocate", "a11y"],
    ];
    for (const [role, id] of cases) expect(personaOf("critic", role)?.id).toBe(id);
  });

  it("gives invented personas a neutral badge, and non-critics none", () => {
    expect(personaOf("critic", "Grandma Who Hates Puzzles")?.id).toBe("custom");
    expect(personaOf("critic")?.id).toBe("custom");
    expect(personaOf("scribe", "Speedrunner")).toBeUndefined();
  });

  it("never uses the reserved amber for a badge", () => {
    for (const p of PERSONAS) {
      const [h, s] = toHsl(p.color);
      expect(s < 0.25 || h < 25 || h > 55, `${p.id} ${p.color}`).toBe(true);
    }
  });
});

describe("states", () => {
  it("only needs-you carries the reserved signal", () => {
    expect(BOT_STATES.filter((s) => SIGNAL[s])).toEqual(["needs-you"]);
  });

  it("sleeping shuts the eyes; every state has a mood and a resting gaze", () => {
    expect(MOOD.sleeping.eyes).toBe("closed");
    for (const s of BOT_STATES) {
      expect(MOOD[s]).toBeDefined();
      expect(Math.hypot(REST_GAZE[s].x, REST_GAZE[s].y)).toBeLessThanOrEqual(1);
    }
  });
});

describe("face ink", () => {
  const contrast = (a: string, b: string) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
    return (hi + 0.05) / (lo + 0.05);
  };
  it("turns ivory on every critic copy and keeps ink on every other base look", () => {
    for (let i = 0; i < 4; i++) expect(faceInk(variantOf("critic", i).color)?.face).toBe("#efe9dc");
    for (const t of TYPES) if (t !== "critic") expect(faceInk(lookOf(t).color)).toBeUndefined();
  });

  it("keeps the eyes at ≥ 2.5:1 against the body on every copy", () => {
    for (const t of TYPES)
      for (let i = 0; i < 12; i++) {
        const body = variantOf(t, i).color;
        const eyes = faceInk(body)?.face ?? "#1f2433";
        expect(contrast(eyes, body), `${t} copy ${i}`).toBeGreaterThanOrEqual(2.5);
      }
  });
});

describe("labels", () => {
  it("reads name, role, state", () => {
    expect(botLabel({ type: "scribe", name: "Pip Hollyworth", state: "working" })).toBe(
      "Pip Hollyworth, Scribe, working",
    );
    expect(botLabel({ type: "director", name: "Marlo Threadwell", state: "needs-you" })).toBe(
      "Marlo Threadwell, Director, needs you",
    );
  });

  it("uses the role label, marks leads, and adds the wait reason only when queued", () => {
    expect(
      botLabel({
        type: "scribe",
        name: "Wren Quillby",
        role: "Wordsmith",
        lead: true,
        state: "queued",
        waitReason: "waiting on Pip",
      }),
    ).toBe("Wren Quillby, Wordsmith lead, queued: waiting on Pip");
    expect(botLabel({ type: "critic", name: "Grit", state: "idle", waitReason: "quota" })).toBe(
      "Grit, Critic, idle",
    );
  });
});

describe("blink", () => {
  it("is stable per bot and de-synchronised between bots", () => {
    expect(blinkTiming("Pip Hollyworth")).toEqual(blinkTiming("Pip Hollyworth"));
    const names = ["Pip", "Wren", "Dot", "Bolt", "Sage", "Vi", "Knobs", "Grit"];
    expect(new Set(names.map((n) => blinkTiming(n).period)).size).toBe(names.length);
  });

  it("keeps the gap between blinks within 2–6 s for any bot", () => {
    for (let i = 0; i < 500; i++) {
      const { period, delay } = blinkTiming(`bot-${i}`);
      const [a, b] = BLINK_AT;
      const gaps = [(b - a) * period, (1 - b + a) * period];
      for (const g of gaps) {
        expect(g).toBeGreaterThanOrEqual(1.95);
        expect(g).toBeLessThanOrEqual(6.05);
      }
      expect(delay).toBeLessThanOrEqual(0);
      expect(-delay).toBeLessThanOrEqual(period);
    }
  });
});

describe("prop work loops", () => {
  it("compile to one CSS keyframes rule per prop, starting and ending at rest", () => {
    for (const p of ALL_PROPS) {
      const css = propKeyframes(p);
      expect(css.startsWith(`@keyframes ce-bot-prop-${p.id}{`)).toBe(true);
      expect(css).toContain("0%{transform:translate(0%,0%) rotate(0deg)}");
      expect(css).toContain("100%{transform:translate(0%,0%) rotate(0deg)}");
      expect(css).not.toMatch(/NaN|undefined/);
    }
  });
});
