import { FindingRecord, type Severity } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import {
  bubblesFor,
  type CriticSpec,
  categoryLabel,
  criticMoods,
  describeEvidence,
  grumblesOf,
  grumbleWord,
  layoutCritics,
  MAX_POLAROIDS,
  MAX_QUIPS,
  MAX_TALLIES,
  medianSeverity,
  personaLabel,
  polaroidCaption,
  quoteSafely,
  reactionForPosition,
  reactionForVote,
  regionEllipse,
  scribbleCircle,
  settledPose,
  tallies,
  tiltOf,
  visiblePolaroids,
} from "../src/renderer/burrow/critics/critics-model";

const critics: CriticSpec[] = [
  { botId: "b1", persona: "speedrunner", name: "Dash", variant: 0 },
  { botId: "b2", persona: "grumpy-art-critic", name: "Grit", variant: 0 },
  { botId: "b3", persona: "confused-newcomer", name: "Mop", variant: 0 },
  { botId: "b4", persona: "lore-pedant", name: "Quill", variant: 0 },
];

let n = 0;
function finding(over: Partial<FindingRecord> & { persona: string }): FindingRecord {
  n += 1;
  return FindingRecord.parse({
    id: `f-${n}`,
    severity: "minor",
    category: "other",
    claim: "Something is off.",
    evidence: [{ kind: "step", stepId: "s-1" }],
    fixHint: "Look.",
    quip: `quip ${n}`,
    status: "verified",
    confirmations: 1,
    ...over,
  });
}
const shotEvidence = (shotId: string) => [
  { kind: "shot" as const, shotId, region: { x: 10, y: 10, w: 40, h: 20 } },
];
const SHOTS = { a: "data:a", b: "data:b", c: "data:c", d: "data:d" };

describe("layoutCritics", () => {
  it("returns one slot per critic, inside the stage, left to right", () => {
    for (const count of [1, 2, 3, 5, 7]) {
      const slots = layoutCritics(count);
      expect(slots).toHaveLength(count);
      for (const s of slots) {
        expect(s.x).toBeGreaterThan(0);
        expect(s.x).toBeLessThan(100);
        expect(s.y).toBeGreaterThan(0);
        expect(s.y).toBeLessThan(100);
      }
      expect(slots.map((s) => s.x)).toEqual([...slots.map((s) => s.x)].sort((a, b) => a - b));
    }
  });
  it("is a symmetric horseshoe: flanks higher than the bottom, a lone critic stands at the centre", () => {
    const s = layoutCritics(5);
    expect(s[0]?.x).toBeCloseTo(100 - (s[4]?.x ?? 0), 0);
    expect(s[0]?.y).toBeCloseTo(s[4]?.y ?? 0, 0);
    expect(s[2]?.x).toBeCloseTo(50, 0);
    expect(s[2]?.y).toBeGreaterThan(s[0]?.y ?? 0);
    expect(layoutCritics(1)[0]?.x).toBe(50);
    expect(layoutCritics(0)).toEqual([]);
  });
});

describe("personaLabel", () => {
  it("title-cases the kebab id", () => {
    expect(personaLabel("chaos-gremlin")).toBe("Chaos Gremlin");
    expect(personaLabel("speedrunner")).toBe("Speedrunner");
  });
});

describe("severity votes and reactions", () => {
  it("median: upper middle on ties, null when empty", () => {
    expect(medianSeverity([])).toBeNull();
    expect(medianSeverity(["minor"])).toBe("minor");
    expect(medianSeverity(["nit", "major", "minor"])).toBe("minor");
    expect(medianSeverity(["minor", "major"])).toBe("major");
    expect(medianSeverity(["blocker", "minor", "major", "major"])).toBe("major");
  });
  it("a vote above the filed severity puffs steam; below frowns; equal thumbs up", () => {
    expect(reactionForVote("minor", "blocker")).toBe("steam");
    expect(reactionForVote("major", "minor")).toBe("frown");
    expect(reactionForVote("major", "major")).toBe("thumbs-up");
  });
  it("stances: agree / unsure are fixed; disagreeing from above the others' median steams", () => {
    expect(reactionForPosition("agree", "minor", "major")).toBe("thumbs-up");
    expect(reactionForPosition("unsure")).toBe("unsure");
    expect(reactionForPosition("disagree", "blocker", "major")).toBe("steam");
    expect(reactionForPosition("disagree", "minor", "major")).toBe("frown");
    expect(reactionForPosition("disagree", "major", "major")).toBe("frown");
    expect(reactionForPosition("disagree")).toBe("frown");
  });
});

