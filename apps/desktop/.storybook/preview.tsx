import type { Preview } from "@storybook/react-vite";
import { useEffect } from "react";
import "../src/renderer/styles.css";
import { ThemeProvider } from "../src/renderer/theme/ThemeProvider";
import type { ThemeStore } from "../src/renderer/theme/themes";
import "./preview.css";

type Mode = "light" | "dark";

/** Stories pick the theme from the toolbar, so the provider's store is in-memory and never touches localStorage. */
function memoryStore(mode: Mode): ThemeStore {
  return { load: () => mode, save: () => {} };
}

function Root({ theme, world, reduced, children }: RootProps) {
  useEffect(() => {
    const el = document.documentElement;
    el.dataset.world = world;
    el.dataset.reducedMotion = String(reduced);
    return () => {
      delete el.dataset.reducedMotion;
    };
  }, [world, reduced]);
  // Key on theme so the provider re-reads the store when the toolbar changes.
  return (
    <ThemeProvider key={theme} store={memoryStore(theme)}>
      {children}
    </ThemeProvider>
  );
}

interface RootProps {
  theme: Mode;
  world: string;
  reduced: boolean;
  children: React.ReactNode;
}

const preview: Preview = {
  parameters: {
    layout: "centered",
    controls: { matchers: { color: /(background|color)$/i } },
    backgrounds: { disabled: true },
  },
  initialGlobals: { theme: "light", world: "quillbarrow", reducedMotion: "off" },
  globalTypes: {
    theme: {
      description: "Appearance",
      toolbar: {
        title: "Theme",
        icon: "circlehollow",
        items: [
          { value: "light", title: "Light" },
          { value: "dark", title: "Dark" },
        ],
        dynamicTitle: true,
      },
    },
    world: {
      description: "World palette (data-world)",
      toolbar: {
        title: "World",
        icon: "globe",
        items: [{ value: "quillbarrow", title: "Quillbarrow" }],
        dynamicTitle: true,
      },
    },
    reducedMotion: {
      description: "Emulate prefers-reduced-motion",
      toolbar: {
        title: "Motion",
        icon: "lightning",
        items: [
          { value: "off", title: "Full motion" },
          { value: "on", title: "Reduced motion" },
        ],
        dynamicTitle: true,
      },
    },
  },
  decorators: [
    (Story, { globals }) => (
      <Root
        theme={globals.theme === "dark" ? "dark" : "light"}
        world={String(globals.world ?? "quillbarrow")}
        reduced={globals.reducedMotion === "on"}
      >
        <Story />
      </Root>
    ),
  ],
};

export default preview;
