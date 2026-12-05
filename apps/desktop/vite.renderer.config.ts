import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const here = import.meta.dirname;

const INLINE_PREAMBLE =
  /<script type="module">\s*import \{ injectIntoGlobalHook \}[\s\S]*?<\/script>/;

/**
 * Dev only: @vitejs/plugin-react injects its Fast Refresh preamble as an inline script, which our
 * CSP (script-src 'self', no 'unsafe-inline') blocks. Serve the same code from the plugin's
 * virtual module as an external same-origin script instead.
 */
function externalReactPreamble(): Plugin {
  return {
    name: "ce:external-react-preamble",
    apply: "serve",
    transformIndexHtml: {
      order: "post",
      handler(html) {
        if (!INLINE_PREAMBLE.test(html)) {
          throw new Error("ce:external-react-preamble: inline React preamble not found");
        }
        return html.replace(
          INLINE_PREAMBLE,
          '<script type="module" src="/@id/@vitejs/plugin-react/preamble"></script>',
        );
      },
    },
  };
}

export default defineConfig({
  root: path.join(here, "src/renderer"),
  plugins: [tailwindcss(), react(), externalReactPreamble()],
  build: {
    // Forge expects renderer output under .vite/renderer/<name>; root moved, so make it absolute.
    outDir: path.join(here, ".vite/renderer/main_window"),
    emptyOutDir: true,
  },
});