describe("bubblesFor", () => {
  const art = finding({ persona: "grumpy-art-critic", severity: "major", quip: "art one" });
  const art2 = finding({ persona: "grumpy-art-critic", severity: "minor", quip: "art two" });
  const newb = finding({ persona: "confused-newcomer", severity: "blocker", quip: "newbie" });
  const fast = finding({ persona: "speedrunner", quip: "fast" });
  const lore = finding({ persona: "lore-pedant", quip: "lore", status: "dropped" });
  const all = [art, art2, newb, fast, lore];

  it("playing is silent", () => {
    expect(bubblesFor({ phase: "playing", critics, findings: all })).toEqual([]);
  });
  it("filing: each critic's newest live quip, at most MAX_QUIPS, oldest first", () => {
    const b = bubblesFor({ phase: "filing", critics, findings: all });
    expect(b).toHaveLength(MAX_QUIPS);
    expect(b.map((x) => x.text)).toEqual(["art two", "newbie", "fast"]);
    expect(b.every((x) => x.kind === "quip" && x.reaction === null)).toBe(true);
    // a dropped finding never speaks
    expect(b.some((x) => x.botId === "b4")).toBe(false);
  });
  it("filing: a newer finding from the same critic replaces its bubble (new id)", () => {
    const before = bubblesFor({ phase: "filing", critics, findings: [art] });
    const after = bubblesFor({ phase: "filing", critics, findings: [art, art2] });
    expect(before).toHaveLength(1);
    expect(after).toHaveLength(1);
    expect(after[0]?.id).not.toBe(before[0]?.id);
  });
  it("voting: sealed ballots with reactions and no severities; the newest two overlap", () => {
    const votes = [
      { findingId: art.id, persona: "speedrunner", severity: "blocker" as Severity },
      { findingId: art2.id, persona: "speedrunner", severity: "minor" as Severity },
      { findingId: newb.id, persona: "speedrunner", severity: "nit" as Severity },
      { findingId: "f-999", persona: "speedrunner", severity: "nit" as Severity },
    ];
    const b = bubblesFor({ phase: "voting", critics, findings: all, votes });
    expect(b.map((x) => [x.findingId, x.stack, x.reaction])).toEqual([
      [newb.id, 0, "frown"],
      [art2.id, 1, "thumbs-up"],
    ]);
    for (const x of b) {
      for (const sev of ["blocker", "major", "minor", "nit"]) {
        expect(x.text.toLowerCase()).not.toContain(sev);
      }
    }
  });
  it("cross-exam: stance bubbles; escalation steams", () => {
    const votes = [
      { findingId: newb.id, persona: "speedrunner", severity: "minor" as Severity },
      { findingId: newb.id, persona: "grumpy-art-critic", severity: "major" as Severity },
      { findingId: newb.id, persona: "confused-newcomer", severity: "blocker" as Severity },
      { findingId: newb.id, persona: "lore-pedant", severity: "blocker" as Severity },
    ];
    const positions = [
      { findingId: newb.id, persona: "speedrunner", stance: "disagree" as const },
      { findingId: newb.id, persona: "lore-pedant", stance: "disagree" as const },
      { findingId: newb.id, persona: "confused-newcomer", stance: "agree" as const },
      { findingId: newb.id, persona: "grumpy-art-critic", stance: "unsure" as const },
    ];
    const b = bubblesFor({ phase: "cross-exam", critics, findings: all, votes, positions });
    const by = Object.fromEntries(b.map((x) => [x.botId, x.reaction]));
    expect(by).toEqual({ b1: "frown", b4: "steam", b3: "thumbs-up", b2: "unsure" });
    expect(b.find((x) => x.botId === "b1")?.text).toBe(`Disputes ${newb.id}`);
  });
  it("done is silent", () => {
    expect(bubblesFor({ phase: "done", critics, findings: all })).toEqual([]);
  });
});

