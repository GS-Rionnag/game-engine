import type { ClaudeAccount, EngineEvent } from "@ce/contracts";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useMemo } from "react";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import fixture from "../../../test/fixtures/studio-events.jsonl?raw";
import { Burrow, type BurrowStudio } from "../screens/Burrow/Burrow";
import { checkBurrowLayout } from "../screens/Burrow/layout-check";
import { createReplay, studioScript } from "../screens/Burrow/replay";
import { StudioStart } from "./StudioStart";
import { checkStudioLayout } from "./studio-layout-check";

/* The studio flow (R5) as the app shows it: the start screen with the account picker, then the Burrow on a scripted
   build (test/fixtures/studio-events.jsonl: a synthetic world, never the bundled worlds/quillbarrow/data) with the round card, the brief
   sheet, the live game on the board, the needs-you cards and the unsupported card. Every story runs the layout checks
   (studio-layout-check.ts for the studio's own cards, layout-check.ts for the Burrow round them) at 1280 × 800 and
   1100 × 720, light and dark. The app's 52 px top bar is drawn so the space matches the real window. */

const SCRIPT = studioScript(fixture);
const seqOf = (pred: (e: EngineEvent) => boolean): number => SCRIPT.find(pred)?.seq ?? 0;

/** The scripted build up to `seq`, plus `extra` events after it (re-stamped in order). */
function upTo(seq: number, extra: Partial<EngineEvent>[] = []): EngineEvent[] {
  const head = SCRIPT.filter((e) => e.seq <= seq);
  const last = head.at(-1);
  const t0 = last ? Date.parse(last.at) : 0;
  const tail = extra.map(
    (e, i) =>
      ({
        ...e,
        buildId: last?.buildId ?? "b",
        seq: seq + 1 + i,
        at: new Date(t0 + (i + 1) * 300).toISOString(),
      }) as EngineEvent,
  );
  return [...head, ...tail];
}

const ROUND = seqOf((e) => e.type === "questions.asked");
const FIRST_BRIEF = seqOf((e) => e.type === "brief.proposed");
const REVISION = 138;
const PLAY = seqOf((e) => e.type === "build.result" && e.result.mode === "play") + 3;
const BUDGET = seqOf((e) => e.type === "crew.paused" && e.reason === "budget");

/** A random win and the finding the engine announces for it (the waiver card needs the real id). */
const FUZZ_WIN: Partial<EngineEvent>[] = [
  {
    type: "fuzz.result",
    result: {
      key: "f".repeat(64),
      runs: 8,
      frames: 600,
      crashes: [],
      stuck: [],
      wins: [{ seed: 11, frame: 52 }],
      passed: true,
    },
  } as Partial<EngineEvent>,
  {
    type: "critic.finding",
    finding: {
      id: "f-90",
      persona: "fuzz",
      status: "verified",
      confirmations: 1,
      severity: "blocker",
      category: "bug",
      claim:
        "Random play won the game in 1 fuzz run of 8 (seed 11 at frame 52): the win check does not need the goal.",
      evidence: [{ kind: "frame", frame: 52 }],
      fixHint: "Make the win check require the goal the brief names.",
      quip: "A monkey on the keyboard just beat your game.",
    },
  } as Partial<EngineEvent>,
];

const MOMENTS: Record<string, () => EngineEvent[]> = {
  round: () => upTo(ROUND),
  brief: () => upTo(FIRST_BRIEF),
  revision: () => upTo(REVISION),
  game: () => upTo(PLAY),
  budget: () => upTo(BUDGET),
  waiver: () => upTo(PLAY, FUZZ_WIN),
  /** A brief revision and a fuzz waiver at once: the brief first, the waiver queued behind it. */
  revisionWaiver: () => upTo(REVISION, FUZZ_WIN),
  unsupported: () =>
    upTo(FIRST_BRIEF, [{ type: "build.failed", reason: "unsupported" } as Partial<EngineEvent>]),
};

