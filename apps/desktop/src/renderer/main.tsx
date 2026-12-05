// First: must run before any zod schema is built (see the module).
import "../shared/zod-jitless";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles.css";
import { bootTheme, ThemeProvider } from "./theme/ThemeProvider";

const container = document.getElementById("root");
if (!container) throw new Error("#root element missing");

// Theme is applied before first paint; the provider takes over afterwards.
const themeStore = bootTheme();

createRoot(container).render(
  <StrictMode>
    <ThemeProvider store={themeStore}>
      <App />
    </ThemeProvider>
  </StrictMode>,
);