describe("criticMoods", () => {
  it("everybody works while playing; afterwards only the speaker; nobody when done", () => {
    const bubbles = [{ botId: "b2" }] as never;
    expect(Object.values(criticMoods("playing", critics, []))).toEqual(Array(4).fill("working"));
    expect(criticMoods("filing", critics, bubbles)).toMatchObject({ b1: "idle", b2: "working" });
    expect(Object.values(criticMoods("done", critics, bubbles))).toEqual(Array(4).fill("idle"));
  });
});

describe("tallies stay hidden until done", () => {
  const a = finding({ persona: "speedrunner", severity: "minor" });
  const b = finding({ persona: "speedrunner", severity: "minor" });
  const c = finding({ persona: "speedrunner", severity: "nit", status: "dropped" });
  const votes = [
    { findingId: a.id, persona: "speedrunner", severity: "major" as Severity },
    { findingId: a.id, persona: "lore-pedant", severity: "major" as Severity },
    { findingId: a.id, persona: "confused-newcomer", severity: "minor" as Severity },
    { findingId: b.id, persona: "lore-pedant", severity: "blocker" as Severity },
  ];
  it("null in every phase before done", () => {
    for (const phase of ["playing", "filing", "voting", "cross-exam"] as const) {
      expect(tallies(phase, [a, b, c], votes)).toBeNull();
    }
  });
  it("done: median, dissent and counts, most severe first, dropped excluded", () => {
    const t = tallies("done", [a, b, c], votes);
    expect(t?.map((x) => [x.findingId, x.severity, x.dissent, x.votes])).toEqual([
      [b.id, "blocker", 0, 1],
      [a.id, "major", 1, 3],
    ]);
    expect(t?.[1]?.counts).toEqual({ blocker: 0, major: 2, minor: 1, nit: 0 });
  });
  it("a finding nobody voted on keeps its filed severity; the list is capped", () => {
    expect(tallies("done", [a], [])?.[0]).toMatchObject({ severity: "minor", votes: 0 });
    const many = Array.from({ length: 8 }, () => finding({ persona: "speedrunner" }));
    expect(tallies("done", many, [])).toHaveLength(MAX_TALLIES);
  });
});

describe("grumblesOf", () => {
  const blocker = finding({ persona: "speedrunner", severity: "blocker" });
  const major = finding({ persona: "speedrunner", severity: "major" });
  const minor = finding({ persona: "speedrunner", severity: "minor" });
  const candidate = finding({ persona: "speedrunner", severity: "blocker", status: "candidate" });
  it("counts only verified blockers and majors; fixes drain it", () => {
    const fs = [blocker, major, minor, candidate];
    expect(grumblesOf(fs)).toEqual({ value: 1, open: 3, total: 3 });
    expect(grumblesOf(fs, [major.id]).value).toBeCloseTo(2 / 3);
    expect(grumblesOf(fs, [blocker.id]).value).toBeCloseTo(1 / 3);
    expect(grumblesOf(fs, [blocker.id, major.id]).value).toBe(0);
  });
  it("is 0 when there is nothing to grumble about; the voted median overrides the filed severity", () => {
    expect(grumblesOf([minor, candidate]).value).toBe(0);
    expect(grumblesOf([])).toEqual({ value: 0, open: 0, total: 0 });
    expect(grumblesOf([minor], [], { [minor.id]: "blocker" }).value).toBe(1);
  });
  it("words", () => {
    expect([0, 0.2, 0.5, 0.9].map(grumbleWord)).toEqual([
      "quiet",
      "muttering",
      "grumbling",
      "fuming",
    ]);
  });
});

