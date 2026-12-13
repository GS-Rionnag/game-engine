import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent } from "storybook/test";
import { GameListItem, type GameSummary } from "./GameListItem";

// A fixed clock keeps the relative dates stable in stories, screenshots and tests.
const NOW = new Date(2026, 11, 5, 14, 0, 0);

const GAME: GameSummary = {
  id: "storm",
  title: "The Missing Storm",
  logline:
    "The town's bottled storm is gone and the fair is tomorrow. Question the hill and name the thief before the rain is sold.",
  updatedAt: new Date(2026, 11, 2, 9, 30),
  type: "Mystery",
};

const meta = {
  title: "Shelf/GameListItem",
  component: GameListItem,
  args: { game: GAME, now: NOW, onOpen: fn(), onRename: fn(), onDelete: fn() },
  parameters: { layout: "padded" },
  decorators: [
    (Story) => (
      <div className="w-[640px] max-w-full">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof GameListItem>;
export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {
  play: async ({ canvas, args }) => {
    await expect(canvas.getByRole("heading", { name: "The Missing Storm" })).toBeVisible();
    await expect(canvas.getByText("3 days ago")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Play The Missing Storm" }));
    await expect(args.onOpen).toHaveBeenCalledWith("storm");
    await expect(args.onOpen).toHaveBeenCalledTimes(1);
  },
};

/** Clicking anywhere on the row opens it; the secondary actions do not. */
export const RowClickAndActions: Story = {
  play: async ({ canvas, args }) => {
    await userEvent.click(canvas.getByRole("heading", { name: "The Missing Storm" }));
    await expect(args.onOpen).toHaveBeenCalledTimes(1);
    await userEvent.click(canvas.getByRole("button", { name: "Rename The Missing Storm" }));
    await expect(args.onRename).toHaveBeenCalledWith("storm");
    await userEvent.click(canvas.getByRole("button", { name: "Delete The Missing Storm" }));
    await expect(args.onDelete).toHaveBeenCalledWith("storm");
    await expect(args.onOpen).toHaveBeenCalledTimes(1);
  },
};

/** Keyboard: Tab reaches Rename, Delete, then the open button; Enter opens. The row draws the focus ring. */
export const Keyboard: Story = {
  play: async ({ canvas, args }) => {
    await userEvent.tab();
    await expect(canvas.getByRole("button", { name: "Rename The Missing Storm" })).toHaveFocus();
    await userEvent.tab();
    await userEvent.tab();
    await expect(canvas.getByRole("button", { name: "Play The Missing Storm" })).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect(args.onOpen).toHaveBeenCalledWith("storm");
  },
};

export const Building: Story = {
  args: {
    game: { ...GAME, status: "building", updatedAt: new Date(2026, 11, 5, 13, 52) },
    onRename: undefined,
    onDelete: undefined,
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Building")).toBeVisible();
    await expect(
      canvas.getByRole("button", { name: "View build The Missing Storm" }),
    ).toBeVisible();
  },
};

export const Failed: Story = {
  args: { game: { ...GAME, status: "failed", updatedAt: new Date(2026, 11, 4, 22, 10) } },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Stopped")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "See why The Missing Storm" })).toBeVisible();
  },
};

export const LongText: Story = {
  args: {
    game: {
      ...GAME,
      title:
        "The Very Long and Unreasonably Detailed Case of the Missing Storm at the Quillbarrow Harvest Fair",
      logline:
        "An exceedingly long logline that keeps going well past two lines so that the clamp has something to cut: the Mayor, the Captain, Silas Thorne, Widow Fenn, Gammer Rook, a clerk with inky cuffs, and a weather-vane that will not stop talking.",
    },
  },
};

export const WithThumbnail: Story = {
  args: {
    game: {
      ...GAME,
      thumbnailSrc: `data:image/svg+xml;utf8,${encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 88 60"><rect width="88" height="60" fill="#e3e7e2"/><rect x="10" y="8" width="30" height="22" fill="none" stroke="#2846a0" stroke-width="2"/><rect x="46" y="8" width="32" height="44" fill="none" stroke="#2846a0" stroke-width="2"/><rect x="10" y="36" width="30" height="16" fill="none" stroke="#2846a0" stroke-width="2"/><circle cx="25" cy="19" r="4" fill="#fbfbf8" stroke="#2846a0"/></svg>',
      )}`,
    },
  },
};

export const Shelf: Story = {
  render: (args) => (
    <ul className="m-0 flex list-none flex-col gap-2 p-0">
      <li>
        <GameListItem
          {...args}
          game={{ ...GAME, status: "building", updatedAt: new Date(2026, 11, 5, 13, 52) }}
        />
      </li>
      <li>
        <GameListItem {...args} />
      </li>
      <li>
        <GameListItem
          {...args}
          game={{
            id: "orchard-chase",
            title: "Chase Through the Orchards",
            logline: "A short, silly chase across the Mayor's orchards.",
            updatedAt: new Date(2026, 10, 12, 18, 0),
            type: "Adventure",
          }}
        />
      </li>
      <li>
        <GameListItem
          {...args}
          game={{
            id: "fair",
            title: "The Harvest Fair",
            logline: "Work out which cup is yours before the clock starts again.",
            updatedAt: new Date(2026, 11, 4, 22, 10),
            type: "Puzzle",
            status: "failed",
          }}
        />
      </li>
    </ul>
  ),
};
