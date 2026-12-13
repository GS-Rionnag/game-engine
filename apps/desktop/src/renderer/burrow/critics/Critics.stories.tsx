import type { FindingRecord, Severity } from "@ce/contracts";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import { CriticsCorner } from "./CriticsCorner";
import {
  type CriticSpec,
  type CriticsPhase,
  describeEvidence,
  grumblesOf,
  type Position,
  polaroidCaption,
  type Vote,
} from "./critics-model";
import { Polaroid } from "./Polaroid";

/* The critics' huddle on a Burrow-sized stage. All data is synthetic: screenshots and the thumbnail are PNG data URIs
   painted on a canvas when the story first renders (no files, no network). */

const CRITICS: CriticSpec[] = [
  { botId: "c-speed", persona: "speedrunner", name: "Dash Hurrywell", variant: 0 },
  { botId: "c-art", persona: "grumpy-art-critic", name: "Grit Harrumph", variant: 0 },
  { botId: "c-newbie", persona: "confused-newcomer", name: "Mop Bewilderby", variant: 0 },
  { botId: "c-lore", persona: "lore-pedant", name: "Quill Actually", variant: 0 },
  { botId: "c-a11y", persona: "accessibility-advocate", name: "Ally Squintworth", variant: 0 },
];

/** A tiny fake game frame (320 × 200): room, door, table, a character blob, a text bar. Cached per variant. */
const cache = new Map<number, string>();
function frame(v: number): string {
  const hit = cache.get(v);
  if (hit) return hit;
  const c = document.createElement("canvas");
  c.width = 320;
  c.height = 200;
  const g = c.getContext("2d");
  if (!g) return "";
  const hues = [32, 168, 262, 350, 205];
  const h = hues[v % hues.length] ?? 32;
  const wall = g.createLinearGradient(0, 0, 0, 120);
  wall.addColorStop(0, `hsl(${h} 38% 78%)`);
  wall.addColorStop(1, `hsl(${h} 34% 66%)`);
  g.fillStyle = wall;
  g.fillRect(0, 0, 320, 200);
  g.fillStyle = `hsl(${h} 30% 40%)`;
  g.fillRect(0, 120, 320, 80);
  g.fillStyle = `hsl(${h} 30% 30%)`;
  g.fillRect(40 + v * 14, 36, 54, 84); // door
  g.fillStyle = `hsl(${h} 70% 70%)`;
  g.fillRect(50 + v * 14, 46, 34, 30);
  g.fillStyle = `hsl(${h + 40} 45% 32%)`;
  g.fillRect(150, 110, 110, 18); // table
  g.fillRect(160, 128, 10, 40);
  g.fillRect(240, 128, 10, 40);
  g.fillStyle = `hsl(${h + 180} 55% 55%)`;
  g.beginPath();
  g.ellipse(120 + v * 12, 150, 22, 28, 0, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = "#1f2433";
  g.fillRect(114 + v * 12, 140, 4, 6);
  g.fillRect(126 + v * 12, 140, 4, 6);
  g.fillStyle = "rgba(255,250,240,.92)";
  g.fillRect(16, 164, 288, 24); // dialogue bar
  g.fillStyle = "#1f2433";
  g.fillRect(24, 172, 160 + v * 20, 4);
  g.fillRect(24, 180, 90, 3);
  const uri = c.toDataURL("image/png");
  cache.set(v, uri);
  return uri;
}

const shots = (): Record<string, string> => ({
  "shot-door": frame(0),
  "shot-table": frame(1),
  "shot-bar": frame(2),
  "shot-lawn": frame(3),
});

function finding(f: Partial<FindingRecord> & Pick<FindingRecord, "id" | "persona">): FindingRecord {
  return {
    severity: "minor",
    category: "other",
    claim: "Something is off.",
    evidence: [{ kind: "slug", slug: "the-mayor" }],
    fixHint: "Look at it.",
    quip: "Hm.",
    status: "verified",
    confirmations: 1,
    ...f,
  };
}

const FINDINGS: FindingRecord[] = [
  finding({
    id: "f-1",
    persona: "grumpy-art-critic",
    category: "visuals",
    severity: "major",
    claim: "The door's handle blends into the wall: contrast under 1.4:1.",
    evidence: [{ kind: "shot", shotId: "shot-door", region: { x: 52, y: 44, w: 38, h: 34 } }],
    quip: "Is that a door handle or a smudge? I squinted and still lost.",
  }),
  finding({
    id: "f-2",
    persona: "confused-newcomer",
    category: "readability",
    severity: "blocker",
    claim: "No visible cue says the table can be inspected; the clue is unreachable.",
    evidence: [{ kind: "shot", shotId: "shot-table", region: { x: 150, y: 104, w: 112, h: 26 } }],
    quip: "I walked into the same wall nine times. The wall won.",
  }),
  finding({
    id: "f-3",
    persona: "speedrunner",
    category: "difficulty",
    severity: "minor",
    claim: "The shortest win is 7 steps; the accusation unlocks before any clue is read.",
    evidence: [{ kind: "slug", slug: "the-harvest-fair" }],
    quip: "Won in 41 seconds. That is not a mystery, that is a coupon.",
  }),
  finding({
    id: "f-4",
    persona: "accessibility-advocate",
    category: "accessibility",
    severity: "major",
    claim: "Dialogue text is 10 px on the lawn screen.",
    evidence: [{ kind: "shot", shotId: "shot-bar", region: { x: 16, y: 164, w: 288, h: 24 } }],
    quip: "Ten pixels. Ten. My grandmother's cat reads larger.",
  }),
  finding({
    id: "f-5",
    persona: "lore-pedant",
    category: "lore",
    severity: "nit",
    claim: "The Mayor sneezes in line l-12, but canon has her allergic to pollen only.",
    evidence: [{ kind: "slug", slug: "the-mayor" }],
    quip: "Actually, the Mayor has never once sneezed in this register.",
  }),
  finding({
    id: "f-6",
    persona: "grumpy-art-critic",
    category: "visuals",
    severity: "minor",
    claim: "The lawn's hedge overlaps the notebook button.",
    evidence: [{ kind: "shot", shotId: "shot-lawn", region: { x: 250, y: 20, w: 56, h: 40 } }],
    quip: "A hedge is eating the notebook. Tragic. Also lazy.",
  }),
];
const [F1, F2, F3, F4, F5, F6] = FINDINGS as [
  FindingRecord,
  FindingRecord,
  FindingRecord,
  FindingRecord,
  FindingRecord,
  FindingRecord,
];

const sev = (findingId: string, persona: string, severity: Severity): Vote => ({
  findingId,
  persona,
  severity,
});
const VOTES: Vote[] = [
  sev("f-1", "speedrunner", "minor"),
  sev("f-1", "grumpy-art-critic", "major"),
  sev("f-1", "confused-newcomer", "major"),
  sev("f-1", "lore-pedant", "minor"),
  sev("f-1", "accessibility-advocate", "major"),
  sev("f-2", "speedrunner", "minor"),
  sev("f-2", "grumpy-art-critic", "major"),
  sev("f-2", "confused-newcomer", "blocker"),
  sev("f-2", "lore-pedant", "major"),
  sev("f-2", "accessibility-advocate", "blocker"),
  sev("f-3", "speedrunner", "minor"),
  sev("f-3", "grumpy-art-critic", "minor"),
  sev("f-3", "confused-newcomer", "nit"),
];
/** The final ballots: the speedrunner comes round to blocker on f-2, with two dissents left on f-1. */
const DONE_VOTES: Vote[] = VOTES.map((v) =>
  v.findingId === "f-2" && v.persona === "speedrunner" ? { ...v, severity: "blocker" } : v,
);
const POSITIONS: Position[] = [
  { findingId: "f-2", persona: "confused-newcomer", stance: "agree" },
  { findingId: "f-2", persona: "speedrunner", stance: "disagree" },
  { findingId: "f-2", persona: "accessibility-advocate", stance: "disagree" },
  { findingId: "f-2", persona: "lore-pedant", stance: "unsure" },
  { findingId: "f-2", persona: "grumpy-art-critic", stance: "agree" },
  { findingId: "f-1", persona: "speedrunner", stance: "agree" },
];

const meta = {
  component: CriticsCorner,
  parameters: { layout: "fullscreen" },
  args: {
    critics: CRITICS,
    thumbnail: frame(4),
    findings: [],
    phase: "playing",
    grumbles: 0,
    onOpenFinding: fn(),
  },
  decorators: [
    (Story) => (
      <div
        style={{
          width: 860,
          margin: "0 auto",
          padding: "20px 24px 28px",
          background: "var(--ce-canvas)",
        }}
      >
        <Story />
      </div>
    ),
  ],
  render: (args) => <CriticsCorner {...args} shots={shots()} />,
} satisfies Meta<typeof CriticsCorner>;
export default meta;
type Story = StoryObj<typeof meta>;

const two = [F1, F2];
const FILING = {
  phase: "filing" as const,
  findings: two,
  grumbles: grumblesOf(two).value,
};

export const Playing: Story = {
  name: "Playing (huddle + thumbnail)",
  play: async ({ canvas }) => {
    await expect(canvas.getAllByTestId("critic")).toHaveLength(5);
    await expect(canvas.getByTestId("thumbnail")).toBeVisible();
    await expect(canvas.queryAllByTestId("polaroid")).toHaveLength(0);
    await expect(canvas.queryAllByTestId("critic-bubble")).toHaveLength(0);
  },
};

export const FilingTwoPolaroids: Story = {
  name: "Filing: 2 Polaroids, quips typing",
  args: FILING,
  play: async ({ canvas }) => {
    await waitFor(() => expect(canvas.getAllByTestId("polaroid")).toHaveLength(2));
    await waitFor(() => expect(canvas.getAllByTestId("polaroid-circle")).toHaveLength(2), {
      timeout: 4000,
    });
    await waitFor(
      () =>
        expect(canvas.getAllByTestId("critic-bubble").map((b) => b.dataset.kind)).toEqual([
          "quip",
          "quip",
        ]),
      { timeout: 4000 },
    );
  },
};

export const FilingDark: Story = {
  name: "Filing (dark)",
  globals: { theme: "dark" },
  args: FILING,
};

/** The fourth screenshot arrives: only three Polaroids stay on the table, the oldest is gone. */
export const FourShotsThreePolaroids: Story = {
  name: "Four screenshots → three Polaroids",
  args: { phase: "filing", findings: [F1, F2, F4, F6], grumbles: 1 },
  play: async ({ canvas }) => {
    await waitFor(() => expect(canvas.getAllByTestId("polaroid")).toHaveLength(3), {
      timeout: 4000,
    });
    await expect(canvas.queryByRole("button", { name: /^Open f-1:/ })).toBeNull();
    await expect(canvas.getAllByTestId("polaroid").map((p) => p.dataset.age)).toEqual([
      "2",
      "1",
      "0",
    ]);
  },
};

export const Voting: Story = {
  name: "Voting (sealed ballots)",
  args: {
    phase: "voting",
    findings: [F1, F2, F3],
    votes: VOTES,
    grumbles: 1,
  },
  play: async ({ canvas }) => {
    await waitFor(() => expect(canvas.getAllByTestId("critic-bubble").length).toBeGreaterThan(4));
    // Hidden tallies: nothing shows the votes' severities until "done".
    await expect(canvas.queryByTestId("tallies")).toBeNull();
    await expect(canvas.getByTestId("grumbles")).toBeVisible();
  },
};

export const CrossExamWithEscalation: Story = {
  name: "Cross-exam (escalation steams)",
  args: {
    phase: "cross-exam",
    findings: [F1, F2, F3],
    votes: VOTES,
    positions: POSITIONS,
    grumbles: 1,
  },
  play: async ({ canvas }) => {
    await waitFor(() => expect(canvas.getAllByTestId("critic-bubble").length).toBeGreaterThan(4));
    const kinds = canvas.getAllByTestId("reaction").map((r) => r.dataset.reaction);
    await expect(kinds).toContain("steam");
    await expect(kinds).toContain("frown");
    await expect(kinds).toContain("thumbs-up");
    await expect(canvas.queryByTestId("tallies")).toBeNull();
  },
};

export const DoneDrained: Story = {
  name: "Done (meter drained, verdicts shown)",
  args: {
    phase: "done",
    findings: [F1, F2, F3, F5],
    votes: DONE_VOTES,
    grumbles: 0,
  },
  play: async ({ canvas, args }) => {
    await expect(canvas.getByTestId("tallies")).toBeVisible();
    await expect(canvas.getByTestId("grumbles")).toHaveAttribute("data-value", "0.00");
    await expect(canvas.getByRole("meter", { name: "Grumbles" })).toHaveAttribute(
      "aria-valuetext",
      "quiet",
    );
    await expect(canvas.queryAllByTestId("critic-bubble")).toHaveLength(0);
    // The blocker leads the list; clicking a verdict opens its finding.
    const [first] = within(canvas.getByTestId("tallies")).getAllByRole("button");
    await expect(first).toHaveTextContent(/blocker/i);
    await userEvent.click(first as HTMLElement);
    await expect(args.onOpenFinding).toHaveBeenCalledWith("f-2");
  },
};

export const DoneDark: Story = {
  name: "Done (dark)",
  globals: { theme: "dark" },
  args: { phase: "done", findings: [F1, F2, F3, F5], votes: DONE_VOTES, grumbles: 0.25 },
};

export const FilingReducedMotion: Story = {
  name: "Filing (reduced motion)",
  globals: { reducedMotion: "on" },
  args: FILING,
  play: async ({ canvas }) => {
    // No typing, no pops: the final state is there at once.
    await expect(canvas.getAllByTestId("polaroid")).toHaveLength(2);
    await expect(canvas.getAllByTestId("polaroid-circle")).toHaveLength(2);
    for (const b of canvas.getAllByTestId("critic-bubble")) {
      await expect(b).toHaveTextContent(/\w{4,}/);
    }
    await expect(canvas.getAllByText(F2.quip, { exact: false }).length).toBeGreaterThan(0);
  },
};

export const ClickPolaroid: Story = {
  name: "Play: clicking a Polaroid opens the finding",
  args: FILING,
  play: async ({ canvas, args }) => {
    const card = await canvas.findByRole("button", { name: /^Open f-2:/ });
    await userEvent.click(card);
    await expect(args.onOpenFinding).toHaveBeenCalledTimes(1);
    await expect(args.onOpenFinding).toHaveBeenCalledWith("f-2");
  },
};

const STEPS: { phase: CriticsPhase; filed: number; label: string }[] = [
  { phase: "playing", filed: 0, label: "Playing" },
  { phase: "filing", filed: 1, label: "File f-1" },
  { phase: "filing", filed: 2, label: "File f-2" },
  { phase: "filing", filed: 3, label: "File f-3" },
  { phase: "filing", filed: 4, label: "File f-4" },
  { phase: "voting", filed: 4, label: "Vote" },
  { phase: "cross-exam", filed: 4, label: "Cross-examine" },
  { phase: "done", filed: 4, label: "Verdicts" },
];
const ORDER = [F1, F2, F3, F4];

/** Step the whole protocol by hand; "Land a fix" drains the meter. */
function Walkthrough() {
  const [i, setI] = useState(0);
  const [fixed, setFixed] = useState<string[]>([]);
  const step = STEPS[i] ?? STEPS[0];
  const findings = ORDER.slice(0, step?.filed ?? 0);
  const g = grumblesOf(findings, fixed).value;
  const unfixed = findings.find((f) => !fixed.includes(f.id) && f.severity !== "minor");
  return (
    <div>
      <div style={{ display: "flex", gap: 8, padding: "0 0 12px", font: "13px var(--font-ui)" }}>
        <button
          type="button"
          onClick={() => setI((n) => Math.min(STEPS.length - 1, n + 1))}
          disabled={i === STEPS.length - 1}
        >
          Next: {STEPS[Math.min(STEPS.length - 1, i + 1)]?.label}
        </button>
        <button
          type="button"
          onClick={() => unfixed && setFixed((x) => [...x, unfixed.id])}
          disabled={!unfixed}
        >
          Land a fix
        </button>
        <button
          type="button"
          onClick={() => {
            setI(0);
            setFixed([]);
          }}
        >
          Reset
        </button>
      </div>
      <CriticsCorner
        critics={CRITICS}
        thumbnail={frame(4)}
        shots={shots()}
        findings={findings}
        phase={step?.phase ?? "playing"}
        votes={VOTES}
        positions={POSITIONS}
        grumbles={g}
      />
    </div>
  );
}
export const WalkThrough: Story = {
  name: "Walk-through (step the protocol)",
  render: () => <Walkthrough />,
  play: async ({ canvas }) => {
    const next = () => canvas.getByRole("button", { name: /^Next:/ });
    for (let n = 0; n < 5; n++) await userEvent.click(next());
    await waitFor(() => expect(canvas.getAllByTestId("polaroid")).toHaveLength(3));
    await expect(canvas.getByTestId("grumbles")).toHaveAttribute("data-value", "1.00");
    await userEvent.click(canvas.getByRole("button", { name: "Land a fix" }));
    await expect(Number(canvas.getByTestId("grumbles").dataset.value)).toBeLessThan(1);
  },
};

/* ---------- studio evidence (frames, regions, text, files...) ---------- */

const LONG_QUOTE =
  "Welcome, traveller! Press START to begin your adventure. Use the arrow keys to move, SPACE to jump, and Z to throw a snowball at anything that looks suspicious or cold. Good luck out there, and mind the ice. Seriously, the ice.";
const MARKUP_QUOTE = "<b>Press</b> START <img src=x onerror=alert(1)>";

const STUDIO_FINDINGS: FindingRecord[] = [
  finding({
    id: "f-21",
    persona: "speedrunner",
    category: "feel",
    severity: "major",
    claim: "The jump feels floaty: the hero hangs in the air for almost a second.",
    evidence: [{ kind: "frame", frame: 412 }],
    quip: "I've seen glaciers with better air control.",
  }),
  finding({
    id: "f-22",
    persona: "confused-newcomer",
    category: "readability",
    severity: "minor",
    claim: "The start screen text is a wall of words and hides the button.",
    evidence: [{ kind: "text", frame: 3, text: LONG_QUOTE }],
    quip: "I read the whole thing and still don't know where to click.",
  }),
  finding({
    id: "f-23",
    persona: "grumpy-art-critic",
    category: "bug",
    severity: "blocker",
    claim: "The door can't be opened: the handle is drawn but never reacts.",
    evidence: [
      { kind: "region", shotId: "shot-door", frame: 280, region: { x: 52, y: 44, w: 38, h: 34 } },
    ],
    quip: "A door that doesn't open is a wall with ambitions.",
  }),
];
const [S1, S2, S3] = STUDIO_FINDINGS as [FindingRecord, FindingRecord, FindingRecord];

/** Studio findings on the table: a frame with no screenshot yet ("Frame 412"), text on screen quoted (cut at 200
    characters) and a region of a screenshot that exists, ringed in red. */
export const StudioEvidence: Story = {
  name: "Studio evidence: frame, quoted text, ringed region",
  args: { phase: "filing", findings: [S1, S2, S3], grumbles: 1 },
  play: async ({ canvas }) => {
    await waitFor(() => expect(canvas.getAllByTestId("polaroid")).toHaveLength(3), {
      timeout: 4000,
    });
    const notes = canvas.getAllByTestId("polaroid-note");
    await expect(notes).toHaveLength(2);
    await expect(notes[0]).toHaveTextContent("Frame 412");
    await expect(notes[1]).toHaveTextContent("Text at frame 3");
    const quote = canvas.getByTestId("polaroid-quote");
    await expect(quote.textContent?.length ?? 0).toBeLessThanOrEqual(202);
    await waitFor(() => expect(canvas.getAllByTestId("polaroid-circle")).toHaveLength(1), {
      timeout: 4000,
    });
    // The margin uses the plain-words label.
    await expect(canvas.getByText("game feel · major")).toBeInTheDocument();
    await expect(canvas.getByText("readability · minor")).toBeInTheDocument();
  },
};

export const StudioEvidenceDark: Story = {
  name: "Studio evidence (dark)",
  globals: { theme: "dark" },
  args: { phase: "filing", findings: [S1, S2, S3], grumbles: 1 },
};

export const StudioEvidenceReducedMotion: Story = {
  name: "Studio evidence (reduced motion)",
  globals: { reducedMotion: "on" },
  args: { phase: "filing", findings: [S1, S2, S3], grumbles: 1 },
  play: async ({ canvas }) => {
    await expect(canvas.getAllByTestId("polaroid")).toHaveLength(3);
    await expect(canvas.getAllByTestId("polaroid-note")).toHaveLength(2);
    await expect(canvas.getAllByTestId("polaroid-circle")).toHaveLength(1);
  },
};

const VARIANTS: { label: string; evidence: FindingRecord["evidence"][number] }[] = [
  { label: "frame", evidence: { kind: "frame", frame: 412 } },
  {
    label: "region",
    evidence: {
      kind: "region",
      shotId: "shot-none",
      frame: 280,
      region: { x: 5, y: 5, w: 20, h: 20 },
    },
  },
  {
    label: "state-diff",
    evidence: {
      kind: "state-diff",
      fromFrame: 380,
      toFrame: 412,
      paths: ["player.health", "score", "door.open"],
    },
  },
  { label: "route", evidence: { kind: "route", routeId: "r-4", toFrame: 900 } },
  { label: "file", evidence: { kind: "file", path: "src/player/jump.ts", line: 42 } },
  { label: "text", evidence: { kind: "text", frame: 7, text: MARKUP_QUOTE } },
];

/** Every new evidence kind as a card with no screenshot. Markup in game text stays plain characters. */
export const EvidenceVariants: StoryObj = {
  name: "Every new evidence kind, no screenshot",
  parameters: { layout: "fullscreen" },
  render: () => (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: "repeat(3, 180px)",
        gap: 34,
        padding: "34px 40px 20px",
        background: "var(--ce-canvas)",
        justifyContent: "center",
      }}
    >
      {VARIANTS.map((v, i) => {
        const f = finding({
          id: `f-${40 + i}`,
          persona: "speedrunner",
          category: "feel",
          evidence: [v.evidence],
        });
        return (
          <div key={v.label} style={{ position: "relative", height: 150 }}>
            <Polaroid
              findingId={f.id}
              note={describeEvidence(v.evidence)}
              claim={v.label}
              caption={polaroidCaption(f)}
              slot={{ x: 50, y: 55 }}
              age={0}
              tilt={i % 2 ? 2.5 : -3}
              order={i}
            />
          </div>
        );
      })}
    </div>
  ),
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    await waitFor(() => expect(c.getAllByTestId("polaroid")).toHaveLength(6));
    const titles = c.getAllByTestId("polaroid-note").map((n) => n.textContent ?? "");
    await expect(titles[0]).toContain("Frame 412");
    await expect(titles[2]).toContain("Frames 380 to 412 · 3 changes: player.health");
    await expect(titles[3]).toContain("Route r-4 · up to frame 900");
    await expect(titles[4]).toContain("src/player/jump.ts, line 42");
    // Text is text: the markup shows as characters and creates no elements.
    await expect(titles[5]).toContain("<b>Press</b> START");
    await expect(canvasElement.querySelector("b")).toBeNull();
    await expect(canvasElement.querySelector("img[src='x']")).toBeNull();
  },
};