/** A stand-in for a play dist's page (the real one is served on `ce-game:` by main). */
const GAME_PAGE = `data:text/html,${encodeURIComponent(`<!doctype html><html><body style="margin:0;background:#0d0b1c;overflow:hidden">
<canvas id="c" width="640" height="360" style="width:100vw;height:100vh;display:block"></canvas>
<script>const c=document.getElementById("c").getContext("2d");let t=0;
function f(){t++;c.fillStyle="#0d0b1c";c.fillRect(0,0,640,360);c.fillStyle="#1f1a3d";c.fillRect(0,290,640,70);
for(let i=0;i<12;i++){c.fillStyle="#2b2550";c.fillRect(i*56,250-((i*37)%60),40,40+((i*37)%60));}
const x=60+((t*2)%520);const g=c.createRadialGradient(x,262,4,x,262,70);g.addColorStop(0,"rgba(255,214,120,.9)");g.addColorStop(1,"rgba(255,214,120,0)");
c.fillStyle=g;c.beginPath();c.arc(x,262,70,0,7);c.fill();c.fillStyle="#f6f1e6";c.fillRect(x-6,262,12,26);
c.font="16px sans-serif";c.fillStyle="#c9c4ff";c.fillText("Lanterns: "+(3+Math.floor(t/90)%4),16,28);requestAnimationFrame(f);}f();</script></body></html>`)}`;

const ok = () => Promise.resolve();

function fakeStudio(): BurrowStudio {
  return {
    ref: { worldId: "quillbarrow", gameId: "lantern-run" },
    answerRound: fn(ok),
    approveBrief: fn(ok),
    crew: fn(ok),
    readFile: async () => ({ kind: "text", text: "export const lanterns = 3;\n" }),
    stop: fn(),
    newBuild: fn(),
    gameUrl: () => GAME_PAGE,
  };
}

const ACCOUNTS: ClaudeAccount[] = [
  {
    id: "claude-work",
    driver: "claude",
    displayName: "Claude Work",
    enabled: true,
    managedConfigDir: false,
    env: [],
  },
  {
    id: "claude-home",
    driver: "claude",
    displayName: "Claude Home",
    enabled: true,
    managedConfigDir: false,
    env: [],
  },
  {
    id: "team",
    driver: "claude",
    displayName: "Team (API)",
    enabled: true,
    managedConfigDir: true,
    env: [],
  },
];
const SIGNED_IN = { installed: true, loggedIn: true, checkedAt: 1 };
const SIGNED_OUT = { installed: true, loggedIn: false, checkedAt: 1 };

interface Args {
  width: number;
  height: number;
  /** "start", "start-signed-out", or a Burrow moment. */
  scene: string;
}

function TopBar() {
  return (
    <div className="flex h-[52px] shrink-0 items-center justify-between border-b border-line-soft bg-surface px-6">
      <span className="font-text text-[17px] font-medium text-text">Quillbarrow</span>
      <span className="font-ui text-ui text-muted">Studio · World · Settings</span>
    </div>
  );
}

function Scene({ width, height, scene }: Args) {
  const studio = useMemo(fakeStudio, []);
  const events = useMemo(
    () => (scene in MOMENTS ? createReplay(MOMENTS[scene]?.() ?? [], { startAtSeq: 1e9 }) : null),
    [scene],
  );
  return (
    <div style={{ width, height }} className="flex flex-col overflow-hidden bg-canvas">
      <TopBar />
      <div className="min-h-0 flex-1">
        {events ? (
          <Burrow
            events={events}
            worldName="Sample world"
            studio={studio}
            onSendMessage={fn()}
            onPause={fn()}
            onResume={fn()}
            onStop={fn()}
            onRedo={fn()}
            onPlay={fn()}
          />
        ) : (
          <StudioStart
            worldName="Sample world"
            accounts={ACCOUNTS}
            defaultId="claude-work"
            checks={{
              "claude-work": scene === "start-signed-out" ? SIGNED_OUT : SIGNED_IN,
              "claude-home": SIGNED_OUT,
              team: "checking",
            }}
            cli={{ label: "Claude Code 2.1.330", state: "clear" }}
            onStart={fn(ok)}
            onManageAccounts={fn()}
          />
        )}
      </div>
    </div>
  );
}

const meta = {
  title: "Studio/Flow",
  component: Scene,
  parameters: { layout: "fullscreen" },
  args: { width: 1280, height: 800, scene: "start" },
} satisfies Meta<Args>;
export default meta;
type Story = StoryObj<typeof meta>;
type Play = NonNullable<Story["play"]>;

const SMALL = { width: 1100, height: 720 };
const dark = { theme: "dark" };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Both checks, twice in a row half a second apart once the moment has settled. */
async function tidy(root: HTMLElement, burrow: boolean): Promise<void> {
  if (burrow) {
    await waitFor(
      () =>
        expect(
          root.querySelectorAll(
            ".ce-dots__hit:is([data-state=hatching],[data-state=retiring],[data-state=done])",
          ),
        ).toHaveLength(0),
      { timeout: 12_000 },
    );
    await sleep(1500);
  } else await sleep(300);
  let problems: string[] = [];
  let clean = 0;
  const end = Date.now() + 4000;
  while (Date.now() < end && clean < 2) {
    problems = [...checkStudioLayout(root), ...(burrow ? checkBurrowLayout(root) : [])];
    clean = problems.length === 0 ? clean + 1 : 0;
    if (clean < 2) await sleep(500);
  }
  if (clean < 2) throw new Error(`Layout problems:\n${problems.join("\n")}`);
}