describe("visiblePolaroids", () => {
  const mk = (shot: string, over: Partial<FindingRecord> = {}) =>
    finding({ persona: "grumpy-art-critic", evidence: shotEvidence(shot), ...over });
  it("only findings whose screenshot exists, never dropped ones", () => {
    const f1 = mk("a");
    const f2 = mk("missing");
    const f3 = finding({ persona: "speedrunner" });
    const f4 = mk("b", { status: "dropped" });
    expect(visiblePolaroids([f1, f2, f3, f4], SHOTS).map((p) => p.findingId)).toEqual([f1.id]);
  });
  it("at most three, newest on top: ages 2,1,0 with distinct slots", () => {
    const fs = ["a", "b", "c", "d"].map((s) => mk(s));
    const p = visiblePolaroids(fs, SHOTS);
    expect(p).toHaveLength(MAX_POLAROIDS);
    expect(p.map((x) => x.findingId)).toEqual(fs.slice(1).map((f) => f.id));
    expect(p.map((x) => x.age)).toEqual([2, 1, 0]);
    expect(new Set(p.map((x) => `${x.slot.x},${x.slot.y}`)).size).toBe(3);
    expect(p[2]?.order).toBeGreaterThan(p[0]?.order ?? 99);
  });
  it("an older Polaroid keeps its slot when a new one lands", () => {
    const fs = ["a", "b", "c", "d"].map((s) => mk(s));
    const before = visiblePolaroids(fs.slice(0, 3), SHOTS);
    const after = visiblePolaroids(fs, SHOTS);
    for (const p of after.slice(0, 2)) {
      expect(p.slot).toEqual(before.find((q) => q.findingId === p.findingId)?.slot);
    }
  });
  it("tilt is deterministic and never near straight; older Polaroids settle smaller and dimmer", () => {
    expect(tiltOf("f-3")).toBe(tiltOf("f-3"));
    for (const id of ["f-1", "f-2", "f-3", "f-4", "f-5", "f-6", "f-7"]) {
      expect(Math.abs(tiltOf(id))).toBeGreaterThanOrEqual(2);
      expect(Math.abs(tiltOf(id))).toBeLessThanOrEqual(6.5);
    }
    expect(settledPose(0)).toEqual({ scale: 1, y: 0, opacity: 1 });
    expect(settledPose(1).scale).toBeLessThan(1);
    expect(settledPose(2).scale).toBeLessThan(settledPose(1).scale);
    expect(settledPose(2).opacity).toBeLessThan(settledPose(1).opacity);
  });
  it("uses the first shot evidence that has an image, with its region", () => {
    const f = finding({
      persona: "grumpy-art-critic",
      evidence: [...shotEvidence("nope"), ...shotEvidence("b")],
    });
    const [p] = visiblePolaroids([f], SHOTS);
    expect(p?.shotId).toBe("b");
    expect(p?.region).toEqual({ x: 10, y: 10, w: 40, h: 20 });
  });
});

describe("red circle", () => {
  it("rings the region, loosely, and never tighter than a minimum", () => {
    const size = { w: 320, h: 200 };
    const e = regionEllipse({ x: 100, y: 50, w: 40, h: 20 }, size);
    expect(e.cx).toBe(120);
    expect(e.cy).toBe(60);
    expect(e.rx).toBeGreaterThan(20);
    expect(e.ry).toBeGreaterThan(10);
    const dot = regionEllipse({ x: 10, y: 10, w: 0, h: 0 }, size);
    expect(dot.rx).toBeGreaterThanOrEqual(size.w * 0.09);
    expect(dot.ry).toBeGreaterThan(0);
  });
  it("scribbleCircle is deterministic per seed, differs between seeds and stays near the ellipse", () => {
    const e = { cx: 120, cy: 60, rx: 30, ry: 20 };
    const a = scribbleCircle(e, "f-1");
    expect(a).toBe(scribbleCircle(e, "f-1"));
    expect(a).not.toBe(scribbleCircle(e, "f-2"));
    expect(a.startsWith("M")).toBe(true);
    const nums = [...a.matchAll(/-?\d+(?:\.\d+)?/g)].map((m) => Number(m[0]));
    const xs = nums.filter((_, i) => i % 2 === 0);
    const ys = nums.filter((_, i) => i % 2 === 1);
    expect(Math.min(...xs)).toBeGreaterThan(e.cx - e.rx * 1.25);
    expect(Math.max(...xs)).toBeLessThan(e.cx + e.rx * 1.25);
    expect(Math.min(...ys)).toBeGreaterThan(e.cy - e.ry * 1.25);
    expect(Math.max(...ys)).toBeLessThan(e.cy + e.ry * 1.25);
  });
});

