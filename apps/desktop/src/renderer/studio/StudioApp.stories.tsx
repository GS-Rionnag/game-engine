import type { EngineEvent } from "@ce/contracts";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { StrictMode, useState } from "react";
import { expect, userEvent, waitFor, within } from "storybook/test";
import fixture from "../../../test/fixtures/studio-events.jsonl?raw";
import type { CeApi } from "../../shared/ce-api";
import { studioScript } from "../screens/Burrow/replay";
import { Studio } from "../screens/Studio";

/* The Studio screen as the app mounts it: under React's StrictMode, with a stand-in `window.ce`. Companion to the
   unit regression (test/studio-feed.test.ts) for
   WO12.R5-bug1: in `npm run dev` the round card never appeared. StrictMode (development builds only) mounts, unmounts
   and mounts again; the screen's event feed was disposed on the first unmount and never heard another event, so the
   Burrow stayed empty. The packaged (production) app never double-mounts, so the e2e passed. (This story harness also
   runs React's production build, so it shows the whole flow but cannot double-mount: the unit test pins the cause.) The stand-in host emits
   the build's first events while the start is still being answered, as the real host does, and more afterwards. */

const SCRIPT = studioScript(fixture);
const ROUND = SCRIPT.find((e) => e.type === "questions.asked")?.seq ?? 0;
const BUILD = SCRIPT[0]?.buildId ?? "b";

function fakeCe(): CeApi {
  const listeners = new Set<(e: EngineEvent) => void>();
  const emit = (e: EngineEvent) => {
    for (const l of [...listeners]) l(e);
  };
  const ok = () => Promise.resolve();
  const api = {
    version: "0.0.0-story",
    getStatus: async () => ({
      providers: [{ id: "claude", status: { installed: true, version: "2.1.330" } }],
    }),
    getDataset: () => Promise.reject(new Error("no dataset in this story")),
    getPassage: () => Promise.reject(new Error("no passages")),
    getSettings: () => Promise.reject(new Error("no settings")),
    setSettings: () => Promise.reject(new Error("no settings")),
    onEvent: (cb: (e: EngineEvent) => void) => {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    startBuild: async () => {
      // The host's first events (up to the first round) arrive before the start is answered...
      for (const e of SCRIPT.filter((x) => x.seq < ROUND)) emit(e);
      await new Promise((r) => setTimeout(r, 30));
      // ...and the round itself right after it.
      setTimeout(() => {
        for (const e of SCRIPT.filter((x) => x.seq === ROUND)) emit(e);
      }, 60);
      return { buildId: BUILD, gameId: "lantern-run" };
    },
    cancelBuild: ok,
    studio: {
      answerRound: ok,
      approveBrief: async () => ({ version: 1 }),
      crewControl: ok,
      readProjectFile: () => Promise.reject(new Error("no files")),
      sendMessage: ok,
    },
    accounts: {
      list: async () => ({
        accounts: [
          {
            id: "claude-work",
            driver: "claude",
            displayName: "Claude Work",
            enabled: true,
            managedConfigDir: false,
            env: [],
          },
        ],
        defaultAccountId: "claude-work",
      }),
      status: async () => ({ installed: true, loggedIn: true, checkedAt: 1 }),
      onSignInProgress: () => () => {},
    },
    usage: { onChange: () => () => {} },
  };
  return api as unknown as CeApi;
}

function App({ strict = true }: { strict?: boolean }) {
  // Installed before the screen's first render (its effects read `window.ce`).
  useState(() => Object.assign(window, { ce: fakeCe() }));
  const body = (
    <div style={{ width: 1280, height: 852 }} className="bg-canvas">
      <Studio />
    </div>
  );
  return strict ? <StrictMode>{body}</StrictMode> : body;
}

const meta = {
  title: "Studio/App (StrictMode)",
  component: App,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof App>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Start a build under StrictMode: the round card appears (the feed survives the double mount). */
export const StartToRoundCard: Story = {
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    await userEvent.type(
      await c.findByTestId("studio-prompt"),
      "A short chase home before the lamps go out",
    );
    const start = c.getByTestId("studio-start-build");
    await expect(start).toBeEnabled();
    await userEvent.click(start);
    // The card settles in (it fades up from opacity 0): wait for it to be visible, not just present.
    await waitFor(() => expect(c.getByTestId("round-card")).toBeVisible(), { timeout: 8000 });
  },
};

/** The same without StrictMode (the packaged app's behaviour): it passed before the fix too. */
export const StartWithoutStrictMode: Story = {
  args: { strict: false },
  play: StartToRoundCard.play,
};