/** The four sizes × themes of one play. */
function four(base: Story): Record<"L" | "D" | "S" | "SD", Story> {
  return {
    L: base,
    D: { ...base, globals: dark },
    S: { ...base, args: { ...base.args, ...SMALL } },
    SD: { ...base, args: { ...base.args, ...SMALL }, globals: dark },
  };
}

/* ---------- the start screen ---------- */

const start: Play = async ({ canvasElement }) => {
  const c = within(canvasElement);
  await userEvent.type(
    c.getByTestId("studio-prompt"),
    "A short chase home before the lamps go out",
  );
  await expect(c.getByTestId("studio-start-build")).toBeEnabled();
  await tidy(canvasElement, false);
};
const s1 = four({ args: { scene: "start" }, play: start });
/** Ready to build: the default account is signed in. */
export const Start = s1.L;
export const StartDark = s1.D;
export const StartMinimum = s1.S;
export const StartMinimumDark = s1.SD;

const signedOut: Play = async ({ canvasElement }) => {
  const c = within(canvasElement);
  await userEvent.type(
    c.getByTestId("studio-prompt"),
    "A puzzle where every move wakes somebody up",
  );
  await expect(c.getByTestId("studio-start-build")).toBeDisabled();
  await expect(c.getByTestId("studio-start-reason")).toHaveTextContent(/signed out/);
  await tidy(canvasElement, false);
};
/** Build is off, with the reason, while the account is signed out. */
export const StartSignedOut: Story = { args: { scene: "start-signed-out" }, play: signedOut };
export const StartSignedOutMinimumDark: Story = {
  args: { scene: "start-signed-out", ...SMALL },
  globals: dark,
  play: signedOut,
};

const picker: Play = async ({ canvasElement }) => {
  const c = within(canvasElement);
  await userEvent.click(c.getByTestId("account-picker"));
  const menu = await c.findByTestId("account-menu");
  await expect(within(menu).getAllByTestId("account-option")).toHaveLength(3);
  await expect(within(menu).getByTestId("account-manage")).toBeVisible();
  await tidy(canvasElement, false);
  // Picking another account is per build: the trigger shows it, and Build follows its state.
  await userEvent.click(within(menu).getAllByTestId("account-option")[1] as HTMLElement);
  await expect(c.getByTestId("account-picker")).toHaveAccessibleName(/Claude Home, Signed out/);
};
const s2 = four({ args: { scene: "start" }, play: picker });
/** The account picker open: each enabled account with its cue and state, the default marked, "Manage accounts…". */
export const AccountPickerOpen = s2.L;
export const AccountPickerOpenDark = s2.D;
export const AccountPickerOpenMinimum = s2.S;
export const AccountPickerOpenMinimumDark = s2.SD;

/* ---------- the Burrow: cards on the board ---------- */

const round: Play = async ({ canvasElement }) => {
  const c = within(canvasElement);
  const card = await c.findByTestId("round-card", {}, { timeout: 8000 });
  await expect(within(card).getAllByTestId("round-question").length).toBeGreaterThan(0);
  await tidy(canvasElement, true);
};
const r = four({ args: { scene: "round" }, play: round });
/** Round 1 on the board: the Director's free questions and the engine's cards. */
export const RoundCard = r.L;
export const RoundCardDark = r.D;
export const RoundCardMinimum = r.S;
export const RoundCardMinimumDark = r.SD;

const brief: Play = async ({ canvasElement }) => {
  const c = within(canvasElement);
  await c.findByTestId("brief-sheet", {}, { timeout: 8000 });
  await expect(c.getByTestId("brief-approve")).toBeEnabled();
  await tidy(canvasElement, true);
};
const b = four({ args: { scene: "brief" }, play: brief });
/** The first brief waits for the customer: Approve, or Approve with edits. */
export const BriefSheet = b.L;
export const BriefSheetDark = b.D;
export const BriefSheetMinimum = b.S;
export const BriefSheetMinimumDark = b.SD;