describe("describeEvidence (studio evidence in plain words)", () => {
  it("names a frame, with a jump to it", () => {
    expect(describeEvidence({ kind: "frame", frame: 412 })).toEqual({
      caption: "Frame 412",
      jump: { kind: "frame", frame: 412 },
    });
  });
  it("names a marked spot on a frame", () => {
    const e = describeEvidence({
      kind: "region",
      shotId: "s-1",
      frame: 412,
      region: { x: 1, y: 2, w: 3, h: 4 },
    });
    expect(e.caption).toBe("Frame 412 · marked spot");
    expect(e.jump).toEqual({ kind: "frame", frame: 412 });
  });
  it("sums up a state change, jumping to where it landed", () => {
    expect(
      describeEvidence({
        kind: "state-diff",
        fromFrame: 380,
        toFrame: 412,
        paths: ["player.hp", "score", "door.open"],
      }),
    ).toEqual({
      caption: "Frames 380 to 412 · 3 changes: player.hp",
      jump: { kind: "frame", frame: 412 },
    });
    expect(
      describeEvidence({ kind: "state-diff", fromFrame: 1, toFrame: 2, paths: ["score"] }).caption,
    ).toBe("Frames 1 to 2 · 1 change: score");
  });
  it("names a route, with or without a frame", () => {
    expect(describeEvidence({ kind: "route", routeId: "r-4" })).toEqual({
      caption: "Route r-4",
      jump: { kind: "route", routeId: "r-4" },
    });
    expect(describeEvidence({ kind: "route", routeId: "r-4", toFrame: 90 })).toEqual({
      caption: "Route r-4 · up to frame 90",
      jump: { kind: "route", routeId: "r-4", frame: 90 },
    });
  });
  it("names a file and line", () => {
    expect(describeEvidence({ kind: "file", path: "src/main.ts", line: 42 })).toEqual({
      caption: "src/main.ts, line 42",
      jump: { kind: "file", path: "src/main.ts", line: 42 },
    });
    expect(describeEvidence({ kind: "file", path: "design.md" })).toEqual({
      caption: "design.md",
      jump: { kind: "file", path: "design.md" },
    });
  });
  it("quotes text on screen, and jumps to its frame", () => {
    expect(describeEvidence({ kind: "text", frame: 7, text: "Press START" })).toEqual({
      caption: "Text at frame 7",
      quote: "Press START",
      jump: { kind: "frame", frame: 7 },
    });
  });
  it("still describes the older kinds", () => {
    expect(describeEvidence({ kind: "step", stepId: "s-3" }).caption).toBe("Step s-3");
    expect(describeEvidence({ kind: "line", lineId: "l-9" }).caption).toBe("Line l-9");
    expect(describeEvidence({ kind: "shot", shotId: "x" }).caption).toBe("Screenshot");

  });
});

