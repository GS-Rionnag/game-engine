import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, screen, userEvent, waitFor, within } from "storybook/test";
import { Button } from "../Button";
import { Toast } from "./Toast";
import { ToastProvider, useToast } from "./ToastProvider";

const meta = {
  title: "Feedback/Toast",
  component: Toast,
  // Static cards never auto-dismiss in stories; the provider stories below cover the timer.
  args: {
    duration: 0,
    onDismiss: fn(),
    children: "Added to notebook: the vault shelf is still cold.",
  },
  parameters: { layout: "padded" },
} satisfies Meta<typeof Toast>;
export default meta;

type Story = StoryObj<typeof meta>;

export const Info: Story = {
  args: { variant: "info", children: "Your game is saved to the shelf." },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("status")).toHaveTextContent("Your game is saved to the shelf.");
  },
};
export const Success: Story = {
  args: { variant: "success", children: "Built. Press Play to try it." },
};
export const Warning: Story = {
  args: { variant: "warning", children: "Claude is nearly at its limit. Builds may pause." },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("alert")).toBeVisible();
  },
};
export const ErrorToast: Story = {
  name: "Error",
  args: { variant: "error", children: "Couldn't save. Free some disk space, then try again." },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("alert")).toHaveTextContent(/Couldn't save/);
  },
};

export const WithAction: Story = {
  args: {
    variant: "info",
    children: "Deleted “The Harvest Fair”.",
    actionLabel: "Undo",
    onAction: fn(),
  },
  play: async ({ canvas, args }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Undo" }));
    await expect(args.onAction).toHaveBeenCalledTimes(1);
    await expect(args.onDismiss).toHaveBeenCalledTimes(1);
  },
};

export const Dismissable: Story = {
  args: { variant: "info" },
  play: async ({ canvas, args }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Dismiss" }));
    await expect(args.onDismiss).toHaveBeenCalledTimes(1);
  },
};

export const LongMessage: Story = {
  args: {
    variant: "warning",
    children:
      "The Lorekeeper found two passages that disagree about when the trial happens. Pick one source and rebuild, or let the Director choose.",
  },
};

/** All four on every surface the shell uses: glass over canvas in each theme. */
export const AllVariants: Story = {
  render: () => (
    <div className="flex flex-col gap-3 rounded-lg bg-canvas p-6">
      <Toast variant="info" duration={0} onDismiss={() => {}}>
        Your game is saved to the shelf.
      </Toast>
      <Toast variant="success" duration={0} onDismiss={() => {}}>
        Built. Press Play to try it.
      </Toast>
      <Toast variant="warning" duration={0} onDismiss={() => {}} actionLabel="Review">
        Two passages disagree about the trial date.
      </Toast>
      <Toast variant="error" duration={0} onDismiss={() => {}}>
        Couldn't save. Free some disk space, then try again.
      </Toast>
    </div>
  ),
};

function Demo({ duration, variant }: { duration?: number; variant?: "info" | "error" }) {
  const toast = useToast();
  return (
    <Button
      variant="primary"
      onClick={() =>
        toast.show({ variant, message: "Added to notebook: the crust is still warm.", duration })
      }
    >
      Add a clue
    </Button>
  );
}

/** The provider: a button shows a toast in the live region; the dismiss button removes it. */
export const ProviderShowAndDismiss: Story = {
  render: () => (
    <ToastProvider>
      <Demo duration={0} />
    </ToastProvider>
  ),
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Add a clue" }));
    const body = within(document.body);
    const note = await body.findByRole("status");
    await expect(note).toHaveTextContent(/Added to notebook/);
    await userEvent.click(body.getByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(body.queryByRole("status")).toBeNull());
  },
};

/** Auto-dismiss: gone by itself after the duration (short here so the test is quick). */
export const ProviderAutoDismiss: Story = {
  render: () => (
    <ToastProvider>
      <Demo duration={600} />
    </ToastProvider>
  ),
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Add a clue" }));
    const body = within(document.body);
    await body.findByRole("status");
    await waitFor(() => expect(body.queryByRole("status")).toBeNull(), { timeout: 3000 });
  },
};

/** Hovering holds the timer: still there after the duration while the pointer is on it. */
export const ProviderPausesOnHover: Story = {
  render: () => (
    <ToastProvider>
      <Demo duration={500} />
    </ToastProvider>
  ),
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Add a clue" }));
    const body = within(document.body);
    const note = await body.findByRole("status");
    await userEvent.hover(note);
    await new Promise((r) => setTimeout(r, 1000));
    await expect(body.getByRole("status")).toBeVisible();
    await userEvent.unhover(note);
    await waitFor(() => expect(body.queryByRole("status")).toBeNull(), { timeout: 3000 });
  },
};

export const ProviderTopRight: Story = {
  render: () => (
    <ToastProvider placement="top-right">
      <Demo duration={0} variant="error" />
    </ToastProvider>
  ),
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Add a clue" }));
    const alert = await screen.findByRole("alert");
    await waitFor(() => expect(alert).toBeVisible());
  },
};

/** More than three: the oldest makes room. */
export const ProviderStack: Story = {
  render: () => (
    <ToastProvider>
      <Demo duration={0} />
    </ToastProvider>
  ),
  play: async ({ canvas }) => {
    const add = canvas.getByRole("button", { name: "Add a clue" });
    for (let i = 0; i < 5; i++) await userEvent.click(add);
    await waitFor(() => expect(screen.getAllByRole("status")).toHaveLength(3));
  },
};