const briefEdit: Play = async ({ canvasElement }) => {
  const c = within(canvasElement);
  await userEvent.click(await c.findByTestId("brief-edit", {}, { timeout: 8000 }));
  const title = c.getByTestId("brief-edit-title");
  await userEvent.clear(title);
  await userEvent.type(title, "Lantern Run Home");
  await expect(c.getByTestId("brief-approve-edits")).toBeEnabled();
  await tidy(canvasElement, true);
};
const be = four({ args: { scene: "brief" }, play: briefEdit });
/** "Approve with edits": the text fields open for editing; approving sends only what changed. */
export const BriefEdit = be.L;
export const BriefEditDark = be.D;
export const BriefEditMinimum = be.S;
export const BriefEditMinimumDark = be.SD;

const revision: Play = async ({ canvasElement }) => {
  const c = within(canvasElement);
  await c.findByTestId("brief-diff", {}, { timeout: 8000 });
  await tidy(canvasElement, true);
};
const rv = four({ args: { scene: "revision" }, play: revision });
/** A revision: what changed since the approved version, then the sheet. */
export const BriefRevision = rv.L;
export const BriefRevisionDark = rv.D;
export const BriefRevisionMinimum = rv.S;
export const BriefRevisionMinimumDark = rv.SD;

const game: Play = async ({ canvasElement }) => {
  const c = within(canvasElement);
  const frame = await c.findByTestId("board-game-frame", {}, { timeout: 8000 });
  await expect(frame).toHaveAttribute("sandbox", "allow-scripts");
  await tidy(canvasElement, true);
};
const g = four({ args: { scene: "game" }, play: game });
/** The latest play dist live on the board (a stand-in page here; the app frames the real one on `ce-game:`). */
export const GameOnBoard = g.L;
export const GameOnBoardDark = g.D;
export const GameOnBoardMinimum = g.S;
export const GameOnBoardMinimumDark = g.SD;

const budget: Play = async ({ canvasElement }) => {
  const c = within(canvasElement);
  await c.findByTestId("budget-card", {}, { timeout: 8000 });
  await expect(c.getByTestId("budget-raise")).toBeEnabled();
  await tidy(canvasElement, true);
};
const bu = four({ args: { scene: "budget" }, play: budget });
/** Paused at the budget: continue, raise the cap and continue, or stop. Docked at the board's foot. */
export const BudgetCard = bu.L;
export const BudgetCardDark = bu.D;
export const BudgetCardMinimum = bu.S;
export const BudgetCardMinimumDark = bu.SD;

const waiver: Play = async ({ canvasElement }) => {
  const c = within(canvasElement);
  await c.findByTestId("waiver-card", {}, { timeout: 8000 });
  await expect(c.getByTestId("waiver-submit")).toBeDisabled();
  await userEvent.type(c.getByTestId("waiver-reason"), "Winning by chance is part of the fun.");
  await expect(c.getByTestId("waiver-submit")).toBeEnabled();
  await tidy(canvasElement, true);
};
const w = four({ args: { scene: "waiver" }, play: waiver });
/** Random play won: the customer may waive it with a reason (the only way to waive a fuzz win). */
export const FuzzWaiver = w.L;
export const FuzzWaiverDark = w.D;
export const FuzzWaiverMinimum = w.S;
export const FuzzWaiverMinimumDark = w.SD;

const unsupported: Play = async ({ canvasElement }) => {
  const c = within(canvasElement);
  await c.findByTestId("unsupported-card", {}, { timeout: 8000 });
  await tidy(canvasElement, true);
};
const u = four({ args: { scene: "unsupported" }, play: unsupported });
/** An older studio's build: it can't continue here, and says so in place of the board. */
export const Unsupported = u.L;
export const UnsupportedDark = u.D;
export const UnsupportedMinimum = u.S;
export const UnsupportedMinimumDark = u.SD;

const revisionWaiver: Play = async ({ canvasElement }) => {
  const c = within(canvasElement);
  await c.findByTestId("brief-sheet", {}, { timeout: 8000 });
  await expect(c.getByTestId("board-needs-queued")).toHaveTextContent(/Random play won the game/);
  await expect(c.queryByTestId("waiver-card")).toBeNull();
  await tidy(canvasElement, true);
};
const rw = four({ args: { scene: "revisionWaiver" }, play: revisionWaiver });
/** A brief revision and a fuzz waiver pending together: the brief is decided first; the waiver waits as one line. */
export const RevisionAndWaiver = rw.L;
export const RevisionAndWaiverDark = rw.D;
export const RevisionAndWaiverMinimum = rw.S;
export const RevisionAndWaiverMinimumDark = rw.SD;
