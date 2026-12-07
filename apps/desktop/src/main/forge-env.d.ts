// Injected by @electron-forge/plugin-vite at build time.
declare const MAIN_WINDOW_VITE_DEV_SERVER_URL: string | undefined;
declare const MAIN_WINDOW_VITE_NAME: string;

// Injected by vite.main.config.ts: the selected kit flavour and its whole pinned manifest, baked into the
// integrity-checked asar (the kit's own manifest.json on disk is never trusted).
declare const __CE_KIT_FLAVOR__: "real" | "fixture" | "canvas";
declare const __CE_KIT_PINS__: import("@ce/engine").KitManifest;