describe("quoteSafely", () => {
  it("keeps short plain text as it is", () => {
    expect(quoteSafely("Game over")).toBe("Game over");
  });
  it("flattens whitespace and drops control and direction-changing characters", () => {
    expect(quoteSafely("a\n\t b\u0000c\u202Ed\u200Be")).toBe("a bcde");
  });
  it("is never longer than 200 characters, counted as people see them", () => {
    const q = quoteSafely("x".repeat(500));
    expect(Array.from(q)).toHaveLength(200);
    expect(q.endsWith("…")).toBe(true);
    const emoji = quoteSafely("😀".repeat(300));
    expect(Array.from(emoji)).toHaveLength(200);
    expect(emoji).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
  });
  it("leaves markup as plain characters (the shell renders text, never HTML)", () => {
    expect(quoteSafely("<img src=x onerror=alert(1)>")).toBe("<img src=x onerror=alert(1)>");
  });
});

describe("categoryLabel", () => {
  it("has a plain label for every category, studio ones included", () => {
    expect(categoryLabel("feel")).toBe("game feel");
    expect(categoryLabel("controls")).toBe("controls");
    expect(categoryLabel("readability")).toBe("readability");
    expect(categoryLabel("sound")).toBe("sound");
    expect(categoryLabel("bug")).toBe("bug");
    expect(categoryLabel("performance")).toBe("speed");
  });
  it("keeps the older words as they were", () => {
    for (const c of [
      "dialogue",
      "difficulty",
      "clues",
      "layout",
      "structure",
      "lore",
      "visuals",
      "accessibility",
      "other",
    ] as const) {
      expect(categoryLabel(c)).toBe(c);
    }
  });
  it("captions a Polaroid as label · severity", () => {
    const f = finding({ persona: "speedrunner", category: "feel", severity: "major" });
    expect(polaroidCaption(f)).toBe("game feel · major");
    const old = finding({ persona: "speedrunner", category: "layout", severity: "major" });
    expect(polaroidCaption(old)).toBe("layout · major");
  });
});

describe("visiblePolaroids with studio evidence", () => {
  const mk = (evidence: unknown[], over: Partial<FindingRecord> = {}) =>
    finding({ persona: "speedrunner", evidence: evidence as FindingRecord["evidence"], ...over });
  it("gives a frame finding a Polaroid with no picture yet, captioned by its frame", () => {
    const f = mk([{ kind: "frame", frame: 412 }], { category: "feel" });
    const [p] = visiblePolaroids([f], SHOTS);
    expect(p?.findingId).toBe(f.id);
    expect(p?.shotId).toBeNull();
    expect(p?.region).toBeUndefined();
    expect(p?.note.caption).toBe("Frame 412");
  });
  it("uses a region's screenshot and ring when the picture exists, a caption when it does not", () => {
    const region = { x: 5, y: 6, w: 7, h: 8 };
    const ev = [{ kind: "region", shotId: "a", frame: 30, region }];
    const [withPic] = visiblePolaroids([mk(ev)], SHOTS);
    expect(withPic?.shotId).toBe("a");
    expect(withPic?.region).toEqual(region);
    const [without] = visiblePolaroids([mk(ev)], {});
    expect(without?.shotId).toBeNull();
    expect(without?.note.caption).toBe("Frame 30 · marked spot");
  });
  it("prefers a real picture over a caption", () => {
    const f = mk([{ kind: "frame", frame: 9 }, ...shotEvidence("b")]);
    const [p] = visiblePolaroids([f], SHOTS);
    expect(p?.shotId).toBe("b");
  });
  it("prefers what the player sees (frame, text) over routes and files", () => {
    const f = mk([
      { kind: "file", path: "src/a.ts", line: 3 },
      { kind: "route", routeId: "r-1" },
      { kind: "text", frame: 5, text: "Oops" },
    ]);
    const [p] = visiblePolaroids([f], {});
    expect(p?.note.caption).toBe("Text at frame 5");
    expect(p?.note.quote).toBe("Oops");
  });
  it("still skips findings with only the older kinds and no picture", () => {
    expect(visiblePolaroids([mk([{ kind: "step", stepId: "s-1" }])], SHOTS)).toEqual([]);
    expect(visiblePolaroids([mk([{ kind: "line", lineId: "l-1" }])], SHOTS)).toEqual([]);
  });
});
